/**
 * Hybrid search: combine FTS5 (keyword) and vector (semantic) results via
 * Reciprocal Rank Fusion (RRF).
 *
 * Why RRF instead of weighted score averaging: FTS bm25-similarities and vec
 * cosine-similarities live on different scales and aren't directly comparable.
 * RRF only uses RANK positions, so it's scale-invariant and parameter-light —
 * the standard approach for fusing heterogeneous retrievers.
 *
 * Each retriever contributes 1 / (k + rank) per document (k=60 is the classic
 * constant from the original TREC paper). We sum across retrievers and sort.
 */
import type { FtsHit } from "../indexer/fts.js";
import type { VecHit } from "../indexer/vec.js";

/** Common shape after fusion. */
export interface HybridHit {
  rel_path: string;
  title: string;
  type: string | null;
  /** Fused RRF score (higher = better). */
  score: number;
  /** Which retrievers matched: 'fts', 'vec', or both. */
  sources: string[];
  snippet: string;
}

const RRF_K = 60;

/** Fuse FTS and vec result lists by reciprocal rank. */
export function fuseHits(
  ftsHits: FtsHit[],
  vecHits: VecHit[],
  limit: number,
): HybridHit[] {
  // Key by rel_path so a doc found by both retrievers merges into one entry.
  const byPath = new Map<string, HybridHit>();

  const add = (
    hits: Array<{ rel_path: string; title: string; type: string | null; snippet: string }>,
    source: string,
  ) => {
    hits.forEach((h, rank) => {
      const contribution = 1 / (RRF_K + rank + 1);
      let entry = byPath.get(h.rel_path);
      if (!entry) {
        entry = {
          rel_path: h.rel_path,
          title: h.title,
          type: h.type,
          score: 0,
          sources: [],
          snippet: h.snippet,
        };
        byPath.set(h.rel_path, entry);
      }
      entry.score += contribution;
      if (!entry.sources.includes(source)) entry.sources.push(source);
    });
  };

  add(ftsHits, "fts");
  add(vecHits, "vec");

  return [...byPath.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
