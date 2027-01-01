#!/usr/bin/env bash
# Run only from the trusted main checkout while holding kvitbit-preview-environment.
set -euo pipefail

: "${TEMPLATE_PROJECT:?}" "${TEMPLATE_BRANCH:?}" "${KVITBIT_DB_MIGRATION_OWNER_URL:?}"
if [[ "$TEMPLATE_PROJECT" == hidden-hall-00717862 ]]; then
  echo "Refusing to migrate production" >&2
  exit 1
fi

identity=$(bun - <<'JS'
import { SQL } from "bun";
const db = new SQL(process.env.KVITBIT_DB_MIGRATION_OWNER_URL);
const [target] = await db`SELECT current_setting('neon.branch_id') AS branch,
  current_setting('neon.project_id') AS project`;
await db.close();
console.log(JSON.stringify(target));
JS
)
jq -e '.branch == env.TEMPLATE_BRANCH and .project == env.TEMPLATE_PROJECT' <<<"$identity" >/dev/null || {
  echo "Template database does not match the E2E project and branch" >&2
  exit 1
}

# Reject unknown hashes before applying anything. An edited migration could otherwise
# run a second time under its new hash. Drizzle hashes the complete migration.sql file.
expected=$(sha256sum packages/db/drizzle/*/migration.sql | cut -d' ' -f1 | jq -Rsc 'split("\n") | map(select(length > 0)) | unique')
check_pending() {
  local report
  report=$(bun apps/server/src/migrate.ts --check-pending) || return 1
  jq -er --argjson expected "$expected" '
    if (.appliedDrizzleHashes | type) != "array" or (.appliedDrizzleHashes - $expected) != [] then
      error("Template contains migrations absent from main")
    elif (.clusterPending | type) != "boolean" or
      .drizzlePendingCount != (($expected - .appliedDrizzleHashes) | length) then
      error("Invalid template migration report")
    else .clusterPending or .drizzlePendingCount > 0 | tostring end
  ' <<<"$report"
}

pending=$(check_pending)
if [[ "$pending" == true ]]; then
  echo "Applying pending main migrations to the E2E template"
  bun apps/server/src/migrate.ts
  pending=$(check_pending)
fi
if [[ "$pending" != false ]]; then
  echo "E2E template still has pending migrations" >&2
  exit 1
fi
echo "E2E template matches main at $(git rev-parse HEAD)"
