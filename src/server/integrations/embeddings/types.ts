export type EmbeddingProvider = "local-http" | "deterministic-test";

export interface EmbeddingResult {
  embedding: number[];
  model: string;
  version: number;
  dimensions: number;
  provider: EmbeddingProvider;
}

export interface EmbeddingAdapter {
  embed(text: string): Promise<EmbeddingResult>;
}

export interface EmbeddingRequest {
  input: string;
  model: string;
  dimensions: number;
}

export interface EmbeddingTransportResponse {
  embedding: number[];
}

export type EmbeddingTransport = (
  request: EmbeddingRequest,
) => Promise<EmbeddingTransportResponse>;
