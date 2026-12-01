import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  REPORT_EMBEDDING_DIMENSIONS,
  buildReportChunks,
  reciprocalRankFusion,
} from "../src/lib/report-search";
import { newId, newIdempotencyKey } from "../src/lib/uuid";
import { indexReportChunks } from "../src/server/commands/report-search";
import {
  auditLog,
  commandLog,
  encounters,
  patients,
  reportChunks,
  syncOutbox,
} from "../src/server/db/schema";
import {
  createDeterministicEmbeddingAdapter,
  createLocalEmbeddingTransport,
  getLocalEmbeddingConfig,
  type EmbeddingRequest,
} from "../src/server/integrations/embeddings";
import { searchReportChunks } from "../src/server/queries/report-search";
import {
  cleanupTestFacility,
  createTestDatabase,
  insertTestBranch,
  insertTestFacility,
  type TestDatabase,
} from "./helpers";

describe("report search helpers", () => {
  it("keeps section labels and creates overlapping chunks", () => {
    const text = Array.from({ length: 40 }, (_, index) => `token${String(index).padStart(2, "0")}`).join(" ");
    const chunks = buildReportChunks([{ section: "Findings", text }], {
      chunkSize: 200,
      overlap: 50,
    });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.chunkText.startsWith("Findings:"))).toBe(true);
    expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual(chunks.map((_, index) => index));
    expect(chunks.at(-1)?.chunkText).toContain("token39");
  });

  it("fuses two rank lists with reciprocal rank fusion", () => {
    const scores = reciprocalRankFusion([["a", "b"], ["b", "c"]]);
    expect(scores.get("b")).toBeGreaterThan(scores.get("a") ?? 0);
    expect(scores.get("b")).toBeGreaterThan(scores.get("c") ?? 0);
  });

  it("accepts only local or explicitly allowed embedding targets", () => {
    const localhost = getLocalEmbeddingConfig({
      EMBEDDING_BASE_URL: "http://127.0.0.1:11434/",
    } as unknown as NodeJS.ProcessEnv);
    expect(localhost.baseUrl).toBe("http://127.0.0.1:11434");

    const privateService = getLocalEmbeddingConfig({
      EMBEDDING_BASE_URL: "http://embeddings:11434",
      EMBEDDING_LOCAL_HOSTS: "embeddings",
    } as unknown as NodeJS.ProcessEnv);
    expect(privateService.baseUrl).toBe("http://embeddings:11434");

    expect(() =>
      getLocalEmbeddingConfig({
        EMBEDDING_BASE_URL: "https://api.example.com",
      } as unknown as NodeJS.ProcessEnv),
    ).toThrow(/local|EMBEDDING_LOCAL_HOSTS/i);
    expect(() =>
      getLocalEmbeddingConfig({
        EMBEDDING_DIMENSIONS: "1536",
      } as unknown as NodeJS.ProcessEnv),
    ).toThrow(/EMBEDDING_DIMENSIONS/);
  });

  it("posts to the configured local endpoint and rejects wrong dimensions", async () => {
    const config = getLocalEmbeddingConfig({
      EMBEDDING_BASE_URL: "http://127.0.0.1:11434",
    } as unknown as NodeJS.ProcessEnv);
    const requests: Array<{ url: string; body: EmbeddingRequest }> = [];
    const embedding = Array.from({ length: REPORT_EMBEDDING_DIMENSIONS }, (_, index) =>
      index === 0 ? 1 : 0,
    );
    const okFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body)) as EmbeddingRequest,
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({ embeddings: [embedding] }),
      } as unknown as Response;
    }) as typeof fetch;

    const transport = createLocalEmbeddingTransport(config, { fetch: okFetch });
    const result = await transport({ input: "local report text", model: config.model, dimensions: 768 });
    expect(requests[0]?.url).toBe("http://127.0.0.1:11434/api/embed");
    expect(requests[0]?.body).toMatchObject({ model: config.model, input: "local report text" });
    expect(result.embedding).toHaveLength(REPORT_EMBEDDING_DIMENSIONS);

    const badFetch = (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ embeddings: [[1, 0, 0]] }),
      }) as unknown as Response) as typeof fetch;
    await expect(
      createLocalEmbeddingTransport(config, { fetch: badFetch })({
        input: "local report text",
        model: config.model,
        dimensions: 768,
      }),
    ).rejects.toThrow(/expected 768/);
  });
});

