/**
 * Central configuration loader.
 *
 * Reads from environment / `.env` and resolves paths relative to the project
 * root (the folder containing package.json). Every module imports `loadConfig()`
 * so there is a single source of truth for paths and tunables.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The three kinds of content that live in the vault. */
export type DocType = "session" | "artifact" | "knowledge";

/** Embedding backend. transformers.js by default; ollama optional. */
export type EmbedProviderName = "transformers" | "ollama";

/** Search modality. */
export type SearchMode = "fts" | "vec" | "hybrid";

export interface VaultConfig {
  /** Absolute path to the project root (contains package.json). */
  readonly rootDir: string;
  /** Absolute path to the vault directory. */
  readonly vaultDir: string;
  /** Absolute path to the index SQLite database. */
  readonly indexDb: string;
  /** Which embedding provider to use. */
  readonly embedProvider: EmbedProviderName;
  /** transformers.js model id. */
  readonly transformersModel: string;
  /** Where transformers.js caches downloaded models. */
  readonly transformersCache: string;
  /** Ollama base URL (only used when embedProvider === "ollama"). */
  readonly ollamaUrl: string;
  /** Ollama embedding model name. */
  readonly ollamaEmbedModel: string;
  /** HuggingFace endpoint for transformers.js model downloads (mirror support). */
  readonly hfEndpoint: string;
  /** Default number of search results. */
  readonly searchTopK: number;
  /** Minimum normalized score (0..1) to keep a result. */
  readonly searchMinScore: number;
}

/**
 * Minimal .env parser — avoids pulling a dotenv dependency for ~30 lines.
 * Lines of the form KEY=VALUE; ignores blanks and # comments.
 */
function parseEnvFile(path: string): Record<string, string> {
  let raw = "";
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    // strip matching surrounding quotes
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function resolveProjectRoot(): string {
  // Walk up from this module's location until we find the directory that
  // contains package.json. Robust whether we run from dist/ (compiled) or
  // src/ (via tsx), and regardless of the cwd the CLI was launched from.
  let dir: string;
  if (typeof __dirname !== "undefined") {
    dir = __dirname;
  } else {
    dir = dirname(fileURLToPath(import.meta.url));
  }
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break; // reached filesystem root
    dir = parent;
  }
  // Fallback: assume cwd is the project root.
  return process.cwd();
}

/** Load merged config: process.env wins, then .env, then defaults. */
export function loadConfig(): VaultConfig {
  const rootDir = resolveProjectRoot();
  const fileEnv = parseEnvFile(join(rootDir, ".env"));
  // process.env takes precedence over .env file
  const env = (key: string, fallback: string): string =>
    process.env[key] ?? fileEnv[key] ?? fallback;

  const vaultDir = resolve(rootDir, env("VAULT_DIR", "./vault"));
  return {
    rootDir,
    vaultDir,
    indexDb: resolve(rootDir, env("INDEX_DB", "./data/index.sqlite")),
    embedProvider: env("EMBED_PROVIDER", "transformers") as EmbedProviderName,
    transformersModel: env("TRANSFORMERS_MODEL", "Xenova/all-MiniLM-L6-v2"),
    transformersCache: resolve(
      rootDir,
      env("TRANSFORMERS_CACHE", "./.cache/transformers"),
    ),
    ollamaUrl: env("OLLAMA_URL", "http://127.0.0.1:11434"),
    ollamaEmbedModel: env("OLLAMA_EMBED_MODEL", "nomic-embed-text"),
    hfEndpoint: env("HF_ENDPOINT", ""),
    searchTopK: Number(env("SEARCH_TOP_K", "8")),
    searchMinScore: Number(env("SEARCH_MIN_SCORE", "0.15")),
  };
}
