/**
 * Vector indexing + semantic search via sqlite-vec.
 *
 * Design:
 *  - The vec0 virtual table holds (rowid, embedding). rowid is an integer; we
 *    store a mapping rowid → doc_id in `documents_vec_map` because vec0 0.1.x
 *    only accepts integer PKs (doc_id is a 16-hex string).
 *  - Embeddings are computed in batches by the configured EmbedProvider and
 *    stored as packed Float32 buffers.
 *  - Re-indexing is incremental: only docs whose content_hash changed (or that
 *    aren't yet embedded) get embedded. This keeps repeat `index` runs cheap.
 */
import type { Database as DB } from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import type { EmbedProvider } from "../embed/provider.js";

/** Map rowid <-> doc_id for the vec table. */
interface VecMapRow {
  rowid: number;
  doc_id: string;
  content_hash: string;
}

/** Ensure the vec table + map exist for the provider's dimension. */
export function ensureVecSchema(db: DB, dimension: number): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents_vec_map (
      rowid INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT UNIQUE NOT NULL,
      content_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_vec_map_doc ON documents_vec_map(doc_id);
  `);
  // vec0 table created separately (must not exist already with wrong dim).
  const exists = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='documents_vec'",
    )
    .get() as { name: string } | undefined;
  if (!exists) {
    // NOTE: dimension is interpolated because vec0's FLOAT[N] requires a literal.
    // It comes from our own provider config, never user input.
    db.exec(
      `CREATE VIRTUAL TABLE documents_vec USING vec0(embedding FLOAT[${dimension}])`,
    );
  }
}

/** Drop the vec table + map entirely (provider/model change, or --rebuild). */
export function dropVecSchema(db: DB): void {
  db.exec(`
    DROP TABLE IF EXISTS documents_vec;
    DROP TABLE IF EXISTS documents_vec_map;
  `);
}

/** Encode a Float32Array as a Buffer for sqlite-vec storage. */
function toBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

/** Decode a stored vec blob back to Float32Array (for debugging/inspection). */
export function fromBuffer(buf: Buffer): Float32Array {
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

export interface VecIndexStats {
  embedded: number;
  skipped: number; // already embedded with same content
  deleted: number;
}

/**
 * Embed all documents whose content changed since last vector-indexing.
 * Reads candidate doc_ids + content from the `documents` table (populated by
 * the FTS pass), so vec indexing must run AFTER fts indexing.
 */
export async function indexVec(
  db: DB,
  provider: EmbedProvider,
  batchSize = 16,
): Promise<VecIndexStats> {
  const stats: VecIndexStats = { embedded: 0, skipped: 0, deleted: 0 };
  const dimension = provider.dimension;

  // Ensure schema matches the active provider dimension.
  ensureVecSchema(db, dimension);

  // Map of doc_id -> stored content_hash for already-embedded docs.
  const prior = new Map<string, string>(
    (db.prepare("SELECT doc_id, content_hash FROM documents_vec_map").all() as VecMapRow[]).map(
      (r) => [r.doc_id, r.content_hash],
    ),
  );

  // All currently-indexed doc_ids (from FTS pass).
  const liveDocs = db.prepare("SELECT id FROM documents").all() as { id: string }[];
  const liveIds = new Set(liveDocs.map((d) => d.id));

  // Delete vec entries for docs no longer in the index.
  const orphans = [...prior.keys()].filter((id) => !liveIds.has(id));
  if (orphans.length > 0) {
    const lookup = db.prepare("SELECT rowid FROM documents_vec_map WHERE doc_id = ?");
    const delMap = db.prepare("DELETE FROM documents_vec_map WHERE doc_id = ?");
    const delVec = db.prepare("DELETE FROM documents_vec WHERE rowid = ?");
    const delTx = db.transaction((ids: string[]) => {
      for (const id of ids) {
        const r = lookup.get(id) as { rowid: number } | undefined;
        if (r) {
          delVec.run(r.rowid);
          delMap.run(id);
        }
      }
    });
    delTx(orphans);
    stats.deleted = orphans.length;
  }

  // Collect docs needing (re-)embedding.
  const getDoc = db.prepare(
    "SELECT id, content, content_hash FROM documents WHERE id = ?",
  );
  const toEmbed: { id: string; content: string; contentHash: string }[] = [];
  for (const { id } of liveDocs) {
    const row = getDoc.get(id) as { content: string; content_hash: string };
    if (prior.get(id) === row.content_hash) {
      stats.skipped++;
      continue;
    }
    toEmbed.push({ id, content: row.content, contentHash: row.content_hash });
  }

  // Embed in batches, insert as we go.
  const insMap = db.prepare(
    "INSERT INTO documents_vec_map(doc_id, content_hash) VALUES (?, ?) " +
      "ON CONFLICT(doc_id) DO UPDATE SET content_hash=excluded.content_hash",
  );
  const updateMapRowid = db.prepare(
    "UPDATE documents_vec_map SET rowid = ? WHERE doc_id = ?",
  );
  for (let i = 0; i < toEmbed.length; i += batchSize) {
    const batch = toEmbed.slice(i, i + batchSize);
    const vectors = await provider.embed(batch.map((b) => b.content));
    if (vectors.length !== batch.length) {
      throw new Error(
        `embedding count mismatch: ${vectors.length} != ${batch.length}`,
      );
    }
    const insVec = db.prepare("INSERT INTO documents_vec(embedding) VALUES (?)");
    const tx = db.transaction(() => {
      for (let j = 0; j < batch.length; j++) {
        // For re-embeds, remove the old vec row first.
        const existing = db
          .prepare("SELECT rowid FROM documents_vec_map WHERE doc_id = ?")
          .get(batch[j].id) as { rowid: number } | undefined;
        if (existing) {
          db.prepare("DELETE FROM documents_vec WHERE rowid = ?").run(existing.rowid);
        }
        const info = insVec.run(toBuffer(vectors[j]));
        const rowid = Number(info.lastInsertRowid);
        insMap.run(batch[j].id, batch[j].contentHash);
        updateMapRowid.run(rowid, batch[j].id);
        stats.embedded++;
      }
    });
    tx();
  }

  return stats;
}

export interface VecHit {
  rel_path: string;
  title: string;
  type: string | null;
  score: number; // normalized 0..1 (1 = identical)
  snippet: string;
}

/**
 * Semantic search: embed the query, find nearest vectors, join to documents.
 * `distance` is L2 squared (vec0 default); convert to a 0..1 similarity.
 */
export async function searchVec(
  db: DB,
  provider: EmbedProvider,
  query: string,
  limit: number,
): Promise<VecHit[]> {
  const [qvec] = await provider.embed([query]);
  const buf = toBuffer(qvec);
  const rows = db
    .prepare(`
      SELECT m.doc_id, v.distance, d.rel_path, d.title, d.type,
             substr(d.content, 1, 160) AS snippet
      FROM documents_vec v
      JOIN documents_vec_map m ON m.rowid = v.rowid
      JOIN documents d ON d.id = m.doc_id
      WHERE v.embedding MATCH ? AND k = ?
      ORDER BY v.distance ASC
    `)
    .all(buf, limit) as Array<{
    doc_id: string;
    distance: number;
    rel_path: string;
    title: string;
    type: string | null;
    snippet: string;
  }>;

  return rows.map((r) => ({
    rel_path: r.rel_path,
    title: r.title,
    type: r.type,
    score: l2ToSimilarity(r.distance),
    snippet: r.snippet,
  }));
}

/** Convert L2-squared distance to a 0..1 similarity (normalized embeddings). */
function l2ToSimilarity(l2sq: number): number {
  // For normalized vectors, l2sq = 2(1 - cos), so cos = 1 - l2sq/2.
  return Math.max(0, 1 - l2sq / 2);
}
