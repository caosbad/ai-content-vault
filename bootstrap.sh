#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# ai-vault bootstrap: one-command setup for a fresh machine.
#
# Run after `git clone <repo>` on any host (cloud server, laptop, another
# cloud). Brings the environment up so `npm run index` can rebuild the
# search index from the committed Markdown vault.
#
# This script is idempotent — safe to re-run anytime.
# ─────────────────────────────────────────────────────────────
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

GREEN='\033[0;32m'
YELLOW='\033[0;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

ok()    { echo -e "${GREEN}✓${NC} $1"; }
warn()  { echo -e "${YELLOW}⚠${NC} $1"; }
fail()  { echo -e "${RED}✗${NC} $1"; exit 1; }
step()  { echo -e "\n${YELLOW}▸${NC} $1"; }

echo "ai-vault bootstrap — $ROOT_DIR"

# ── 1. Node version ──────────────────────────────────────────
step "Checking Node.js"
if ! command -v node >/dev/null 2>&1; then
  fail "Node.js not found. Install Node 20+ (see .nvmrc). If you use nvm: nvm install."
fi
NODE_MAJOR=$(node -e "console.log(process.versions.node.split('.')[0])")
REQUIRED=20
if [ "$NODE_MAJOR" -lt "$REQUIRED" ]; then
  fail "Node $NODE_MAJOR found, need >= $REQUIRED. See .nvmrc."
fi
NODE_VER=$(node --version)
if [ -f .nvmrc ]; then
  ok "Node $NODE_VER (expected $(cat .nvmrc).x per .nvmrc)"
else
  ok "Node $NODE_VER"
fi

# ── 2. npm dependencies ──────────────────────────────────────
step "Installing npm dependencies (including dev)"
# Some hosts set NODE_ENV=production / npm omit=dev, which would skip the
# TypeScript toolchain. Force-include dev so tsc/tsx are available.
if [ -f package-lock.json ]; then
  npm ci --include=dev 2>/dev/null || npm install --include=dev
else
  npm install --include=dev
fi
ok "dependencies installed"

# ── 3. Build ─────────────────────────────────────────────────
step "Building TypeScript"
if npx --no-install tsc --noEmit 2>/dev/null || ./node_modules/.bin/tsc --noEmit; then
  ok "type-check passed"
else
  warn "type-check reported issues (non-fatal; tsx can still run sources)"
fi

# ── 4. .env from template ────────────────────────────────────
step "Configuring environment"
if [ ! -f .env ]; then
  if [ -f .env.example ]; then
    cp .env.example .env
    ok "created .env from .env.example (edit if needed)"
  else
    warn "no .env.example found; skipping"
  fi
else
  ok ".env already exists"
fi

# ── 5. Create derived dirs ───────────────────────────────────
step "Ensuring directories"
mkdir -p data .cache/transformers vault/sessions vault/artifacts vault/knowledge vault/templates
ok "data/ and vault/ subdirs ready"

# ── 6. Optional: docker services ─────────────────────────────
step "Checking for external services"
if [ -f services/docker-compose.yml ] && command -v docker >/dev/null 2>&1; then
  # Use `docker compose config` to resolve the file accurately (ignores
  # comments, validates syntax). It prints service names under `services:`.
  SVC_COUNT=$(docker compose -f services/docker-compose.yml config --services 2>/dev/null | wc -l | tr -d ' ')
  if [ "$SVC_COUNT" -gt 0 ]; then
    docker compose -f services/docker-compose.yml up -d
    ok "started $SVC_COUNT service(s) via docker compose"
  else
    ok "no external services defined (skeleton) — skipping docker"
  fi
elif [ -f services/docker-compose.yml ]; then
  ok "docker not installed; services/docker-compose.yml present but skipped"
else
  ok "no services/docker-compose.yml — skipping"
fi

# ── 7. Rebuild index? ────────────────────────────────────────
step "Search index"
if [ -f data/index.sqlite ]; then
  ok "index database exists (run 'npm run index' to refresh)"
else
  echo -e "  ${YELLOW}Index not built yet.${NC} To build it (full-text + vectors):"
  echo -e "  ${GREEN}npm run index${NC}"
fi

echo ""
ok "bootstrap complete. Next:"
echo "    npm run index      # build the search index from vault/"
echo "    npm run ai-vault -- status"
echo "    npm run ai-vault -- search \"your query\""
