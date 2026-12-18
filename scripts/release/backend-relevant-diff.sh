#!/usr/bin/env bash
set -euo pipefail

# Paths that can change the serving production backend or wire contract.
# Exhaustively verified against the transitive import closure of apps/server by
# apps/mobile/release/ota-backend-closure.verify.test.ts.
git diff --name-only --no-renames "$1" "$2" -- \
  apps/server \
  packages/adapters \
  packages/api-contract \
  packages/brand \
  packages/config-contract \
  packages/core \
  packages/db \
  packages/domain \
  packages/theme \
  packages/ui-port/src/view-models \
  packages/ui-port/src/i18n \
  packages/ui-port/src/text.ts \
  packages/ui-port/src/format/number.ts \
  packages/ui-port/src/json.ts \
  scripts/release/record-production-backend.sh \
  Dockerfile docker .dockerignore \
  package.json bun.lock patches tsconfig.base.json tsconfig.effect.json \
  ':!*.md' ':!*.test.*' ':!*.spec.*' ':!**/test/**' ':!**/testing/**'
