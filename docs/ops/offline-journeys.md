# Running offline journeys

Use synthetic workspaces on a disposable preview. A browser going offline must leave the independent API client connected so it can check which effects reached the server. Keep Playwright traces private because they contain session state.

## CI and local reproduction

Select `contacts-pricelist`, `invoicing`, `templates-recurring`, `expenses` and `pwa-ui` under the PR's `## E2E flows` heading. The nightly preview runs all flows. For local reproduction, point `KVITBIT_E2E_BASE_URL` at a built server with the exported PWA, Postgres and ALTCHA enabled, and `KVITBIT_E2E_MAILPIT_URL` at its Mailpit sink. Use HTTPS or loopback for service workers and Web Locks.

```sh
KVITBIT_E2E_FLOWS=contacts-pricelist,invoicing,templates-recurring,expenses,pwa-ui bun run e2e:preview -g 'offline journey'
bun scripts/turbo-run.ts @kvitbit/web#test:local @kvitbit/ui-port#test:local
bun scripts/turbo-run.ts @kvitbit/mobile#test:core @kvitbit/mobile#test:features --concurrency=2
```

The workspace tests run on PRs. Nightly runs the mobile tasks independently of the wide model checks. The native runtime test recreates the session runner over the native persistence adapter with Bun's in-memory AsyncStorage substitute. It starts with an identified principal. It cannot establish that the OS retains files, restores credentials or schedules a background task.

## What to expect

- On the web, a pending contact survives loss of a successful POST response. Reload reuses its key and the server has one matching contact. A competing edit opens inline review. Deferring it keeps the reminder after navigation. Reopening shows both edits, and discarding leaves the confirmed version intact. The follower's periodic sync recovers a missed change even while the stream leader retains its lock.
- Editing a warmed draft uses the cached contact. Issuing waits for confirmation. Reconnect saves the edit to the original draft without issuing it. Payments, numbering and lifecycle changes still require the server.
- The PWA can open a warmed contact while showing an offline error for unavailable data. The service worker can restart the shell. Restoring a signed-in session needs connectivity. Desktop web needs the server for a full page load.
- Mobile receipt capture has its own queue. The PWA test compares the downloaded attachment with the picked file after reconnect. Web uploads require a connection. Price and expense edits show pending state offline and replay automatically on reconnect.

Review [ADR 0014](../adr/0014-local-first-indexeddb-state.md) and [the operation policy](../../packages/ui-port/src/local/policy.ts) when extending coverage. Change these expectations alongside each migration.

| Coverage to extend | Current boundary and next assertion |
| --- | --- |
| #710 | Older details explicitly visited online survive restart. Test unvisited pages after backfill completes and distinguish partial results until then. |
| Saved views | The local view tests exercise roster and payment history across restart and require an exact report period. The dashboard rendering test checks the timestamp. Add browser journeys for those screens and recurring run history, including a miss for an unwarmed period. |
| Queued changes | Template renames replay in Playwright. Schedule removal and individual notification reads have adapter tests. Add browser journeys for pending, discarded and confirmed changes. |
| Session restoration | PWA restart currently returns to sign-in. If offline session restoration becomes supported, test authenticated cold launches, expiration and account changes on both web clients before changing this expectation. |
| #715 | Check retained inputs and explicit confirmation for additional server actions as those screens adopt the flow. |

## Physical device checks

1. On Android and iOS, sign in with a test account, visit Contacts and a draft, and open an older detail. Enable airplane mode, revisit the records, edit the draft and capture a receipt with the camera. Check the pending indicators and the unavailable state for an uncached record.
2. Background and terminate the app. Reopen offline and check that session restoration cannot disclose records to another principal. Reconnect and restore the same account. Verify a single draft update and a single readable attachment from another device. Repeat with background refresh disabled and check foreground recovery.
3. Queue a change again. Cancel sign-out once and verify it remains pending. Confirm discard and sign out, then switch accounts. Check that the previous records and uploads are absent. Repeat in shared-device mode and check that offline edits leave no stored work.
