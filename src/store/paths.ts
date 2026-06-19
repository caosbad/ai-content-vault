/**
 * Vault filesystem helpers: enumerating markdown files, computing stable ids,
 * and mapping a doc type to its target directory.
 *
 * Shared by `ingest` (writes files) and the `indexer` (reads them), so the two
 * never disagree about what counts as a vault document.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { DocType, VaultConfig } from "../config.js";

/** Where files of a given type live, relative to the vault root. */
export const TYPE_DIR: Record<DocType, string> = {
  session: "sessions",
  artifact: "artifacts",
  knowledge: "knowledge",
};

export const ALL_TYPES: DocType[] = ["session", "artifact", "knowledge"];

export function isDocType(x: string): x is DocType {
  return (ALL_TYPES as string[]).includes(x);
}

/** A vault document as discovered on disk (before indexing). */
export interface VaultFile {
  /** Absolute path. */
  absPath: string;
  /** Path relative to vault root, using forward slashes (stable across OSes). */
  relPath: string;
  /** Best-effort doc type inferred from the top dir, or null. */
  type: DocType | null;
  mtimeMs: number;
}

/**
 * Recursively enumerate `.md` files under the vault, skipping the `templates/`
 * folder (templates are not searchable content). Returns forward-slash relPaths.
 */
export async function walkVault(vaultDir: string): Promise<VaultFile[]> {
  const out: VaultFile[] = [];
  const SKIP = new Set(["templates", "node_modules", ".obsidian", ".logseq", ".trash"]);

  async function walk(dir: string): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (SKIP.has(name)) continue;
      const abs = join(dir, name);
      let s;
      try {
        s = await stat(abs);
      } catch {
        continue;
      }
      if (s.isDirectory()) {
        await walk(abs);
      } else if (s.isFile() && name.toLowerCase().endsWith(".md")) {
        const rel = relative(vaultDir, abs).split(sep).join("/");
        out.push({
          absPath: abs,
          relPath: rel,
          type: inferType(rel),
          mtimeMs: s.mtimeMs,
        });
      }
    }
  }

  await walk(vaultDir);
  return out;
}

/** Infer doc type from the first path segment (sessions/ artifacts/ knowledge/). */
export function inferType(relPath: string): DocType | null {
  const top = relPath.split("/")[0];
  for (const t of ALL_TYPES) {
    if (TYPE_DIR[t] === top) return t;
  }
  return null;
}

/** Stable id for a document: short hash of relPath (deterministic, not random). */
export function docId(relPath: string): string {
  return createHash("sha256").update(relPath).digest("hex").slice(0, 16);
}

/** SHA-256 of file contents — used to detect content changes for re-indexing. */
export async function contentHash(absPath: string): Promise<string> {
  const buf = await readFile(absPath);
  return createHash("sha256").update(buf).digest("hex");
}

/** Resolve a doc type to its absolute target directory under the vault. */
export function typeDir(config: VaultConfig, type: DocType): string {
  return join(config.vaultDir, TYPE_DIR[type]);
}
