import { REPORT_EMBEDDING_VERSION, normalizeVector } from "@/lib/report-search";

import { getLocalEmbeddingConfig, type LocalEmbeddingConfig } from "./config";
import type {
  EmbeddingAdapter,
  EmbeddingRequest,
  EmbeddingResult,
  EmbeddingTransport,
  EmbeddingTransportResponse,
} from "./types";

function extractEmbedding(payload: unknown): number[] {
  if (!payload || typeof payload !== "object") {
    throw new Error("Local embedding service returned a non-object response");
  }
  const body = payload as { embeddings?: unknown; embedding?: unknown };
  const candidate = Array.isArray(body.embeddings) ? body.embeddings[0] : body.embedding;
  if (!Array.isArray(candidate)) {
    throw new Error("Local embedding service did not return an embedding array");
  }
  const values = candidate.map((value) => Number(value));
  if (!values.every((value) => Number.isFinite(value))) {
    throw new Error("Local embedding service returned a non-finite value");
  }
  return values;
}

/** Ollama-compatible transport. The endpoint and credentials are injectable. */
export function createLocalEmbeddingTransport(
  config: LocalEmbeddingConfig,
  options: { fetch?: typeof fetch } = {},
): EmbeddingTransport {
  const fetchImpl = options.fetch ?? fetch;

  return async (request: EmbeddingRequest): Promise<EmbeddingTransportResponse> => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (config.apiKeyEnv) {
      const key = process.env[config.apiKeyEnv];
      if (!key) throw new Error(`Embedding credential ${config.apiKeyEnv} is not configured`);
      headers.authorization = `Bearer ${key}`;
    }

    const response = await fetchImpl(`${config.baseUrl}/api/embed`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: request.model, input: request.input }),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Local embedding service returned HTTP ${response.status}`);
    }

    const payload: unknown = await response.json();
    const embedding = extractEmbedding(payload);
    if (embedding.length !== request.dimensions) {
      throw new Error(
        `Embedding model ${request.model} returned ${embedding.length} dimensions; expected ${request.dimensions}`,
      );
    }
    return { embedding: normalizeVector(embedding) };
  };
}

/**
 * Default adapter for production. There is deliberately no silent fallback:
 * if the local model is unavailable, indexing fails and can be retried.
 */
export function createLocalEmbeddingAdapter(
  config: LocalEmbeddingConfig = getLocalEmbeddingConfig(),
  options: { fetch?: typeof fetch } = {},
): EmbeddingAdapter {
  const transport = createLocalEmbeddingTransport(config, options);

  return {
    async embed(text: string): Promise<EmbeddingResult> {
      if (!text.trim()) throw new Error("Cannot embed empty report text");
      const { embedding } = await transport({
        input: text,
        model: config.model,
        dimensions: config.dimensions,
      });
      return {
        embedding,
        model: config.model,
        version: REPORT_EMBEDDING_VERSION,
        dimensions: config.dimensions,
        provider: "local-http",
      };
    },
  };
}
