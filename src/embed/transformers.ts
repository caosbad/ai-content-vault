/**
 * Transformers.js embedding provider (default).
 *
 * Runs a small ONNX embedding model entirely in-process via @xenova/transformers.
 * The model is downloaded once and cached on disk (gitignored), so a fresh
 * machine gets it automatically on first `index` — no external service required.
 * This is what makes "one-command migration" actually true.
 *
 * Default model Xenova/all-MiniLM-L6-v2: ~23MB, 384-dim, fast on CPU.
 */
import { pipeline } from "@xenova/transformers";
import type { EmbedProvider } from "./provider.js";

let _cache: Map<string, any> = new Map();

export class TransformersProvider implements EmbedProvider {
  readonly name = "transformers";
  readonly model: string;
  readonly dimension: number;
  private readonly cacheDir: string;
  private extractorPromise: Promise<any> | null = null;

  constructor(model: string, cacheDir: string) {
    this.model = model;
    this.cacheDir = cacheDir;
    // Default MiniLM is 384-dim. Other common models have known dims.
    this.dimension = knownDimension(model) ?? 384;
  }

  private async extractor() {
    if (this.extractorPromise) return this.extractorPromise;
    this.extractorPromise = (async () => {
      // Point the transformers.js cache at our configured dir (gitignored).
      process.env.TRANSFORMERS_CACHE = this.cacheDir;
      // HF_ENDPOINT (set in provider.ts from config) routes model downloads
      // through a mirror when huggingface.co's CDN is unreachable/slow.
      if (_cache.has(this.model)) return _cache.get(this.model);
      const extractor = await pipeline("feature-extraction", this.model, {
        quantized: true,
      });
      _cache.set(this.model, extractor);
      return extractor;
    })();
    return this.extractorPromise;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const extractor = await this.extractor();
    // Batch all texts in one call; { pooling:'mean', normalize:true } gives one
    // dense vector per input.
    const output = await extractor(texts, {
      pooling: "mean",
      normalize: true,
    });
    // output.tolist() returns number[][]; convert to Float32Array[].
    const list: number[][] = output.tolist();
    return list.map((v) => Float32Array.from(v));
  }
}

/** Known output dimensions for common model ids, to size the vec table up front. */
function knownDimension(model: string): number | undefined {
  const m: Record<string, number> = {
    "Xenova/all-MiniLM-L6-v2": 384,
    "Xenova/all-MiniLM-L12-v2": 384,
    "Xenova/bge-small-en-v1.5": 384,
    "Xenova/bge-base-en-v1.5": 768,
    "Xenova/bge-m3": 1024,
    "Xenova/multilingual-e5-small": 384,
    "Xenova/multilingual-e5-base": 768,
    "Xenova/gte-small": 384,
    "Xenova/gte-base": 768,
  };
  return m[model];
}
