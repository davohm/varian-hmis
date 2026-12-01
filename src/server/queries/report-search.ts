import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import {
  REPORT_EMBEDDING_DIMENSIONS,
  reciprocalRankFusion,
  toVectorLiteral,
} from "@/lib/report-search";
import { db } from "@/server/db/client";
import { reportChunks } from "@/server/db/schema";
import {
  createLocalEmbeddingAdapter,
  type EmbeddingAdapter,
} from "@/server/integrations/embeddings";

export type ReportSearchDatabase = typeof db;

export const searchReportChunksSchema = z.object({
  facilityId: z.string().uuid(),
  query: z.string().trim().min(1).max(4_000),
  patientId: z.string().uuid().optional(),
  encounterId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(20).default(8),
  candidateLimit: z.number().int().min(1).max(200).optional(),
});

export interface ReportSearchOptions {
  database?: ReportSearchDatabase;
  /** Injectable for tests; production always uses the local HTTP adapter. */
  embeddingAdapter?: EmbeddingAdapter;
}

export interface ReportSearchResult {
  chunkId: string;
  reportId: string;
  patientId: string;
  encounterId: string;
  reportVersion: number;
  section: string;
  chunkText: string;
  score: number;
  semanticRank: number | null;
  keywordRank: number | null;
  distance: number | null;
  embeddingModel: string;
  embeddingVersion: number;
}

/**
 * Hybrid report-text search. Both retrieval lists are strictly facility-scoped
 * and model-version-scoped; RRF fuses them so exact codes and negations from
 * full-text search and paraphrases from the local vector model complement each
 * other. Query text is embedded by the same local-only adapter as indexing.
 */
export async function searchReportChunks(
  input: z.input<typeof searchReportChunksSchema>,
  options: ReportSearchOptions = {},
): Promise<ReportSearchResult[]> {
  const values = searchReportChunksSchema.parse(input);
  const candidateLimit = Math.max(values.limit, values.candidateLimit ?? 50);
  const adapter = options.embeddingAdapter ?? createLocalEmbeddingAdapter();
  const embedded = await adapter.embed(values.query);

  if (
    embedded.dimensions !== REPORT_EMBEDDING_DIMENSIONS ||
    embedded.embedding.length !== REPORT_EMBEDDING_DIMENSIONS
  ) {
    throw new Error("Query embedding does not match the report_chunks vector dimension");
  }

  const queryVector = toVectorLiteral(embedded.embedding);
  const database = options.database ?? db;

  return database.transaction(async (tx) => {
    // Approximate search needs a wider candidate set when a selective facility
    // filter is applied. strict_order prevents HNSW iteration from truncating
    // the candidate list before the filter has been satisfied.
    await tx.execute(sql`SET LOCAL hnsw.iterative_scan = strict_order`);
    await tx.execute(sql`SET LOCAL hnsw.ef_search = 100`);

    const filters = [
      eq(reportChunks.facilityId, values.facilityId),
      eq(reportChunks.status, "active"),
      eq(reportChunks.embeddingModel, embedded.model),
      eq(reportChunks.embeddingVersion, embedded.version),
    ];
    if (values.patientId) filters.push(eq(reportChunks.patientId, values.patientId));
    if (values.encounterId) filters.push(eq(reportChunks.encounterId, values.encounterId));

    const distance = sql<number>`(${reportChunks.embedding} <=> ${queryVector}::vector)`;
    const semanticRows = await tx
      .select({ id: reportChunks.id, distance })
      .from(reportChunks)
      .where(and(...filters))
      .orderBy(asc(distance))
      .limit(candidateLimit);

    const tsquery = sql`websearch_to_tsquery('english'::regconfig, ${values.query})`;
    const textRank = sql<number>`ts_rank_cd(${reportChunks.searchTsv}, ${tsquery})`;
    const keywordRows = await tx
      .select({ id: reportChunks.id })
      .from(reportChunks)
      .where(and(...filters, sql`${reportChunks.searchTsv} @@ ${tsquery}`))
      .orderBy(desc(textRank))
      .limit(candidateLimit);

    const semanticIds = semanticRows.map((row) => row.id);
    const keywordIds = keywordRows.map((row) => row.id);
    const scores = reciprocalRankFusion([semanticIds, keywordIds]);
    const rankedIds = [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, values.limit)
      .map(([id]) => id);
    if (rankedIds.length === 0) return [];

    const semanticRankById = new Map(semanticIds.map((id, index) => [id, index + 1]));
    const keywordRankById = new Map(keywordIds.map((id, index) => [id, index + 1]));
    const distanceById = new Map(semanticRows.map((row) => [row.id, row.distance]));

    const chunkRows = await tx
      .select({
        id: reportChunks.id,
        reportId: reportChunks.reportId,
        patientId: reportChunks.patientId,
        encounterId: reportChunks.encounterId,
        reportVersion: reportChunks.reportVersion,
        section: reportChunks.section,
        chunkText: reportChunks.chunkText,
        embeddingModel: reportChunks.embeddingModel,
        embeddingVersion: reportChunks.embeddingVersion,
      })
      .from(reportChunks)
      .where(and(inArray(reportChunks.id, rankedIds), ...filters));

    const byId = new Map(chunkRows.map((row) => [row.id, row]));
    return rankedIds.flatMap((id) => {
      const row = byId.get(id);
      if (!row) return [];
      return [
        {
          chunkId: row.id,
          reportId: row.reportId,
          patientId: row.patientId,
          encounterId: row.encounterId,
          reportVersion: row.reportVersion,
          section: row.section,
          chunkText: row.chunkText,
          score: scores.get(id) ?? 0,
          semanticRank: semanticRankById.get(id) ?? null,
          keywordRank: keywordRankById.get(id) ?? null,
          distance: distanceById.get(id) ?? null,
          embeddingModel: row.embeddingModel,
          embeddingVersion: row.embeddingVersion,
        },
      ];
    });
  });
}
