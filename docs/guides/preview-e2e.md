# Disposable Preview E2E Guide

Kvitbit runs full-stack Playwright E2E tests against **dedicated disposable prod-mirror preview deployments** in the isolated `kvitbit-preview` GCP project, paired with disposable Neon forks of the migrated E2E template and an in-preview Mailpit SMTP sink.

The workflow builds the candidate image in a separate job. The deploy job installs dependencies and runs provisioning, migrations, cleanup, and status publication from main as checked out when the job leaves the queue. It runs candidate Playwright in a container with the disposable database and mailbox connection settings.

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

For database changes, the required flows are added to the author's selection. `none` cannot waive them. The [flow rules](../../.github/actions/kvitbit-e2e-flows/mandatory-flows.mjs) select `public-auth` for authentication, `workspace-team` for memberships and invitations, `invoicing` for invoices and lines, and `payments-reminders` for payments. Changes to the fixture definitions and database changes that cannot be classified safely require all flows. PRs sharing a head commit also require all flows because GitHub shares the commit status across PRs. Look for `Mandatory E2E flows` in the PR sync log to see why a flow ran.

Editing a PR description to add flow tags on the same head SHA dispatches **only the missing flows** (`Kvitbit E2E` commit status tracks passed flow short-codes).

## Changing the schema and fixtures

Run `bun run db:generate` after changing the Drizzle schema. Commit the generated migration and snapshot together. CI generates again in an isolated copy and fails on drift. The snapshot check cannot tell whether handwritten SQL implements the intended change. Keep the compatibility tests and relevant preview flows green.

Every preview creates a separate synthetic workspace through the candidate API after migrations. Playwright reads back invoices, payments and reports before flow tests start. When a change needs a new business scenario, add the inputs and independently calculated expected results to [the fixture definitions](../../e2e/fixtures/synthetic-business.ts), bump the fixture version and extend validation as needed. Keep data out of the template. CI checks the scenarios recorded here. Choosing new scenarios remains a review decision.

## Neon template

The GitHub environment `preview-e2e` selects the dedicated KvitBit E2E project with `E2E_NEON_PROJECT_ID` and its `e2e-template` branch with `E2E_NEON_TEMPLATE_BRANCH_ID`. Keep `E2E_TEMPLATE_DATABASE_URL` pointed at that branch’s direct owner endpoint. The preview API key must have access to the E2E project. Never use a production branch as the template.

A fork inherits the template owner password. The preview helper rotates it on the verified child and checks both connection URLs before passing them to the candidate image. If rotation fails, discard the child. Never pass the template URL to a candidate.

Only trusted main migrations run on the template. The template retains Drizzle and Effect Cluster journals. Playwright creates synthetic users and workspaces inside each fork. The candidate runs migrations again on its fork, skipping applied hashes. Before forking, the trusted job checks the template identity and journals against main. It applies missing main migrations once and checks again. Unknown SQL hashes or a failed repair stop the preview. Investigate edited migration history or an incorrect target before retrying. The Neon E2E template workflow can also run manually on main. A PR that predates a migration already on the template may need to update its branch.

## One preview at a time

The preview jobs and template migrations share a queue so a fork cannot capture a partially migrated template. PR, nightly and manual runs build their images in parallel. Their `preview-e2e` jobs then wait in one queue (`concurrency` with `queue: max`). GitHub holds up to 100 waiting jobs in a queue and cancels any beyond that. A waiting job does not use a runner or its 45-minute timeout.

When its turn comes, a job first checks its PR. If the PR has a newer head SHA or is no longer open, the job fails before it creates a preview. A replaced SHA gets a "superseded" status. If you reopen a closed PR, rerun the failed job.

## Nightly & Cleanup

- `.github/workflows/nightly.yml` dispatches `e2e-preview.yml` against `main` with `flows: all`.
- Every `e2e-preview.yml` run destroys its Alchemy preview stack (`infra/alchemy/preview.run.ts`), deletes its Neon preview branch, and deletes its preview image tag in `if: always()`.
- `.github/workflows/e2e-preview-reaper.yml` runs every 2 hours to reap any orphaned `kvitbit-p-*` GCP resources or `preview-*` Neon branches older than 2 hours.
