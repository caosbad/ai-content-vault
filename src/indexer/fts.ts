/**
 * FTS5 indexing pipeline.
 *
 * Incremental by content hash: a file is re-indexed only if its bytes changed
 * since last run. Deleted files are pruned. This keeps `index` cheap on repeat
 * runs — important because the AI will re-index frequently.
 *
 * FTS rowid mapping: we store `doc_id` as an UNINDEXED FTS column and key FTS
 * rows by that string (delete-by-doc_id, insert-with-doc_id). No fragile rowid
 * arithmetic.
 */
import type { Database as DB } from "better-sqlite3";
import { readDoc } from "../store/frontmatter.js";
import { contentHash, docId, walkVault } from "../store/paths.js";

export interface IndexStats {
  scanned: number;
  added: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

/** Fetch the currently-indexed rel_path → content_hash map (for diffing). */
function indexedPaths(db: DB): Map<string, string> {
  const rows = db.prepare(`SELECT rel_path, content_hash FROM documents`).all() as {
    rel_path: string;
    content_hash: string;
  }[];
  return new Map(rows.map((r) => [r.rel_path, r.content_hash]));
}

/** Insert or replace a document row + its FTS row, in one transaction. */
function upsertDoc(
  db: DB,
  row: {
    id: string;
    rel_path: string;
    title: string;
    type: string | null;
    tags: string;
    content: string;
    content_hash: string;
    mtime_ms: number;
  },
): void {
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO documents (id, rel_path, title, type, tags, content, content_hash, mtime_ms, indexed_at)
      VALUES (@id, @rel_path, @title, @type, @tags, @content, @content_hash, @mtime_ms, @indexed_at)
      ON CONFLICT(rel_path) DO UPDATE SET
        id=excluded.id, title=excluded.title, type=excluded.type, tags=excluded.tags,
        content=excluded.content, content_hash=excluded.content_hash, mtime_ms=excluded.mtime_ms,
        indexed_at=excluded.indexed_at
    `).run({ ...row, indexed_at: Date.now() });

    // FTS: remove any prior entry for this doc_id, then insert fresh.
    db.prepare(`DELETE FROM documents_fts WHERE doc_id = ?`).run(row.id);
    db.prepare(
      `INSERT INTO documents_fts (doc_id, title, content) VALUES (?, ?, ?)`,
    ).run(row.id, row.title, row.content);
  });
  tx();
}

/** Remove a document + its FTS entry. */
function removeDoc(db: DB, relPath: string): void {
  const row = db.prepare(`SELECT id FROM documents WHERE rel_path = ?`).get(relPath) as
    | { id: string }
    | undefined;
  if (!row) return;
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM documents_fts WHERE doc_id = ?`).run(row.id);
    db.prepare(`DELETE FROM documents WHERE id = ?`).run(row.id);
  });
  tx();
}

/**
 * Scan the vault and bring the FTS index up to date.
 * Returns counts for a status report.
 */
export async function indexFts(db: DB, vaultDir: string): Promise<IndexStats> {
  const stats: IndexStats = {
    scanned: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    deleted: 0,
  };
  const files = await walkVault(vaultDir);
  const seen = new Set<string>();
  const prior = indexedPaths(db);

  for (const f of files) {
    stats.scanned++;
    seen.add(f.relPath);
    const hash = await contentHash(f.absPath);
    const prev = prior.get(f.relPath);
    if (prev === hash) {
      stats.unchanged++;
      continue;
    }

    let title = f.relPath;
    let type: string | null = f.type;
    let tags: string[] = [];
    let content = "";
    try {
      const doc = await readDoc(f.absPath);
      title = doc.data.title;
      type = doc.data.type;
      tags = doc.data.tags;
      // Prefix tags so they're searchable as `tag:foo`-ish, and also fold them
      // into the searchable text so a plain query for a tag term matches.
      content = doc.content;
    } catch {
      // Not valid markdown / parse error — index raw file content as fallback.
      const { readFileSync } = await import("node:fs");
      content = readFileSync(f.absPath, "utf8");
    }

    // Make tags searchable: append a synthetic "tags:" line to the indexed text.
    const searchable = tags.length
      ? `${content}\n\n[tags: ${tags.join(", ")}]`
      : content;

    upsertDoc(db, {
      id: docId(f.relPath),
      rel_path: f.relPath,
      title,
      type,
      tags: JSON.stringify(tags),
      content: searchable,
      content_hash: hash,
      mtime_ms: f.mtimeMs,
    });
    if (prev) stats.updated++;
    else stats.added++;
  }

  // Prune files that no longer exist on disk.
  for (const relPath of prior.keys()) {
    if (!seen.has(relPath)) {
      removeDoc(db, relPath);
      stats.deleted++;
    }
  }

  return stats;
}

