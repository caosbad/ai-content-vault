# ai-vault

> A local-first, git-versioned vault for retaining what AI produces during your
> work — session process logs, generated documents, and distilled knowledge —
> with hybrid full-text + vector retrieval so an AI agent can query it.
> **No cloud. No centralized AI provider. Migration is one command.**

---

## What it is

A scaffold that turns a plain folder of Markdown files into a queryable, versioned
knowledge base for AI-assisted work.

| Need | How ai-vault meets it |
|---|---|
| **Keep AI process / docs / results** | Dropped into `vault/` as Markdown with consistent frontmatter |
| **History & revert via GitHub** | Everything in `vault/` is git-tracked; `ai-vault commit` snapshots it |
| **No cloud / no centralized AI** | Local SQLite + transformers.js embeddings; Ollama optional |
| **Works with Obsidian / Logseq / etc.** | `vault/` is a standard Markdown vault — open it directly |
| **AI can retrieve & query** | Hybrid search: FTS5 (keyword) + sqlite-vec (semantic) |
| **Migrate anywhere easily** | `git clone` + `./bootstrap.sh` + `npm run index` |

## Layout

```
ai-vault/
├── vault/                 # The vault. Obsidian/Logseq open THIS folder.
│   ├── sessions/          #   AI session process logs
│   ├── artifacts/         #   AI-produced documents/results
│   ├── knowledge/         #   Distilled long-term knowledge
│   └── templates/         #   Frontmatter templates (committed)
├── src/                   # The tool itself (TypeScript)
├── services/              # Optional external services (docker-compose; empty by default)
├── data/                  # Derived index DB — gitignored, rebuilt on migration
├── bootstrap.sh           # One-command environment setup
└── .env.example           # Config template (committed); .env is local
```

## Quick start (first time)

```bash
git clone <your-repo> ai-vault && cd ai-vault
cp .env.example .env          # edit if needed
./bootstrap.sh                # checks Node, installs deps, readies env
npm run build
```

## Migrating to a new machine

The whole point. On any new host (cloud server, laptop, another cloud):

```bash
git clone <your-repo> ai-vault && cd ai-vault
./bootstrap.sh
npm run index                 # rebuilds the search index from Markdown (no migration of the DB)
```

That's it. Source data (Markdown, code, config templates) lives in git. Derived
data (the SQLite index, `node_modules`, downloaded models) is **regenerated**, never migrated.

### Migration notes

- **Embedding model downloads automatically** the first time `npm run index`
  runs on a new host. If `huggingface.co`'s CDN is slow/blocked on your network
  (common outside US/EU), set a mirror in `.env`:
  ```
  HF_ENDPOINT=https://hf-mirror.com
  ```
- **Switching embedding provider/model** (e.g. transformers → ollama, or a
  larger model) is safe: the next `index` run detects the change via a stored
  fingerprint and automatically drops + rebuilds the vector tables. FTS is
  unaffected. Set `EMBED_PROVIDER=ollama` + `OLLAMA_*` in `.env` to switch.
- **No cloud AI provider is ever required.** Both the default transformers.js
  path and the optional Ollama path run entirely on your hardware.

## Commands

```bash
ai-vault ingest <type> [file]          # file: session|artifact|knowledge
ai-vault index [--rebuild]             # scan vault → build FTS5 + vector index
ai-vault search <query> [-k N] [--mode fts|vec|hybrid]
ai-vault status                        # un-indexed files / uncommitted git changes
ai-vault commit [msg]                  # snapshot vault/ to git
ai-vault doctor                        # environment & index health self-check
```

## Configuration

See [`.env.example`](./.env.example). Key switches:

- `EMBED_PROVIDER=transformers` (default, zero-dependency) or `ollama`
- `TRANSFORMERS_MODEL`, `OLLAMA_URL`, `OLLAMA_EMBED_MODEL`
- `SEARCH_TOP_K`, `SEARCH_MIN_SCORE`

Switching embedding provider/model automatically triggers an index rebuild on
the next `index` run (vector dimensions are recorded and compared).

## Adding external services later

`services/docker-compose.yml` is an empty skeleton with bootstrap hooks. To add,
say, Postgres or a vector DB:

1. Add a service definition in `services/docker-compose.yml`.
2. Reference its config in `.env`.
3. `bootstrap.sh` already runs `docker compose up -d` when the file is non-empty.

No code changes needed for plain services.

## Status

Scaffold — Phase 1 (skeleton) complete. See the project roadmap in source:
storage → indexing → retrieval → git workflow → migration tooling.
# ai-content-vault
