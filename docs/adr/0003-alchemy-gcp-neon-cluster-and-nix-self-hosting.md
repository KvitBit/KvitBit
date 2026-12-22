# Deploy hosted GCP with Alchemy + Neon + Effect Cluster and self-host with Nix flake + Docker SingleRunner

We deploy the hosted SaaS on **GCP via Alchemy** (`infra/alchemy`, Effect 4.1) using **Cloud Run** for the HTTP API, Foldkit web adapter, `/mcp`, and `/app/` PWA, **`@alchemy.run/effect-cluster/GCP` Compute Engine runner pool** for Effect v4.1 Cluster and Workflow execution, **Neon Postgres** for both application data and Cluster/Workflow SQL storage (via `Database.fromUrl`), **GCS** for `BlobStorage`, **Secret Manager** for runtime secrets, and **GCS Alchemy state with GitHub Actions OIDC**. Self-hosted installations ship a **`flake.nix`** (`packages.<system>.server` via `bun2nix`, `nixosModules.default` with systemd and optional nginx reverse proxy, `packages.<system>.ociImage` via `nix2container`) plus a **Bun multi-stage `Dockerfile` and `docker-compose.yml`** running Effect Cluster in `SingleRunner.layer({ runnerStorage: "sql" })` mode against Postgres.

## Considered Options

- **Cloud Run for Effect Cluster runners**: Rejected because Effect routes to explicit `host:port` `RunnerAddress` entries and Cloud Run service URLs only provide best-effort affinity across ephemeral instances.
- **Cloud SQL Postgres 17**: Rejected in favor of Neon Postgres to simplify VPC networking across Cloud Run and Compute Engine runners and enable branch-based dev/preview workflows.

## Consequences

- Domain workflows (`effect/cluster/*`, `effect/workflow/*`) are identical across GCP multi-node runners and self-hosted single-node Postgres; only the top-level runtime layer swaps (`NodeClusterHttp` vs `SingleRunner`).
- `BlobStorage` uses a GCS/S3 adapter on GCP and a local-filesystem or S3 adapter when self-hosted.

## Provisioned bootstrap

Re-bootstrapped on 2026-11-24 and transferred on 2026-11-27 to GitHub org repo `KvitBit/KvitBit` (repository ID `1467990305`, owner ID `362044117`; previously `totalolage/invoicarr` → `totalolage/kvitbit`, owner ID `41711263`), with no static GCP service account keys. The earlier empty `invoicarr-prod` project was deleted and replaced with `kvitbit-prod`:

- **GCP**: project `kvitbit-prod` (`449188423567`, display name `Kvitbit Prod`), region `europe-west3`, zone `europe-west3-a`, Alchemy state bucket `alchemy-state-kvitbit-prod` (uniform access, public access prevention, versioning), WIF provider `projects/449188423567/locations/global/workloadIdentityPools/github/providers/github` (bound to immutable `repository_id == '1467990305'` and `repository_owner_id == '362044117'`), deployer `kvitbit-deployer@kvitbit-prod.iam.gserviceaccount.com`.
- **Release ledger reader** (added 2026-12-21, outside Alchemy): `kvitbit-release-ledger-reader@kvitbit-prod.iam.gserviceaccount.com`, impersonable through the WIF provider by any workflow in the repository. Its grants are strictly read-only `roles/storage.objectViewer` on `alchemy-state-kvitbit-prod` conditioned on `release/prod.json` and `release/mobile/*`. The contraction soak workflow uses it through `GCP_RELEASE_LEDGER_READER_SERVICE_ACCOUNT` with a `devstorage.read_only` token (its `ledger-probe` job reads `release/prod.json` on every scheduled or dispatched run, so a broken grant fails that run), and `mobile-release.yml`'s `select-source` job uses it on `refs/heads/main` automatic runs to read `release/prod.json` and `release/mobile/*` without binding a release environment. If either ledger path moves, update the IAM condition's object path; do not remove the condition.
- **Mobile release ledger access** (added 2026-12-22, outside Alchemy): `kvitbit-mobile-release@kvitbit-prod.iam.gserviceaccount.com` (used through `GCP_RELEASE_SERVICE_ACCOUNT` in `mobile-ota` and `mobile-release` environments) holds `roles/storage.objectViewer` on `alchemy-state-kvitbit-prod` conditioned on `release/prod.json` and `roles/storage.objectUser` conditioned on `resource.name.startsWith("projects/_/buckets/alchemy-state-kvitbit-prod/objects/release/mobile/") || api.getAttribute("storage.googleapis.com/objectListPrefix", "").startsWith("release/mobile/")` so `scripts/release/mobile-production-source.sh` can verify the production ledger and create or CAS-update mobile channel reservation markers (including the prefix-scoped bucket `storage.objects.list` lookup `gcloud storage cp` issues before creating a new marker) without access to Alchemy state objects.
- **Release drift checker** (added 2026-12-21, outside Alchemy): `kvitbit-release-drift@kvitbit-prod.iam.gserviceaccount.com`, used by the nightly `release-drift` job through `GCP_DRIFT_SERVICE_ACCOUNT`. Unlike the accounts above, only workflows running on `refs/heads/main` can impersonate it: `roles/iam.workloadIdentityUser` is granted to the single WIF subject `repo:KvitBit@362044117/KvitBit@1467990305:ref:refs/heads/main`. All its grants are read-only:
  - `roles/storage.objectViewer` on the state bucket, with an IAM condition limiting it to `release/prod.json`.
  - `roles/secretmanager.secretAccessor` on `kvitbit-prod-neon-api-key`, `kvitbit-prod-resend-api-key` and `kvitbit-prod-github-access-token`. These are the deploy credentials. Neon and Resend offer no read-only key that covers these checks, and the deployer already holds all three.
  - `roles/secretmanager.viewer` (metadata only) on the Google, GitHub and GitLab OAuth client ID and secret.
  - `roles/run.viewer` on the `kvitbit-prod-server` service.
  - Project `roles/dns.reader`.

  When the drift check starts reading another resource or enabling another OAuth provider, grant it here first.