/**
 * Decide whether a query term should use the fast trigram FTS path.
 * Trigram is reliable for ASCII tokens of length ≥ 3, but the SQLite
 * trigram tokenizer mis-handles CJK substring queries in some cases
 * (especially across ASCII/CJK boundaries). For any term containing non-ASCII
 * we fall back to a robust LIKE scan — slower, but always correct.
 */
function isAsciiTerm(term: string): boolean {
  return /^[\x00-\x7f]+$/.test(term);
}

/**
 * Build the FTS5 MATCH expression for trigram tokenization, using ONLY the
 * ASCII terms of length ≥ 3. Non-ASCII/short terms are handled via LIKE.
 */
function toFtsQuery(query: string): string {
  const terms: string[] = [];
  for (const rawTok of query.trim().split(/\s+/)) {
    const clean = rawTok.replace(/["*+\-:()]/g, "");
    if (clean.length >= 3 && isAsciiTerm(clean)) terms.push(`"${clean}"`);
  }
  return terms.join(" AND ");
}

/** Terms that must be matched via LIKE (non-ASCII, or ASCII of length 1-2). */
function likeTerms(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["*+\-:()]/g, ""))
    .filter((t) => t.length > 0 && (!isAsciiTerm(t) || t.length < 3));
}

export interface FtsHit {
  rel_path: string;
  title: string;
  type: string | null;
  score: number; // normalized 0..1
  snippet: string;
}

/**
 * Full-text search. Hybrid strategy:
 *  1. ASCII terms ≥3 chars  → trigram FTS5 MATCH (fast).
 *  2. Non-ASCII / short terms → LIKE scan (always correct, esp. for CJK).
 *  When both kinds are present, we run FTS first, then LIKE-filter the FTS
 *  result set (keeps it correct AND fast for the common case).
 */
export function searchFts(db: DB, query: string, limit: number): FtsHit[] {
  const ftsExpr = toFtsQuery(query);
  const likes = likeTerms(query);
  const likeParams = likes.map((t) => `%${t.toLowerCase()}%`);

  // No usable terms at all.
  if (!ftsExpr && likes.length === 0) return [];

  // Pure LIKE path (no ASCII ≥3 terms).
  if (!ftsExpr) {
    const clauses = likes.map(() => `lower(d.content) LIKE ?`).join(" AND ");
    const rows = db
      .prepare(`
        SELECT d.rel_path, d.title, d.type, 0 AS raw_score,
               substr(d.content, 1, 160) AS snippet
        FROM documents d
        WHERE ${clauses}
        LIMIT ?
      `)
      .all(...likeParams, limit) as Array<{
      rel_path: string;
      title: string;
      type: string | null;
      raw_score: number;
      snippet: string;
    }>;
    return rows.map((r) => ({
      rel_path: r.rel_path,
      title: r.title,
      type: r.type,
      score: 1.0,
      snippet: r.snippet,
    }));
  }

  // FTS path, optionally narrowed by LIKE for non-ASCII terms.
  const likeJoin = likes.length
    ? ` AND ${likes.map(() => `lower(d.content) LIKE ?`).join(" AND ")}`
    : "";
  const rows = db
    .prepare(`
      SELECT d.rel_path, d.title, d.type,
             bm25(documents_fts) AS raw_score,
             snippet(documents_fts, 2, '«', '»', ' … ', 12) AS snippet
      FROM documents_fts
      JOIN documents d ON d.id = documents_fts.doc_id
      WHERE documents_fts MATCH ?${likeJoin}
      ORDER BY raw_score ASC
      LIMIT ?
    `)
    .all(ftsExpr, ...likeParams, limit) as Array<{
    rel_path: string;
    title: string;
    type: string | null;
    raw_score: number;
    snippet: string;
  }>;

  return rows.map((r) => ({
    rel_path: r.rel_path,
    title: r.title,
    type: r.type,
    score: bm25ToSimilarity(r.raw_score),
    snippet: r.snippet,
  }));
}

/** Convert FTS5 bm25 (negative, unbounded) to a 0..1 similarity. */
function bm25ToSimilarity(raw: number): number {
  // raw is <= 0; map -raw through a saturating function.
  const x = Math.max(0, -raw);
  return 1 / (1 + x / 2);
}
