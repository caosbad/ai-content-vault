/**
 * Ollama embedding provider.
 *
 * Uses a running Ollama daemon (OLLAMA_URL) to generate embeddings via its
 * /api/embed HTTP endpoint. Unlike the transformers.js provider, this requires
 * Ollama installed and the model pulled (`ollama pull nomic-embed-text`) —
 * so it's the right choice when you ALREADY run Ollama on the host and want to
 * reuse it, not for a pristine "zero services" migration.
 *
 * Kept as a fully functional implementation (not a stub) since it's small.
 */
import type { EmbedProvider } from "./provider.js";

export class OllamaProvider implements EmbedProvider {
  readonly name = "ollama";
  readonly model: string;
  readonly dimension: number;
  private readonly url: string;

  constructor(url: string, model: string) {
    this.url = url.replace(/\/+$/, "");
    this.model = model;
    // Common Ollama embedding models and their dims.
    this.dimension = knownOllamaDimension(model) ?? 768;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    // Ollama's /api/embed accepts an `input` array and returns embeddings[].
    const res = await fetch(`${this.url}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: this.model, input: texts }),
    });
    if (!res.ok) {
      throw new Error(
        `Ollama embed failed (${res.status}): ${await res.text()}`,
      );
    }
    const data = (await res.json()) as { embeddings: number[][] };
    return data.embeddings.map((v) => Float32Array.from(v));
  }
}

/** Known dims for common Ollama embedding models. */
function knownOllamaDimension(model: string): number | undefined {
  const m: Record<string, number> = {
    "nomic-embed-text": 768,
    "mxbai-embed-large": 1024,
    "bge-m3": 1024,
    "bge-large": 1024,
    "snowflake-arctic-embed": 1024,
    "all-minilm": 384,
  };
  return m[model];
}