- **Neon**: project `hidden-hall-00717862` (display name `invoicarr`; bootstrapped infra ID, kept) in `aws-eu-central-1`, PostgreSQL 17, default branch `main`.
- **GitHub Actions variables set**: `GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`, `GCP_REGION`, `GCP_ZONE`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOYER_SERVICE_ACCOUNT`, `ALCHEMY_STATE_BUCKET`.
- **GitHub Actions secrets set**: `DATABASE_URL` (pooled), `DATABASE_DIRECT_URL` (direct).
- **Deferred until domain choice**: `APP_ORIGIN` (start on Cloud Run URL), `EMAIL_FROM`, and `RESEND_API_KEY`.

## Amendment (2026-12, WS-03B1 / Wayfinder #835 & #838)

To eliminate configuration drift, custom IaC workarounds, and operational scraping across deployment layers, the following architectural decisions are locked:

1. **Single Shared `@kvitbit/config-contract` (`packages/config-contract`)**:
   - Canonical typed mode literals (`KVITBIT_ENV`, `KVITBIT_EMAIL_MODE`, `KVITBIT_BLOB_DRIVER`, `KVITBIT_BOT_PROTECTION_MODE`, `KVITBIT_PUSH_MODE`, `KVITBIT_WEBHOOK_MODE`, `KVITBIT_EDGE_PROVIDER`), discriminated driver configs (eliminating flat optional-field structs and `"unconfigured.invalid"`/`Effect.die` fallbacks), and `BankMailWebhookEnvelope` + HMAC `v1=` signing/verification live in `@kvitbit/config-contract`.
   - `apps/server`, `infra/alchemy`, `apps/mail-forwarder`, and `flake.nix` consume this single contract instead of duplicating validators or crawling Effect `ConfigProvider` internals.
   - Database connections are split into four explicit roles: `APP_POOL` (`KVITBIT_DB_APP_POOL_URL`), `APP_DIRECT_LISTEN` (`KVITBIT_DB_APP_DIRECT_LISTEN_URL`), `RUNNER_DIRECT` (`KVITBIT_DB_RUNNER_DIRECT_URL`), and `MIGRATION_OWNER` (`KVITBIT_DB_MIGRATION_OWNER_URL`), while retaining legacy fallback reads (`DATABASE_URL`, `SERVER_DATABASE_URL_DIRECT`, `DATABASE_URL_UNPOOLED`) during rollout.
2. **Runtime Services Extracted from `infra/alchemy`**:
   - Inbound SMTP forwarding (`apps/mail-forwarder`, `@kvitbit/mail-forwarder`) and the Cloudflare edge proxy (`apps/edge-worker`, `@kvitbit/edge-worker`) are standalone workspace applications; `infra/alchemy` bundles/deploys them via package resolution rather than owning application runtime code.
3. **Native Alchemy 2.0 Stack Split, Native `StateEncryption`, Discriminated `LedgerState`, & GCS Ledgers**:
   - Foundation primitives (`KvitbitFoundation`, `infra/alchemy/foundation.run.ts`) and Workload resources (`Kvitbit`, `infra/alchemy/alchemy.run.ts`) are split into two native Alchemy stacks linked via `Output.stackRef`, retiring the 6 mutually exclusive bootstrap boolean flags, CLI `--include` argv policing, and populated-state guard workarounds.
   - Edge-provider resources belong to the workload: the Cloud DNS API and the server's grant on the Cloudflare origin secret. An edge cutover creates or retires them under the workload's edge-activation plan gate. The foundation is the same for every edge provider, and its plan gate refuses every replacement or removal.
   - State encryption uses Alchemy 2.0's native `StateEncryption` / `passphraseEncryption` (`alchemy/State/PassphraseEncryption`) with a transitional `StateCodec` that opens legacy `kvitbit:sealed:1:` objects and marks them `stale() = true` so unpatched `makeBucketState` rewrites them in-place — retiring the fake `"running"` `Kvitbit.EncryptedState` action envelope and `patches/alchemy@2.0.0-beta.88.patch`.
   - `LedgerState` is a 5-variant discriminated union (`idle`, `rolling_out`, `promoted`, `rolling_back`, `adopting`) with explicit `ReleaseOrchestrator.adopt()`, retiring `{ phase: "rolling_back", adopting: true }` and `isAdoptionRecovery`.
   - Contraction soak (`scripts/check-contraction-soak.ts`) and mobile production source/reservations (`scripts/release/mobile-production-source.sh`) read and write authoritative GCS ledgers with `--if-generation-match` CAS rather than scraping GitHub Deployments.
   - Release plan gating (`plan-gate.ts`) is derived from declarative `RESOURCE_GROUP_METADATA`, migration detection delegates to `apps/server/src/migrate.ts --check-pending`, and VM remediation (`remediateRunnerInstance`) is separated from read-only `ConvergencePort.verify`.
4. **Effect Cluster `NeonClusterStorage` Boundary (`apps/server/src/runtime/neonClusterStorage.ts`)**:
   - The three Neon scale-to-zero SQL queries against Effect Cluster's internal `cluster_messages`, `cluster_replies`, and `cluster_runners` tables (`deliverAtWakeup.ts`, `wakeRetention.ts`, `runner.ts`) are isolated behind one `NeonClusterStorage` Effect service pinned to `EFFECT_CLUSTER_SCHEMA_BOUNDARY = "effect@4.2.1"`.

