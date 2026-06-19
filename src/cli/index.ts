#!/usr/bin/env node
/**
 * ai-vault CLI entry point.
 *
 * Subcommands are wired up incrementally as each phase lands:
 *   - ingest  (Phase 2) ✅
 *   - index   (Phase 3)
 *   - search  (Phase 3)
 *   - status  (Phase 4)
 *   - commit  (Phase 4)
 *   - doctor  (Phase 5)
 *
 * Run via `npm run ai-vault -- <command>` or the `ai-vault` bin after build.
 */
import { Command } from "commander";
import { loadConfig } from "../config.js";
import { ingest } from "../store/ingest.js";
import { isDocType, walkVault } from "../store/paths.js";
import { ensureVaultScaffold } from "../store/ingest.js";

const program = new Command();

program
  .name("ai-vault")
  .description("Local-first, git-versioned AI knowledge vault")
  .version("0.1.0");

// ── ingest ───────────────────────────────────────────────────
program
  .command("ingest")
  .description("Create a new vault document from a template or adopt an external file")
  .argument("<type>", "session | artifact | knowledge")
  .argument("<title>", "document title")
  .option("-f, --from <file>", "adopt an existing file's content into the vault")
  .option("-t, --tags <tags>", "comma-separated tags", "")
  .option("-m, --model <model>", "AI model that produced this (provenance)")
  .option("-s, --source <source>", "where this came from (provenance)")
  .action(async (type: string, title: string, opts: {
    from?: string; tags?: string; model?: string; source?: string;
  }) => {
    if (!isDocType(type)) {
      console.error(`error: type must be one of session|artifact|knowledge, got "${type}"`);
      process.exit(1);
    }
    const config = loadConfig();
    ensureVaultScaffold(config);
    const tags = opts.tags ? opts.tags.split(",").map((t) => t.trim()).filter(Boolean) : [];
    const result = await ingest(config, {
      title,
      type,
      fromFile: opts.from,
      tags,
      aiModel: opts.model,
      source: opts.source,
    });
    console.log(`${result.created ? "created" : "updated"}: ${result.relPath}`);
  });

// ── status ──────────────────────────────────────────────────
program
  .command("status")
  .description("Show vault file count, breakdown by type, and git status")
  .action(async () => {
    const config = loadConfig();
    const files = await walkVault(config.vaultDir);
    const byType: Record<string, number> = {};
    for (const f of files) {
      const k = f.type ?? "other";
      byType[k] = (byType[k] ?? 0) + 1;
    }
    console.log(`vault: ${config.vaultDir}`);
    console.log(`markdown files: ${files.length}`);
    for (const [k, v] of Object.entries(byType)) {
      console.log(`  ${k}: ${v}`);
    }
    // Git status
    const { gitStatus } = await import("../git/workflow.js");
    const gs = gitStatus(config);
    console.log(`\ngit: ${gs.branch} (${gs.lastCommit})`);
    console.log(`changed files: ${gs.totalChanged}`);
    if (gs.changed.length > 0) {
      for (const p of gs.changed) console.log(`  ${p}`);
    }
  });

// ── index ───────────────────────────────────────────────────
program
  .command("index")
  .description("Build/rebuild the search index (full-text + vectors)")
  .option("--rebuild", "drop and recreate all index tables")
  .option("--fts-only", "skip vector embedding (FTS only)")
  .action(async (opts: { rebuild?: boolean; ftsOnly?: boolean }) => {
    const config = loadConfig();
    const { openIndex, rebuildAllTables } = await import("../indexer/db.js");
    const { indexFts } = await import("../indexer/fts.js");
    const db = openIndex(config);
    if (opts.rebuild) {
      rebuildAllTables(db);
      console.log("index: cleared all tables (--rebuild)");
    }
    const stats = await indexFts(db, config.vaultDir);
    console.log(
      `fts: scanned=${stats.scanned} added=${stats.added} updated=${stats.updated} unchanged=${stats.unchanged} deleted=${stats.deleted}`,
    );
    if (opts.ftsOnly) {
      db.close();
      return;
    }
    // Vector pass: embed any changed/new docs.
    const { createEmbedProvider, providerFingerprint } = await import("../embed/provider.js");
    const { indexVec, dropVecSchema } = await import("../indexer/vec.js");
    const { readMeta, setMeta } = await import("../indexer/db.js");
    const provider = await createEmbedProvider(config);
    const fp = providerFingerprint(provider);

    // Detect provider/model change → auto-rebuild vec tables.
    const meta = readMeta(db);
    if (meta.embed_provider && meta.embed_provider !== fp) {
      console.log(
        `vec: provider changed (${meta.embed_provider} → ${fp}), rebuilding vector tables`,
      );
      dropVecSchema(db);
    }
    setMeta(db, "embed_provider", fp);

    const vstats = await indexVec(db, provider);
    console.log(
      `vec: embedded=${vstats.embedded} skipped=${vstats.skipped} deleted=${vstats.deleted} (provider=${provider.name} dim=${provider.dimension})`,
    );
    db.close();
  });

