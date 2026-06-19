/**
 * Ingestion: turn external content into a properly-frontmatter'd vault document.
 *
 * Two modes:
 *   1. From a template (default) — scaffold a new empty doc of a given type.
 *   2. From an existing file     — adopt it into the vault, injecting frontmatter.
 *
 * Filename convention:  {YYYY-MM-DD}-{slug}.md  inside the type directory.
 * This sorts chronologically in `ls` and in Obsidian's file pane.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import matter from "gray-matter";
import type { DocType, VaultConfig } from "../config.js";
import { TYPE_DIR, docId } from "./paths.js";
import { normalizeFrontmatter, stringifyDoc } from "./frontmatter.js";

export interface IngestOptions {
  /** Title for the new document. */
  title: string;
  /** Doc type — selects target dir + template. */
  type: DocType;
  /** Optional source file to adopt; if absent, scaffold from template. */
  fromFile?: string;
  /** Tags to seed. */
  tags?: string[];
  /** Which AI model produced this (provenance). */
  aiModel?: string;
  /** Where it came from (provenance). */
  source?: string;
}

export interface IngestResult {
  /** Absolute path of the written document. */
  absPath: string;
  /** Relative-to-vault path (forward slashes). */
  relPath: string;
  /** Whether we created it fresh (true) or overwrote an existing file (false). */
  created: boolean;
}

/** Convert a title into a filesystem-safe slug. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-") // keep alnum + CJK
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "untitled";
}

/** YYYY-MM-DD in local time, for the filename prefix. */
function dateStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Read a template and substitute {{placeholders}}. */
function renderTemplate(
  templateRaw: string,
  vars: Record<string, string>,
): string {
  return templateRaw.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string) =>
    key in vars ? vars[key] : "",
  );
}

/**
 * Pick a non-clobbering target path. If `{date}-{slug}.md` exists, append `-2`,
 * `-3`, ... so ingest never silently overwrites.
 */
function uniqueTarget(
  dir: string,
  date: string,
  slug: string,
): { absPath: string; created: boolean } {
  const base = join(dir, `${date}-${slug}.md`);
  if (!existsSync(base)) return { absPath: base, created: true };
  for (let i = 2; i < 1000; i++) {
    const cand = join(dir, `${date}-${slug}-${i}.md`);
    if (!existsSync(cand)) return { absPath: cand, created: true };
  }
  // Extremely unlikely fallback: overwrite base.
  return { absPath: base, created: false };
}

/** Main entry: ingest content into the vault per `opts`. */
export async function ingest(
  config: VaultConfig,
  opts: IngestOptions,
): Promise<IngestResult> {
  const dir = join(config.vaultDir, TYPE_DIR[opts.type]);
  await mkdir(dir, { recursive: true });

  const date = dateStamp();
  const slug = slugify(opts.title);
  const { absPath, created } = uniqueTarget(dir, date, slug);
  const relPath = `${TYPE_DIR[opts.type]}/${date}-${slug}.md`;
  const now = new Date().toISOString();

  // Body: either adopt from an external file, or scaffold from the type template.
  let body = "";
  let adoptedFrontmatter: Record<string, unknown> | undefined;
  if (opts.fromFile) {
    const raw = await readFile(opts.fromFile, "utf8");
    // If the source already has frontmatter, preserve its body but we'll rewrite
    // the canonical fields below.
    const parsed = matter(raw);
    body = parsed.content.trim();
    adoptedFrontmatter = parsed.data;
  } else {
    const templatePath = join(config.vaultDir, "templates", `${opts.type}.md`);
    try {
      const tpl = readFileSync(templatePath, "utf8");
      body = renderTemplate(tpl, {
        id: docId(relPath),
        title: opts.title,
        now,
      });
      // The template already contains frontmatter; write it verbatim then patch
      // canonical fields via normalize, to respect tags/ai_model/source.
      const parsed = matter(body);
      const merged = normalizeFrontmatter({
        ...parsed.data,
        ...adoptedFrontmatter,
        id: docId(relPath),
        type: opts.type,
        title: opts.title,
        created: now,
        updated: now,
        tags: opts.tags && opts.tags.length ? opts.tags : parsed.data.tags ?? [],
        ai_model: opts.aiModel ?? parsed.data.ai_model ?? "",
        source: opts.source ?? parsed.data.source ?? "",
      });
      await writeFile(absPath, stringifyDoc({ data: merged, content: parsed.content }), "utf8");
      return { absPath, relPath, created };
    } catch {
      // No template? Fall through to build a minimal doc from scratch.
      body = `# ${opts.title}\n`;
    }
  }

  // Minimal doc construction (adopted file w/o template, or template missing).
  const fm = normalizeFrontmatter({
    ...adoptedFrontmatter,
    id: docId(relPath),
    type: opts.type,
    title: opts.title,
    created: now,
    updated: now,
    tags: opts.tags ?? [],
    ai_model: opts.aiModel ?? "",
    source: opts.source ?? "",
  });
  await writeFile(absPath, stringifyDoc({ data: fm, content: body }), "utf8");
  return { absPath, relPath, created };
}

/** Ensure the vault's top-level directories and templates exist. */
export function ensureVaultScaffold(config: VaultConfig): void {
  for (const t of ["sessions", "artifacts", "knowledge"] as const) {
    const d = join(config.vaultDir, t);
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
  }
  // uuid helper exposed for templates / future use
  void randomUUID;
}
