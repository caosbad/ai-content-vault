/**
 * Git workflow helpers: status (uncommitted vault changes) and commit.
 *
 * These shell out to the `git` CLI rather than using a Node git library, to
 * keep the dependency tree minimal and because git CLI is always available
 * where this tool runs.
 *
 * All git operations are scoped to the project root (where .git lives).
 */
import { execSync } from "node:child_process";
import { resolve } from "node:path";
import type { VaultConfig } from "../config.js";

/** Result of `git status --porcelain` for files we care about. */
export interface GitStatus {
  /** Paths (relative to root) of modified/staged/untracked files in vault/. */
  changed: string[];
  /** Total count of all changed files (including non-vault). */
  totalChanged: number;
  /** Current branch name. */
  branch: string;
  /** Last commit hash (short). */
  lastCommit: string;
}

/** Run a git command from the project root and return trimmed stdout. */
function git(rootDir: string, args: string): string {
  try {
    return execSync(`git ${args}`, {
      cwd: rootDir,
      encoding: "utf8",
      timeout: 10000,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Check git status for the vault directory.
 * Returns changed vault files, branch, and last commit info.
 */
export function gitStatus(config: VaultConfig): GitStatus {
  const rootDir = config.rootDir;
  const branch = git(rootDir, "rev-parse --abbrev-ref HEAD") || "(detached)";
  const lastCommit = git(rootDir, "log --oneline -1") || "(no commits)";
  const porcelain = git(rootDir, "status --porcelain");
  const lines = porcelain.split("\n").filter(Boolean);
  const totalChanged = lines.length;
  const vaultDir = config.vaultDir;

  // Filter to files under vault/ (or src/ for code changes — useful for status).
  const changed = lines
    .filter((line) => {
      const path = line.slice(3).trim();
      return path.startsWith(vaultDir) || path.startsWith("src/");
    })
    .map((line) => line.slice(3).trim());

  return { changed, totalChanged, branch, lastCommit };
}

/**
 * Stage and commit vault/ changes (and optionally src/).
 * Returns the new commit hash.
 */
export function gitCommit(
  config: VaultConfig,
  message?: string,
): { hash: string; count: number } {
  const rootDir = config.rootDir;
  const defaultMsg = `chore(vault): snapshot ${new Date().toISOString()}`;
  const msg = message || defaultMsg;

  // Stage vault/ + src/ + scripts/ + root config/doc files.
  git(rootDir, "add vault/ src/ scripts/ SKILL.md bootstrap.sh package.json package-lock.json tsconfig.json .nvmrc .gitignore .env.example README.md services/");

  // Check if there's anything to commit.
  const diff = git(rootDir, "diff --cached --stat");
  if (!diff) {
    return { hash: "", count: 0 };
  }

  const count = diff.split("\n").length;
  // Use -F - to read the message from stdin, so multi-line messages survive
  // intact (JSON.stringify collapses newlines into literal \n).
  execSync(`git commit -F -`, {
    cwd: rootDir,
    encoding: "utf8",
    timeout: 10000,
    input: msg,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const hash = git(rootDir, "rev-parse --short HEAD");
  return { hash, count };
}
