import { createHash } from "node:crypto";

import { REPORT_EMBEDDING_DIMENSIONS, REPORT_EMBEDDING_VERSION, normalizeVector } from "@/lib/report-search";

import type { EmbeddingAdapter, EmbeddingResult } from "./types";

/**
 * Explicit offline adapter for tests and smoke checks only. It is deterministic
 * and local, but it has no semantic quality. Never select it in production.
 */
export function createDeterministicEmbeddingAdapter(
  options: {
    dimensions?: number;
    model?: string;
    version?: number;
  } = {},
): EmbeddingAdapter {
  const dimensions = options.dimensions ?? REPORT_EMBEDDING_DIMENSIONS;
  const model = options.model ?? "deterministic-test-v1";
  const version = options.version ?? REPORT_EMBEDDING_VERSION;

  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new Error("dimensions must be a positive integer");
  }

  return {
    async embed(text: string): Promise<EmbeddingResult> {
      if (!text.trim()) throw new Error("Cannot embed empty report text");

      const seed = createHash("sha256").update(`${model}:${text}`).digest();
      const values: number[] = [];
      let block = 0;
      while (values.length < dimensions) {
        const digest = createHash("sha256")
          .update(seed)
          .update(String(block))
          .digest();
        for (const byte of digest) {
          if (values.length >= dimensions) break;
          values.push((byte / 255) * 2 - 1);
        }
        block += 1;
      }

      return {
        embedding: normalizeVector(values),
        model,
        version,
        dimensions,
        provider: "deterministic-test",
      };
    },
  };
}
