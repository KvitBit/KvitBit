# AGENTS.md

Router for formal verification (docs/adr/0005-formal-verification.md). Skills live in `.agents/skills/` (`.claude/skills` links there).

## Verify skills by path

Before you change a file below, read the skill it maps to; after the change, run that skill's checks.

| Paths | Skill |
|---|---|
| `packages/core/src/policy/**`, `packages/core/src/internal/system.ts`, `packages/domain/src/{action,caller,scope,vocabulary}.ts`, `docs/design/{core-ports,http-mcp-contracts}.md` | `verify-auth-policy` |
| `packages/domain/src/{money,scope,vocabulary}.ts`, `packages/api-contract/src/access.ts` | `verify-money-access` |
| `packages/domain/src/engines/{vat,numbering,decimal,fx,calendar}.ts`, `packages/core/src/engines/{vat,numbering,decimal,fx,calendar}.ts`, `packages/core/src/modules/documents/{final,credit,corrections,payments,compose,reports}.ts`, `packages/core/src/modules/reports/compute.ts`, `packages/domain/src/vocabulary.ts` | `verify-vat-numbering-math` |
| `packages/core/src/store/{CoreStore,memory}.ts`, `packages/core/src/modules/numbering/**`, `packages/core/src/modules/documents/{lifecycle,service,record}.ts`, `packages/db/drizzle/20261123175822_init/migration.sql`, `formal/numbering/**` | `verify-numbering` |
| `packages/core/src/shared/{idempotency,revision,requestOutcome}.ts`, `packages/core/src/store/{CoreStore,memory,tables}.ts`, `packages/core/src/modules/contacts/live.ts`, `formal/idempotency/**` | `verify-idempotency-cas` |
| `packages/domain/src/engines/transitions.ts`, `packages/core/src/modules/documents/{lifecycle,transitions,final,credit,corrections,payments,compose,service}.ts`, `packages/core/src/modules/payments/**`, `packages/core/src/store/memory.ts`, `formal/lifecycle/**` | `verify-document-lifecycle` |
| `packages/core/src/modules/recurring/**`, `packages/core/src/modules/documents/deliveries/**`, `packages/core/src/modules/documents/record.ts`, `packages/core/src/store/{CoreStore,memory}.ts`, `packages/core/src/modules/notifications/{emit,steps,jobs,repo,topics}.ts`, `formal/outbox/**` | `verify-outbox-recurring` |
| `packages/config-contract/src/**`, `apps/server/src/{app,config-contract,config,main,worker}.ts`, `apps/server/src/wiring/{config,email,blob,push,webhook}.ts`, `apps/server/src/http/{config,mobile/config}.ts`, `apps/server/src/runtime/workflows.ts`, `infra/alchemy/src/{deploy-preflight,preflight-cli,config,env,bootstrap}.ts`, `infra/alchemy/{alchemy,foundation}.run.ts`, `infra/alchemy/src/resources/foundation.ts`, `.github/workflows/deploy.yml` | `verify-deploy-config` |
| `infra/alchemy/src/release/{ledger,orchestrator}.ts`, `scripts/release/{backend-relevant-diff,mobile-production-source}.sh`, `formal/release/**` | `verify-release-rollback` |
| `packages/ui-port/src/local/{outbox,cache,memory}.ts`, `packages/ui-port/src/local/engine/{drain,writes,intents,context,sync,backfill,revoke,session,layer,reads,lookups}.ts`, `packages/ui-port/test/local/support.ts`, `formal/local-outbox/**` | `verify-local-outbox` |
| `apps/server/src/auth/cliAuthService.ts`, `apps/server/src/http/groups/cliAuth.ts`, `packages/adapters/src/sql/transaction.ts`, `packages/api-contract/src/cliAuth.ts`, `packages/api-contract/src/groups/cliAuth.ts`, `apps/server/test/http/harness.ts`, `packages/cli/src/{keyring,settings}.ts`, `packages/cli/src/commands/{login,config}.ts`, `formal/cli-auth/**` | `verify-cli-auth` |
| `apps/server/src/mcp/{routes,transport,resources,sessions,sse}.ts`, `apps/server/src/persistence/repos/mcpSessions.ts`, `packages/db/drizzle/20261218011532_mcp_subscriptions_and_webhooks/migration.sql`, `packages/core/src/modules/notifications/{webhooks,webhooks-live,webhook-steps,personal-webhooks,personal-webhooks-live}.ts`, `packages/adapters/src/webhook/**`, `formal/mcp-webhooks/**` | `verify-mcp-webhooks` |
| `packages/core/src/modules/bankMovements/{feeds,ingest,service,seams}.ts`, `packages/core/src/modules/payments/service.ts`, `formal/bank-movements/**` | `verify-bank-movements` |

A path in several rows needs every listed skill. `formal/manifest.json` is the exact coverage (covered files with sha256, guarded symbols); when it and this table disagree, the manifest wins.

## Checks