describe("report search command and query", () => {
  const adapter = createDeterministicEmbeddingAdapter();
  let ctx: TestDatabase;
  let facilityId: string;
  let otherFacilityId: string;
  let patientId: string;
  let encounterId: string;

  beforeAll(async () => {
    ctx = createTestDatabase();
    const facility = await insertTestFacility(ctx.db);
    const otherFacility = await insertTestFacility(ctx.db);
    facilityId = facility.id;
    otherFacilityId = otherFacility.id;

    const branchId = await insertTestBranch(ctx.db, facilityId);
    patientId = newId();
    encounterId = newId();

    await ctx.db.insert(patients).values({
      id: patientId,
      facilityId,
      mrn: `MRN-RS-${newId().slice(0, 8)}`,
      firstName: "Report",
      lastName: "Search",
      sex: "female",
      payerType: "cash",
      createdBy: "vitest",
    });
    await ctx.db.insert(encounters).values({
      id: encounterId,
      facilityId,
      branchId,
      patientId,
      encounterNo: `ENC-RS-${newId().slice(0, 8)}`,
      payerType: "cash",
      createdBy: "vitest",
    });
  });

  afterAll(async () => {
    await cleanupTestFacility(ctx.db, facilityId);
    await cleanupTestFacility(ctx.db, otherFacilityId);
    await ctx.pool.end();
  });

  function indexInput(reportId: string, reportVersion: number, text: string) {
    return {
      facilityId,
      idempotencyKey: newIdempotencyKey(),
      actor: { userId: "vitest" },
      reportId,
      patientId,
      encounterId,
      reportVersion,
      sections: [{ section: "Finding", text }],
    };
  }

  it("indexes chunks idempotently with audit and local-derived outbox rows", async () => {
    const reportId = newId();
    const input = { ...indexInput(reportId, 1, "no acute intracranial hemorrhage"), idempotencyKey: newIdempotencyKey() };

    const first = await indexReportChunks(input, { database: ctx.db, embeddingAdapter: adapter });
    const replay = await indexReportChunks(input, { database: ctx.db, embeddingAdapter: adapter });

    expect(replay).toEqual(first);
    expect(first.chunkCount).toBe(1);

    const chunks = await ctx.db
      .select()
      .from(reportChunks)
      .where(and(eq(reportChunks.facilityId, facilityId), eq(reportChunks.reportId, reportId)));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.chunkText).toContain("no acute intracranial hemorrhage");
    expect(chunks[0]?.embedding).toHaveLength(REPORT_EMBEDDING_DIMENSIONS);

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.facilityId, facilityId), eq(auditLog.entityId, reportId)));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action).toBe("report_chunks_indexed");

    const outbox = await ctx.db
      .select()
      .from(syncOutbox)
      .where(
        and(
          eq(syncOutbox.facilityId, facilityId),
          eq(syncOutbox.tableName, "report_chunks"),
          eq(syncOutbox.recordId, reportId),
        ),
      );
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.status).toBe("synced");
    expect(outbox[0]?.payload.distribution).toBe("local-derived");
    expect(JSON.stringify(outbox[0]?.payload)).not.toContain("chunk_text");

    const commands = await ctx.db
      .select()
      .from(commandLog)
      .where(eq(commandLog.idempotencyKey, input.idempotencyKey));
    expect(commands).toHaveLength(1);
  });

  it("supersedes the previous report version and searches only active chunks", async () => {
    const reportId = newId();
    await indexReportChunks(indexInput(reportId, 1, "old finding alpha"), {
      database: ctx.db,
      embeddingAdapter: adapter,
    });
    await indexReportChunks(indexInput(reportId, 2, "new finding beta"), {
      database: ctx.db,
      embeddingAdapter: adapter,
    });

    const chunks = await ctx.db
      .select()
      .from(reportChunks)
      .where(and(eq(reportChunks.facilityId, facilityId), eq(reportChunks.reportId, reportId)));
    expect(chunks.map((chunk) => chunk.status).sort()).toEqual(["active", "superseded"]);

    const current = await searchReportChunks(
      { facilityId, query: "new finding beta", limit: 5 },
      { database: ctx.db, embeddingAdapter: adapter },
    );
    expect(current[0]).toMatchObject({ reportId, reportVersion: 2 });
    expect(current[0]?.semanticRank).toBe(1);
    expect(current[0]?.keywordRank).toBe(1);

    const retired = await searchReportChunks(
      { facilityId, query: "Finding: old finding alpha", limit: 10 },
      { database: ctx.db, embeddingAdapter: adapter },
    );
    expect(retired.some((row) => row.reportId === reportId && row.reportVersion === 1)).toBe(false);
  });

  it("returns cited results with strict facility and model isolation", async () => {
    const reportId = newId();
    const sourceText = "Hyperdense left MCA sign";
    const query = "Finding: Hyperdense left MCA sign";
    await indexReportChunks(indexInput(reportId, 1, sourceText), {
      database: ctx.db,
      embeddingAdapter: adapter,
    });

    const results = await searchReportChunks(
      { facilityId, query, limit: 5 },
      { database: ctx.db, embeddingAdapter: adapter },
    );
    expect(results[0]).toMatchObject({
      reportId,
      patientId,
      encounterId,
      section: "Finding",
      embeddingModel: "deterministic-test-v1",
      embeddingVersion: 1,
    });
    expect(results[0]?.chunkText).toContain(query);
    expect(results[0]?.distance).toBeCloseTo(0, 5);

    const otherFacilityResults = await searchReportChunks(
      { facilityId: otherFacilityId, query, limit: 5 },
      { database: ctx.db, embeddingAdapter: adapter },
    );
    expect(otherFacilityResults).toEqual([]);

    const wrongModelResults = await searchReportChunks(
      { facilityId, query, limit: 5 },
      {
        database: ctx.db,
        embeddingAdapter: createDeterministicEmbeddingAdapter({ model: "deterministic-test-v2" }),
      },
    );
    expect(wrongModelResults).toEqual([]);

    await expect(
      indexReportChunks(
        {
          ...indexInput(reportId, 1, sourceText),
          facilityId: otherFacilityId,
        },
        { database: ctx.db, embeddingAdapter: adapter },
      ),
    ).rejects.toThrow(/Patient not found/);
  });
});
