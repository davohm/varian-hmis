import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  REPORT_EMBEDDING_DIMENSIONS,
  buildReportChunks,
} from "@/lib/report-search";
import { recordAudit } from "@/server/audit";
import { asExecutor, runCommand, type CommandOptions } from "@/server/commands/run";
import { encounters, patients, reportChunks, syncOutbox } from "@/server/db/schema";
import {
  createLocalEmbeddingAdapter,
  type EmbeddingAdapter,
} from "@/server/integrations/embeddings";

export const indexReportChunksSchema = z.object({
  facilityId: z.string().uuid(),
  idempotencyKey: z.string().uuid(),
  actor: z.object({
    userId: z.string().min(1),
    ip: z.string().optional().nullable(),
    deviceId: z.string().optional().nullable(),
  }),
  reportId: z.string().uuid(),
  patientId: z.string().uuid(),
  encounterId: z.string().uuid(),
  reportVersion: z.number().int().min(1).max(1_000_000),
  sections: z
    .array(
      z.object({
        section: z.string().trim().min(1).max(80),
        text: z.string().trim().min(1).max(20_000),
      }),
    )
    .min(1)
    .max(100),
});

export interface IndexReportChunksOptions extends CommandOptions {
  /** Injectable for tests; production always uses the local HTTP adapter. */
  embeddingAdapter?: EmbeddingAdapter;
}

interface IndexResult {
  reportId: string;
  reportVersion: number;
  chunkIds: string[];
  chunkCount: number;
  embeddingModel: string;
  embeddingVersion: number;
  dimensions: number;
}

/**
 * Index finalized report text as section-aware chunks with local embeddings.
 * The source report is owned by the facility; chunks are derived artifacts and
 * are rebuilt locally, so no embedding payload is sent through sync.
 */
export async function indexReportChunks(
  input: z.input<typeof indexReportChunksSchema>,
  options: IndexReportChunksOptions = {},
): Promise<IndexResult> {
  const values = indexReportChunksSchema.parse(input);

  return runCommand(
    { facilityId: values.facilityId, idempotencyKey: values.idempotencyKey },
    "indexReportChunks",
    async (tx) => {
      const [patient] = await tx
        .select({ id: patients.id })
        .from(patients)
        .where(and(eq(patients.id, values.patientId), eq(patients.facilityId, values.facilityId)))
        .limit(1);
      if (!patient) throw new Error("Patient not found in this facility");

      const [encounter] = await tx
        .select({ id: encounters.id })
        .from(encounters)
        .where(
          and(
            eq(encounters.id, values.encounterId),
            eq(encounters.facilityId, values.facilityId),
            eq(encounters.patientId, values.patientId),
          ),
        )
        .limit(1);
      if (!encounter) throw new Error("Encounter not found for this patient and facility");

      const drafts = buildReportChunks(values.sections);
      if (drafts.length === 0) throw new Error("Report sections contain no indexable text");

      const adapter = options.embeddingAdapter ?? createLocalEmbeddingAdapter();
      const embedded = await Promise.all(
        drafts.map(async (draft) => ({ draft, result: await adapter.embed(draft.chunkText) })),
      );
      const model = embedded[0].result.model;
      const version = embedded[0].result.version;

      if (
        embedded.some(
          ({ result }) =>
            result.model !== model ||
            result.version !== version ||
            result.dimensions !== REPORT_EMBEDDING_DIMENSIONS ||
            result.embedding.length !== REPORT_EMBEDDING_DIMENSIONS,
        )
      ) {
        throw new Error("All chunks must use one embedding model, version and dimension");
      }

      // Same report version + model is immutable. A second command with a new
      // idempotency key is a safe no-op, not a second set of chunks.
      const existing = await tx
        .select({ id: reportChunks.id, chunkIndex: reportChunks.chunkIndex })
        .from(reportChunks)
        .where(
          and(
            eq(reportChunks.facilityId, values.facilityId),
            eq(reportChunks.reportId, values.reportId),
            eq(reportChunks.reportVersion, values.reportVersion),
            eq(reportChunks.embeddingModel, model),
            eq(reportChunks.embeddingVersion, version),
          ),
        )
        .orderBy(asc(reportChunks.chunkIndex));
      if (existing.length > 0) {
        return {
          reportId: values.reportId,
          reportVersion: values.reportVersion,
          chunkIds: existing.map((row) => row.id),
          chunkCount: existing.length,
          embeddingModel: model,
          embeddingVersion: version,
          dimensions: REPORT_EMBEDDING_DIMENSIONS,
        };
      }

      await tx
        .update(reportChunks)
        .set({
          status: "superseded",
          updatedAt: new Date(),
          version: sql`${reportChunks.version} + 1`,
        })
        .where(
          and(
            eq(reportChunks.facilityId, values.facilityId),
            eq(reportChunks.reportId, values.reportId),
            eq(reportChunks.status, "active"),
          ),
        );

      const inserted = await tx
        .insert(reportChunks)
        .values(
          embedded.map(({ draft, result }) => ({
            facilityId: values.facilityId,
            reportId: values.reportId,
            encounterId: values.encounterId,
            patientId: values.patientId,
            reportVersion: values.reportVersion,
            section: draft.section,
            chunkIndex: draft.chunkIndex,
            chunkText: draft.chunkText,
            embedding: result.embedding,
            embeddingModel: model,
            embeddingVersion: version,
            status: "active",
            createdBy: values.actor.userId,
          })),
        )
        .returning({ id: reportChunks.id, chunkIndex: reportChunks.chunkIndex });

      // A local-derived event: the row records the audited operation but is
      // already synced, so no PHI-derived vector is pushed to HQ.
      await tx.insert(syncOutbox).values({
        facilityId: values.facilityId,
        tableName: "report_chunks",
        recordId: values.reportId,
        operation: "INDEX",
        payload: {
          reportId: values.reportId,
          reportVersion: values.reportVersion,
          chunkCount: inserted.length,
          embeddingModel: model,
          embeddingVersion: version,
          dimensions: REPORT_EMBEDDING_DIMENSIONS,
          distribution: "local-derived",
        },
        status: "synced",
        syncedAt: new Date(),
      });

      await recordAudit(asExecutor(tx), {
        facilityId: values.facilityId,
        userId: values.actor.userId,
        action: "report_chunks_indexed",
        module: "report_search",
        entity: "report_chunks",
        entityId: values.reportId,
        details: {
          patientId: values.patientId,
          encounterId: values.encounterId,
          reportVersion: values.reportVersion,
          chunkCount: inserted.length,
          embeddingModel: model,
          embeddingVersion: version,
          dimensions: REPORT_EMBEDDING_DIMENSIONS,
        },
        deviceId: values.actor.deviceId,
        ip: values.actor.ip,
      });

      return {
        reportId: values.reportId,
        reportVersion: values.reportVersion,
        chunkIds: inserted.sort((a, b) => a.chunkIndex - b.chunkIndex).map((row) => row.id),
        chunkCount: inserted.length,
        embeddingModel: model,
        embeddingVersion: version,
        dimensions: REPORT_EMBEDDING_DIMENSIONS,
      };
    },
    {
      database: options.database,
      mode: options.mode,
      allowCrossAuthority: options.allowCrossAuthority,
    },
  );
}
