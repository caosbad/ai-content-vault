/**
 * SQLite database handle + schema management.
 *
 * One DB file (gitignored, regenerated on migration) holds:
 *   - documents        : metadata + raw content + content hash (change detection)
 *   - documents_fts    : FTS5 virtual table over title+content (keyword search)
 *   - documents_vec    : sqlite-vec virtual table over embeddings (semantic)
 *   - index_meta       : key/value for provider name, dimension, model id, etc.
 *
 * The vec table is created lazily — FTS must work even before any embedding
 * provider is wired up (Phase 3a ships before 3b).
 */
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Database as DB } from "better-sqlite3";
import type { VaultConfig } from "../config.js";

export interface IndexMeta {
  embed_provider?: string;
  embed_model?: string;
  embed_dimension?: number;
  schema_version?: number;
  last_indexed_at?: string;
}

/** Open (creating dirs as needed) and migrate the index database. */
export function openIndex(config: VaultConfig): DB {
  mkdirSync(dirname(config.indexDb), { recursive: true });
  const db = new Database(config.indexDb);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // Load sqlite-vec extension once per connection so vec0 tables are available.
  sqliteVec.load(db);
  migrate(db);
  return db;
}

const SCHEMA_VERSION = 1;

/** Idempotent schema creation/migration. */
function migrate(db: DB): void {
  // Schema version bookkeeping
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);`);
  const row = db.prepare(`SELECT version FROM schema_version`).get() as
    | { version: number }
    | undefined;
  const current = row?.version ?? 0;
  if (current < 1) {
    applyV1(db);
  }
  if (current < SCHEMA_VERSION) {
    db.prepare(`INSERT OR REPLACE INTO schema_version(version) VALUES (?)`).run(
      SCHEMA_VERSION,
    );
  }
}

/** V1 schema: documents, FTS5, meta. Vector table is added separately (Phase 3c). */
function applyV1(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id           TEXT PRIMARY KEY,          -- sha256(relPath)[:16]
      rel_path     TEXT UNIQUE NOT NULL,
      title        TEXT NOT NULL,
      type         TEXT,
      tags         TEXT,                       -- JSON array
      content      TEXT NOT NULL,
      content_hash TEXT NOT NULL,              -- sha256(file bytes); change detection
      mtime_ms     INTEGER NOT NULL,
      indexed_at   INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(type);

    -- Full-text search. doc_id is UNINDEXED so we can join back to documents
    -- without fragile rowid math. The trigram tokenizer (SQLite 3.34+) does
    -- substring matching, which handles CJK well (no word boundaries in CJK).
    -- Queries of <3 chars fall back to a LIKE scan in fts.ts.
    CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
      doc_id UNINDEXED,
      title,
      content,
      tokenize = 'trigram case_sensitive 0'
    );

    CREATE TABLE IF NOT EXISTS index_meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `);
}

/** Read all index metadata as a plain object. */
export function readMeta(db: DB): IndexMeta {
  const rows = db.prepare(`SELECT key, value FROM index_meta`).all() as {
    key: string;
    value: string;
  }[];
  const out: IndexMeta = {};
  for (const { key, value } of rows) {
    if (key === "embed_dimension") {
      out.embed_dimension = Number(value);
    } else if (key === "schema_version") {
      out.schema_version = Number(value);
    } else {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  return out;
}

/** Set one metadata key. */
export function setMeta(db: DB, key: string, value: string | number): void {
  db.prepare(
    `INSERT OR REPLACE INTO index_meta(key, value) VALUES (?, ?)`,
  ).run(key, String(value));
}

/** Create the sqlite-vec virtual table (only when an embedding provider exists). */
export function ensureVecTable(db: DB, dimension: number): void {
  // sqlite-vec registers as a module named 'vec0'.
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS documents_vec USING vec0(
      id INTEGER PRIMARY KEY,
      embedding FLOAT[${dimension}]
    );
  `);
}

/** Drop and recreate the vec table — used on provider/model change (Phase 3d). */
export function dropVecTable(db: DB): void {
  db.exec(`DROP TABLE IF EXISTS documents_vec;`);
}

/** Hard reset: drop all index tables (the --rebuild path). */
export function rebuildAllTables(db: DB): void {
  db.exec(`
    DELETE FROM documents_fts;
    DELETE FROM documents;
    DROP TABLE IF EXISTS documents_vec;
  `);
}
