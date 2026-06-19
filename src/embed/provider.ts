/**
 * Embedding provider abstraction.
 *
 * The vault's vector index must work without assuming any particular embedding
 * backend. This interface lets us swap transformers.js (default, zero-dependency)
 * for Ollama (when a server is already running) — or anything else — without
 * touching the indexer or search code.
 *
 * Switching providers invalidates all stored vectors (different dimensionality /
 * semantics), which Phase 3d handles by comparing the recorded provider+model
 * against the active one and triggering a rebuild.
 */
import type { VaultConfig } from "../config.js";

export interface EmbedProvider {
  /** Stable identifier, e.g. "transformers" / "ollama". */
  readonly name: string;
  /** Specific model id, e.g. "Xenova/all-MiniLM-L6-v2". */
  readonly model: string;
  /** Vector dimensionality (length of each returned embedding). */
  readonly dimension: number;
  /** Embed a batch of texts. Returns one Float32Array per input, in order. */
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** Factory: build the provider selected by config. */
export async function createEmbedProvider(
  config: VaultConfig,
): Promise<EmbedProvider> {
  switch (config.embedProvider) {
    case "transformers":
      return createTransformersProvider(config);
    case "ollama":
      return createOllamaProvider(config);
    default:
      throw new Error(
        `unknown EMBED_PROVIDER "${config.embedProvider}" (expected: transformers | ollama)`,
      );
  }
}

// Implementations are imported lazily so that the unused backend never loads
// (e.g. Ollama code shouldn't pull in transformers.js, and vice versa).
async function createTransformersProvider(
  config: VaultConfig,
): Promise<EmbedProvider> {
  const { TransformersProvider } = await import("./transformers.js");
  // Apply HF mirror endpoint BEFORE constructing the provider, so the env var
  // is set before transformers.js reads it. hf-mirror.com mirrors HF fully and
  // is the standard fix on networks where huggingface.co's CDN is slow/blocked.
  if (config.hfEndpoint) {
    process.env.HF_ENDPOINT = config.hfEndpoint;
  }
  return new TransformersProvider(
    config.transformersModel,
    config.transformersCache,
  );
}

async function createOllamaProvider(
  config: VaultConfig,
): Promise<EmbedProvider> {
  const { OllamaProvider } = await import("./ollama.js");
  return new OllamaProvider(config.ollamaUrl, config.ollamaEmbedModel);
}

/** A fingerprint combining provider + model — used to detect changes (Phase 3d). */
export function providerFingerprint(p: EmbedProvider): string {
  return `${p.name}:${p.model}:${p.dimension}`;
}
