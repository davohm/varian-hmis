/**
 * Shared constants and pure helpers for pgvector-backed report search.
 *
 * Report text is PHI. Embeddings are generated locally and are derived
 * artifacts: they can be rebuilt from the source report text stored by the
 * clinical module. Nothing in this file sends text to an external service.
 */

export const REPORT_EMBEDDING_DIMENSIONS = 768;
export const REPORT_EMBEDDING_MODEL = "nomic-embed-text";
export const REPORT_EMBEDDING_VERSION = 1;

export const REPORT_CHUNK_SIZE = 1200;
export const REPORT_CHUNK_OVERLAP = 150;

export interface ReportSectionInput {
  section: string;
  text: string;
}

export interface ReportChunkDraft {
  section: string;
  chunkIndex: number;
  chunkText: string;
}

/** Collapse clinical text whitespace without changing the meaning of a section. */
function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Split finalized report sections into overlapping chunks. The section label is
 * carried into every chunk so "Impression: no fracture" cannot be separated
 * from the section it belongs to.
 */
export function buildReportChunks(
  sections: readonly ReportSectionInput[],
  options: { chunkSize?: number; overlap?: number } = {},
): ReportChunkDraft[] {
  const chunkSize = options.chunkSize ?? REPORT_CHUNK_SIZE;
  const overlap = options.overlap ?? REPORT_CHUNK_OVERLAP;
  if (!Number.isInteger(chunkSize) || chunkSize < 200) {
    throw new Error("chunkSize must be an integer of at least 200 characters");
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
    throw new Error("overlap must be a non-negative integer smaller than chunkSize");
  }

  const chunks: ReportChunkDraft[] = [];
  for (const section of sections) {
    const label = normalizeText(section.section);
    const text = normalizeText(section.text);
    if (!label || !text) continue;

    let start = 0;
    while (start < text.length) {
      let end = Math.min(start + chunkSize, text.length);
      if (end < text.length) {
        const lowerBound = start + Math.floor(chunkSize * 0.7);
        const lastSpace = text.lastIndexOf(" ", end);
        if (lastSpace >= lowerBound) end = lastSpace;
      }

      const body = text.slice(start, end).trim();
      if (body) {
        chunks.push({
          section: label,
          chunkIndex: chunks.length,
          chunkText: `${label}: ${body}`,
        });
      }

      if (end >= text.length) break;
      start = Math.max(start + 1, end - overlap);
    }
  }

  return chunks;
}

/** Normalize a vector for stable cosine scoring across model versions. */
export function normalizeVector(values: readonly number[]): number[] {
  const magnitude = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude === 0) {
    throw new Error("Embedding vector has zero magnitude");
  }
  return values.map((value) => value / magnitude);
}

/** Build the parameter string Postgres casts to `vector` in raw SQL queries. */
export function toVectorLiteral(
  values: readonly number[],
  dimensions = REPORT_EMBEDDING_DIMENSIONS,
): string {
  if (values.length !== dimensions) {
    throw new Error(`Embedding must contain ${dimensions} dimensions`);
  }
  if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new Error("Embedding contains a non-finite value");
  }
  return `[${values.join(",")}]`;
}

/**
 * Reciprocal Rank Fusion. Keyword search keeps negation and exact codes;
 * vector search keeps paraphrases. Neither list alone is trusted.
 */
export function reciprocalRankFusion(rankings: readonly string[][], k = 60): Map<string, number> {
  const scores = new Map<string, number>();
  rankings.forEach((ranking) => {
    ranking.forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
    });
  });
  return scores;
}
