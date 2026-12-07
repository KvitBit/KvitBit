#!/usr/bin/env bash
set -euo pipefail

git diff --name-only --no-renames "$1" "$2" -- \
  apps packages assets infra/alchemy Dockerfile docker .dockerignore .github/workflows/deploy.yml \
  scripts/release/deploy-relevant-diff.sh scripts/release/record-production-backend.sh \
  package.json bun.lock patches tsconfig.base.json tsconfig.effect.json turbo.json \
  ':!apps/mobile/android/**' ':!apps/mobile/ios/**' ':!apps/mobile/plugins/**' \
  ':!apps/mobile/code-signing/**' ':!apps/mobile/release/**' \
  ':!*.native.*' ':!*.android.*' ':!*.ios.*' ':!*.md' ':!*.test.*' ':!*.spec.*' \
  ':!**/test/**' ':!**/testing/**'
