import {
  REPORT_EMBEDDING_DIMENSIONS,
  REPORT_EMBEDDING_MODEL,
} from "@/lib/report-search";

export interface LocalEmbeddingConfig {
  baseUrl: string;
  model: string;
  dimensions: number;
  timeoutMs: number;
  apiKeyEnv: string | null;
}

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "").replace(/^\[/, "").replace(/\]$/, "");
}

function isLocalHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (host === "localhost" || host === "::1") return true;

  const octets = host.split(".").map((part) => Number(part));
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = octets;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Local-only configuration for PHI-derived embeddings. A private Docker
 * service name can be added explicitly EMBEDDING_LOCAL_HOSTS; public hosts are
 * rejected so report text cannot be sent to a third-party embedding API by a
 * stray environment value.
 */
export function getLocalEmbeddingConfig(env: NodeJS.ProcessEnv = process.env): LocalEmbeddingConfig {
  const rawBaseUrl = env.EMBEDDING_BASE_URL?.trim() || "http://127.0.0.1:11434";
  const baseUrl = rawBaseUrl.replace(/\/+$/, "");

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("EMBEDDING_BASE_URL must be an absolute http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("EMBEDDING_BASE_URL must use http or https");
  }

  const explicitlyAllowedHosts = (env.EMBEDDING_LOCAL_HOSTS ?? "")
    .split(",")
    .map((value) => normalizeHostname(value.trim()))
    .filter(Boolean);
  const host = normalizeHostname(parsed.hostname);
  if (!isLocalHost(host) && !explicitlyAllowedHosts.includes(host)) {
    throw new Error(
      "Embedding target must be loopback/private or listed in EMBEDDING_LOCAL_HOSTS; " +
        "patient report text must never be sent to an external embedding API",
    );
  }

  const rawDimensions = env.EMBEDDING_DIMENSIONS?.trim() ?? String(REPORT_EMBEDDING_DIMENSIONS);
  const dimensions = Number(rawDimensions);
  if (dimensions !== REPORT_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `EMBEDDING_DIMENSIONS must be ${REPORT_EMBEDDING_DIMENSIONS} to match the vector column`,
    );
  }

  const rawTimeout = env.EMBEDDING_TIMEOUT_MS?.trim() ?? "10000";
  const timeoutMs = Number(rawTimeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("EMBEDDING_TIMEOUT_MS must be a positive integer");
  }

  return {
    baseUrl,
    model: env.EMBEDDING_MODEL?.trim() || REPORT_EMBEDDING_MODEL,
    dimensions,
    timeoutMs,
    apiKeyEnv: env.EMBEDDING_API_KEY_ENV?.trim() || null,
  };
}
