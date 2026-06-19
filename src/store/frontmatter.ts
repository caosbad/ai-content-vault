/**
 * Frontmatter read/write helpers.
 *
 * The frontmatter schema is the contract that makes vault files portable to
 * Obsidian/Logseq (they all read YAML front matter) AND queryable by our index
 * (which reads `type`, `tags`, timestamps). Keep it stable.
 */
import matter from "gray-matter";
import { readFile, writeFile } from "node:fs/promises";
import type { DocType } from "../config.js";

/** The canonical frontmatter shape for every vault document. */
export interface Frontmatter {
  id: string;
  type: DocType;
  title: string;
  created: string; // ISO 8601
  updated: string; // ISO 8601
  tags: string[];
  ai_model?: string;
  source?: string;
  [key: string]: unknown; // allow extra keys without breaking reads
}

/** A parsed document: frontmatter + the markdown body (without the fence). */
export interface ParsedDoc {
  data: Frontmatter;
  content: string;
}

/**
 * Parse a markdown file into frontmatter + body.
 * Returns a doc with nullish fields coerced to safe defaults so callers never
 * crash on a hand-edited file missing a field.
 */
export async function readDoc(absPath: string): Promise<ParsedDoc> {
  const raw = await readFile(absPath, "utf8");
  return parseDoc(raw);
}

/** Parse a markdown string (separated from disk I/O for testing). */
export function parseDoc(raw: string): ParsedDoc {
  const { data, content } = matter(raw);
  const fm = normalizeFrontmatter(data);
  return { data: fm, content };
}

/** Coerce arbitrary parsed YAML into our Frontmatter shape with safe defaults. */
export function normalizeFrontmatter(data: Record<string, unknown>): Frontmatter {
  const tags = Array.isArray(data.tags)
    ? data.tags.map(String)
    : typeof data.tags === "string" && data.tags.trim()
      ? data.tags.split(",").map((t) => t.trim())
      : [];
  const base: Frontmatter = {
    id: String(data.id ?? ""),
    type: (data.type as DocType) ?? "knowledge",
    title: String(data.title ?? "Untitled"),
    created: String(data.created ?? new Date().toISOString()),
    updated: String(data.updated ?? new Date().toISOString()),
    tags,
  };
  // Optional fields: only include when present and non-empty, so YAML output
  // never contains `undefined` (which js-yaml refuses to dump).
  if (data.ai_model) base.ai_model = String(data.ai_model);
  if (data.source) base.source = String(data.source);
  // Pass through any extra keys (custom metadata) untouched.
  const known = new Set([
    "id",
    "type",
    "title",
    "created",
    "updated",
    "tags",
    "ai_model",
    "source",
  ]);
  for (const [k, v] of Object.entries(data)) {
    if (!known.has(k) && v !== undefined && v !== null) (base as Record<string, unknown>)[k] = v;
  }
  return base;
}

/**
 * Serialize a ParsedDoc back to a markdown string (gray-matter stringifies the
 * YAML frontmatter). Stable output so diffs stay minimal.
 */
export function stringifyDoc(doc: ParsedDoc): string {
  const { content, data } = doc;
  return matter.stringify(content, data as Record<string, unknown>);
}

/** Write a ParsedDoc to disk. */
export async function writeDoc(absPath: string, doc: ParsedDoc): Promise<void> {
  await writeFile(absPath, stringifyDoc(doc), "utf8");
}

/** Update the `updated` timestamp and (optionally) merge new tags, then save. */
export async function touchDoc(
  absPath: string,
  opts: { addTags?: string[]; setTitle?: string } = {},
): Promise<ParsedDoc> {
  const doc = await readDoc(absPath);
  if (opts.setTitle) doc.data.title = opts.setTitle;
  if (opts.addTags) {
    const set = new Set([...doc.data.tags, ...opts.addTags]);
    doc.data.tags = [...set];
  }
  doc.data.updated = new Date().toISOString();
  await writeDoc(absPath, doc);
  return doc;
}