// ── search ──────────────────────────────────────────────────
program
  .command("search")
  .description("Search the vault. Default mode is hybrid (FTS + semantic).")
  .argument("<query>")
  .option("-k, --top <n>", "number of results", "8")
  .option(
    "--mode <mode>",
    "fts (keyword) | vec (semantic) | hybrid (both, fused)",
    "hybrid",
  )
  .action(async (query: string, opts: { top: string; mode: string }) => {
    const config = loadConfig();
    const limit = Math.max(1, Number(opts.top) || 8);
    const mode = opts.mode as "fts" | "vec" | "hybrid";
    const { openIndex } = await import("../indexer/db.js");
    const db = openIndex(config);

    const wantFts = mode === "fts" || mode === "hybrid";
    const wantVec = mode === "vec" || mode === "hybrid";

    let ftsHits: Awaited<ReturnType<typeof import("../indexer/fts.js").searchFts>> = [];
    let vecHits: Awaited<ReturnType<typeof import("../indexer/vec.js").searchVec>> = [];

    if (wantFts) {
      const { searchFts } = await import("../indexer/fts.js");
      ftsHits = searchFts(db, query, limit);
    }
    if (wantVec) {
      const { createEmbedProvider } = await import("../embed/provider.js");
      const { searchVec } = await import("../indexer/vec.js");
      try {
        const provider = await createEmbedProvider(config);
        vecHits = await searchVec(db, provider, query, limit);
      } catch (err) {
        console.error(
          `vec search unavailable: ${(err as Error).message} (falling back to fts-only)`,
        );
      }
    }

    db.close();

    // Fuse results for hybrid; otherwise just use the single list.
    let hits: Array<{
      rel_path: string;
      title: string;
      type: string | null;
      score: number;
      sources?: string[];
      snippet: string;
    }>;
    if (mode === "hybrid") {
      const { fuseHits } = await import("../search/hybrid.js");
      hits = fuseHits(ftsHits, vecHits, limit);
    } else if (mode === "fts") {
      hits = ftsHits;
    } else {
      hits = vecHits;
    }

    if (hits.length === 0) {
      console.log(`no results for "${query}" (${mode})`);
      return;
    }
    console.log(`\n# ${hits.length} result(s) for "${query}" [mode=${mode}]\n`);
    for (const h of hits) {
      const src = h.sources ? ` {${h.sources.join("+")}}` : "";
      console.log(`[${h.score.toFixed(3)}${src}] ${h.rel_path}`);
      console.log(`  ${h.title}`);
      console.log(`  ${h.snippet.replace(/\n/g, " ").slice(0, 140)}`);
      console.log("");
    }
  });

program
  .command("commit")
  .description("Stage vault/ + src/ changes and create a git commit")
  .argument("[message]", "commit message")
  .action(async (msg?: string) => {
    const config = loadConfig();
    const { gitCommit } = await import("../git/workflow.js");
    const result = gitCommit(config, msg);
    if (result.count === 0) {
      console.log("nothing to commit (working tree clean for vault/src)");
      return;
    }
    console.log(`committed ${result.count} file(s): ${result.hash}`);
  });

program
  .command("doctor")
  .description("Environment & index health self-check")
  .action(async () => {
    const config = loadConfig();
    const { doctor } = await import("../migrate/doctor.js");
    const { checks, allOk } = await doctor(config);
    const label = (ok: boolean) => (ok ? "✓" : "✗");
    for (const c of checks) {
      console.log(`${label(c.ok)} ${c.name.padEnd(20)} ${c.detail}`);
    }
    console.log("");
    if (allOk) {
      console.log("all checks passed.");
    } else {
      console.log("some checks failed — see details above.");
      process.exit(1);
    }
  });

program.parseAsync().catch((err) => {
  console.error(err);
  process.exit(1);
});