- Route check scripts through `bun scripts/turbo-run.ts <tasks>` or register them as Turbo leaves. Use `:uncached` for direct opt-outs and `cache: false` for mutating tasks. The cache guard checks root and workspace scripts.
- Local runs share Turbo artifacts under the user cache directory. On hosts with Bash and flock, matching task hashes also share concurrent runs. Set `KVITBIT_TURBO_SINGLEFLIGHT=0` to disable locking. CI keeps its configured Turbo cache.
- `bun run verify:formal` dispatches through Turbo. Use `--wide`, repeated `--only <id>`, or `--check-digests` to select tasks. Digest updates always run directly. Use `bun run verify:formal:uncached` for raw execution.
- `bun run verify:formal` runs TLC models with their mutants, replay harnesses and the digest check. Property and exhaustive checks run under `bun run test`.
- When `bun run verify:formal --check-digests` reports drift, run `/maintain-formal-verification-skill` on the named skills and classify each check (in sync, updated, bug, blocked). Put verification and digest updates (`bun run verify:formal --update-digests`) in a commit separate from product fixes.
- A check that finds a bug in product code stays strict: report the counterexample and leave the property as written.
- Call a sampled property test a property test. Only exhaustive enumeration, bounded TLC runs (stated with their bounds) and prover results count as verification.

## Taste

- Keep business rules in the pure Effect core. Put protocol, storage, and framework complexity in adapters. UI renders state and sends intents.
- For web UI, CSS layout/animation, or client-side JS changes, follow `.agents/skills/modern-web-guidance/SKILL.md` first before writing ad-hoc patterns or adding dependencies.
- Use Effect services and operators for asynchronous work, typed failures, recovery, and concurrency. Read environment variables through `Config` and wrap foreign calls with `Effect.try` or `Effect.tryPromise`.
- `tsconfig.effect.json` and `lint/*.grit` enforce the production rules for native async functions, bare Promises, `throw`, and `try/catch`. Run Effects at the entry points listed in `biome.jsonc` or in tests. The list includes the ALTCHA web worker and the synchronous or Promise callbacks required by Better Auth and Drizzle. Expo substitutes direct environment reads in its build-time adapter. The plugin scopes preserve the synchronous SVG error contract and cover DB source relative to its nested Biome config.
- Define service operations with `Effect.fn`. Transport handlers decode input, provide request context, call the core, and encode the result.
- Prefer inferred types. Replace `any` and unsafe assertions with precise types, Schema decoding at boundaries, or domain brand constructors.
- Biome's `nursery.noUnsafeTypeAssertion` rejects ordinary `as` and angle-bracket type assertions and permits const assertions.
- Use comments for constraints, invariants, and external quirks. Keep them to one to four lines.

## Verifying

- When changing the schema or business rules, check whether the [E2E fixtures](docs/guides/preview-e2e.md#changing-the-schema-and-fixtures) cover the new behavior. CI validates existing scenarios but cannot detect missing ones. If a scenario is missing, add synthetic inputs and independently calculated expected results, bump the fixture version, and verify the saved data in the disposable preview.
- Keep each scored TypeScript unit at or below 15 static complexity. CI checks the full tree, and local checks score changed files. Use the Bun version pinned in `package.json` for `bun run coverage && bun run crapload:crap`. The coverage baseline uses that version’s line instrumentation. Each new unit must score at or below 30, and existing scores above 30 must stay within their recorded limits. Reduce complexity or add coverage to fix failures. Do not add production exclusions or raise baseline limits to pass a check.

- Before pushing, run `bun run check:changed`. Use repo-wide checks when requested or required by the formal router. CI runs the full suite.
- During iteration, run `bun test <path>` and `bun run --filter @kvitbit/<package> typecheck`. For root scripts, run `bun run typecheck:scripts`.
- For a guarded change, follow its verification skill and run `bun run verify:formal` as directed above.
- Biome enables the full preset and the domains used by this repo. Its exclusions cover style preferences and size metrics, extensionless Expo imports, Effect namespace imports, public re-exports, and Node and Bun adapter paths.

## Secrets

- Back up every secret a session generates or rotates (keys, tokens, app credentials, private keys) to the system secrets keychain. Never store a secret only in write-only stores such as GitHub or Vercel Actions/environment secrets where it cannot be read back; access must never be lost to a write-only store.
- On Linux, store backups in the GNOME Login keyring via Secret Service / `secret-tool` with `service=<reverse-DNS id>` (e.g. `com.kvitbit.<thing>`) and `account=<secret name>`, then run a readback check to verify retrieval.
- Existing example in the Login keyring: `service=com.kvitbit.dependency-bot` with `account=RENOVATE_APP_ID` and `account=RENOVATE_APP_PRIVATE_KEY`.

## Docs discipline

Document what a maintainer could get wrong from reading the code. Keep policy and design reasoning close to their source of truth. Leave inventories of exports and files to the source tree.

## Where code lives

| Area | Source | Read when changing it |
|---|---|---|
| Terms and business concepts | `packages/domain` | [CONTEXT.md](CONTEXT.md) |
| Product behavior and flows | `apps/`, `packages/core` | [PRODUCT.md](PRODUCT.md), [user flows](docs/design/user-flows.md) |
| Core operations and adapters | `packages/core`, `packages/adapters`, `packages/db` | [Core ports](docs/design/core-ports.md) |
| HTTP and MCP | `packages/api-contract`, `apps/server` | [HTTP and MCP contracts](docs/design/http-mcp-contracts.md) |
| UI and presentation contracts | `packages/brand`, `packages/ui-port`, `apps/web`, `apps/mobile` | [DESIGN.md](DESIGN.md), [UI port contracts](docs/design/ui-port-contracts.md) |
| Architecture and verification | `infra/`, `formal/` | [ADRs](docs/adr/), [verification skills](.agents/skills/) |
