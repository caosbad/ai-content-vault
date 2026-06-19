/**
 * Health self-check (the `doctor` command).
 *
 * Verifies the environment is sound and the index is consistent, reporting
 * problems clearly. Used by bootstrap.sh and as a standalone diagnostic. Exits
 * non-zero if anything critical is broken, so it can gate CI / cron jobs.
 */
import { execSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import type { VaultConfig } from "../config.js";
import { walkVault } from "../store/paths.js";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

function sh(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf8", timeout: 5000, stdio: ["pipe", "pipe", "pipe"] }).trim();
  } catch {
    return "";
  }
}

/** Run all checks; returns the list and an overall pass/fail. */
export async function doctor(config: VaultConfig): Promise<{ checks: Check[]; allOk: boolean }> {
  const checks: Check[] = [];

  // ── Node ──
  const nodeVer = process.versions.node;
  const nodeMajor = Number(nodeVer.split(".")[0]);
  checks.push({
    name: "Node.js",
    ok: nodeMajor >= 20,
    detail: `v${nodeVer} (need >=20)`,
  });

  // ── git ──
  const gitVer = sh("git --version");
  checks.push({
    name: "git",
    ok: !!gitVer,
    detail: gitVer || "not found",
  });

  // ── node_modules ──
  const hasDeps = existsSync(`${config.rootDir}/node_modules/better-sqlite3`);
  checks.push({
    name: "dependencies",
    ok: hasDeps,
    detail: hasDeps ? "installed" : "missing — run: npm install --include=dev",
  });

  // ── tsc/tsx ──
  const hasTsx = existsSync(`${config.rootDir}/node_modules/.bin/tsx`);
  checks.push({
    name: "dev toolchain (tsx/tsc)",
    ok: hasTsx,
    detail: hasTsx ? "ready" : "missing — run: npm install --include=dev",
  });

  // ── .env ──
  const hasEnv = existsSync(`${config.rootDir}/.env`);
  checks.push({
    name: ".env config",
    ok: hasEnv,
    detail: hasEnv ? "present" : "missing — run: cp .env.example .env",
  });

  // ── vault exists & has content ──
  let vaultFiles = 0;
  try {
    vaultFiles = (await walkVault(config.vaultDir)).length;
  } catch {
    /* ignore */
  }
  checks.push({
    name: "vault/",
    ok: vaultFiles > 0,
    detail: vaultFiles > 0 ? `${vaultFiles} markdown file(s)` : "empty or missing",
  });

  // ── index DB ──
  const dbExists = existsSync(config.indexDb);
  let dbSizeKb = 0;
  if (dbExists) dbSizeKb = Math.round(statSync(config.indexDb).size / 1024);
  checks.push({
    name: "search index",
    ok: dbExists,
    detail: dbExists ? `${dbSizeKb} KB at ${config.indexDb}` : "not built — run: npm run index",
  });

  // ── git repo health ──
  const inGit = !!sh(`cd ${config.rootDir} && git rev-parse --is-inside-work-tree`);
  const branch = sh(`cd ${config.rootDir} && git rev-parse --abbrev-ref HEAD`);
  checks.push({
    name: "git repository",
    ok: inGit,
    detail: inGit ? `branch: ${branch}` : "not a git repo",
  });

  const allOk = checks.every((c) => c.ok);
  return { checks, allOk };
}
