# Disposable Preview E2E Guide

Kvitbit runs full-stack Playwright E2E tests against **dedicated disposable prod-mirror preview deployments** in the isolated `kvitbit-preview` GCP project, paired with ephemeral schema-only Neon branches and an in-preview Mailpit SMTP sink.

The workflow builds the candidate image in a separate job. The deploy job installs dependencies and runs provisioning, migrations, cleanup, and status publication from the workflow revision. It runs candidate Playwright in a container with the disposable database and mailbox connection settings.

Mailpit serves SMTP on the preview VPC and binds its HTTP API to the VM's loopback interface. The workflow opens an IAP SSH tunnel to reach the authenticated API at `http://127.0.0.1:8025`. It checks that unauthenticated requests receive HTTP 401 and that the cluster worker is running without restarts before launching Playwright. The preview runner firewall allows SSH from IAP's `35.235.240.0/20` range, and the deployer uses its IAP tunnel access and Compute Admin permissions to connect.

## PR `## E2E flows` Contract

Every pull request must include a `## E2E flows` section listing one of:

- `all` — run all 14 E2E flow lanes
- `none` — skip preview E2E (valid for docs/comment/refactor-only PRs)
- A bullet or comma-separated subset of the 14 flow tags:
  - `public-auth` — Landing, legal, `/android`, Sign Up (ALTCHA + Mailpit E01), password/magic-link/reset login, account management
  - `workspace-team` — Onboarding wizard, workspace switcher, invitations (Mailpit E04), roles, leave, ownership transfer, close
  - `invoicing` — Drafts, issue, email delivery (Mailpit E05 + PDF attachment), edit issued, history, lock/unlock, PDF download, EUR CNB FX
  - `proforma-credit` — Proforma → Payment → auto Payment Tax Document → Final Invoice → Credit Note
  - `templates-recurring` — Invoice Templates, create from template, Recurring Schedule + real Cluster runner issuance & email
  - `expenses` — Record expense, GCS attachment upload/download/detach, partial/full payment, expenses list
  - `contacts-pricelist` — Live ARES lookup, manual foreign contact, archive, Price List CRUD & search
  - `payments-reminders` — Record/remove payments, reminder settings, automatic overdue reminder sweep (Mailpit E06)
  - `share-links` — Public Share Link creation, anonymous recipient view & PDF download, view tracking, revoke
  - `reports-exports` — Dashboard, Revenue/Expenses/Cashflow/Receivables/VAT reports, CSV/PDF export, async GCS ZIP export
  - `settings-api-mcp` — Issuing entity, bank accounts, branding, numbering series, API keys, `/mcp` discovery, WebMCP
  - `pwa-ui` — `/app/` Expo PWA mount & manifest, mobile responsive bottom-nav, appearance persistence
  - `roles-rbac` — Role-based access control — anonymous and non-member callers are rejected on workspace writes
  - `locale-cs` — Czech locale — signed-out landing page renders in Czech

Editing a PR description to add flow tags on the same head SHA dispatches **only the missing flows** (`Kvitbit E2E` commit status tracks passed flow short-codes).

## Nightly & Cleanup

- `.github/workflows/nightly.yml` dispatches `e2e-preview.yml` against `main` with `flows: all`.
- Every `e2e-preview.yml` run destroys its Alchemy preview stack (`infra/alchemy/preview.run.ts`), deletes its Neon preview branch, and deletes its preview image tag in `if: always()`.
- `.github/workflows/e2e-preview-reaper.yml` runs every 2 hours to reap any orphaned `kvitbit-p-*` GCP resources or `preview-*` Neon branches older than 2 hours.
