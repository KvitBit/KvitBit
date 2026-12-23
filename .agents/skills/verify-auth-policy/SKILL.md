---
name: verify-auth-policy
description: Exhaustively check the core permission policy (`can`, `authorizeInWorkspace`, `checkMembershipChange`) against the role × action table of core-ports 2.3. Use before merging any change to packages/core/src/policy/**, the `Action`, `Role`, `Caller` or scope definitions in packages/domain/src, the System caller seal in packages/core/src/internal/system.ts, or the policy table in docs/design/core-ports.md.
---

# Verify the auth policy

**Property.** For every caller kind, role, Action and credential scope set in the bounds below, `can` grants exactly what the core-ports 2.3 table grants that role, narrowed by the scopes (rule R1), Workspace-scoped methods only ever run in the caller's own Workspace and a record of another Workspace is `NotFound` (R2), and membership changes obey R1c and R3.

**Harm.** A wrong cell lets a token, a role, a workflow or an anonymous visitor read or change another person's invoices, credentials or membership, or locks a legitimate user out.

This is exhaustive finite enumeration of the real code, not sampling: every element of each domain below is checked, and each domain's size is asserted so a shrinking domain fails the run.

## Does my change touch it?

Covered files and guarded symbols:

- `packages/core/src/policy/can.ts`: `can`, `scopesAllow`, `actionScope`
- `packages/core/src/policy/table.ts`: `POLICY`
- `packages/core/src/policy/Policy.ts`: `authorize`, `authorizeInWorkspace`
- `packages/core/src/policy/membership.ts`: `checkMembershipChange`
- `packages/core/src/internal/system.ts`: `systemCaller`, `isSealedSystem`
- `packages/domain/src/action.ts` (`Action`), `packages/domain/src/scope.ts` (`SCOPE_AREAS`, `Scope`), `packages/domain/src/caller.ts` (`Caller`, `SystemJob`), `packages/domain/src/vocabulary.ts` (`Role`)
- Through the existing example tests in the same command: `packages/core/src/store/**` Workspace-scoped repository reads and writes (`test/store.test.ts`, "another Workspace's row is NotFound for every operation") and `packages/core/src/modules/contacts/live.ts` (`test/modules/contacts/contacts.test.ts`, "another Workspace's Contact is NotFound for get, save and archive", next to the own-Workspace cases). These are example tests, not enumeration.
- Oracle source: `docs/design/core-ports.md` lines 157-301 (2.1 Caller, 2.3 table rows 272-286, rules R1-R5) and the MCP tool scope column in `docs/design/http-mcp-contracts.md` section 6.5 (the tool catalog table).

If `git diff 31215281c -- <those paths>` is non-empty, run the check.

## Run

```sh
bun test --cwd packages/core ./test/policy/can.property.test.ts ./test/store.test.ts ./test/modules/contacts/contacts.test.ts
```

Passes in about 5 seconds (74 passing tests, 1 skipped: the wide bound). A `CoreStore.afterCommit failed` log line is an expected store test, not a failure.

### PR-time bound and nightly wide bound

- PR time (the command above, and `bun run test`): the session (`"all"`), factored 6+6 area half-lattices (`4 × 3^6 = 2,916` grants with empty/full other-half + monotonicity checks), 324 cross-half area pairs, 36 single-area perturbations of `ALL_SCOPES`, every raw list over at most two areas (`2 × 1,056` in both orders), and the all-12-areas write-only list in both orders.
- Nightly and at every sync-commit move: the wide run below checks `can()` on every normalized grant across all 12 areas (`3^12 = 531,441` grants × 4 roles × 61 Actions = 129,671,604 `can` calls). It is skipped unless `KVITBIT_FORMAL_WIDE=1` is set. Run the command below at each sync-commit move. `.github/workflows/nightly.yml` runs `bun run test` with `KVITBIT_FORMAL_WIDE=1`, and `turbo.json` lists the variable in the test task's `env` so turbo passes it through and keys its cache on it; `bun run verify:formal --wide` alone does not set it.
- Residual risk: `Workspaces.enter` (`packages/core/src/modules/workspaces/live.ts:745`) passes `opts.scopes` through unchanged, which is why unnormalized lists can reach the policy at all. A `can()` regression that shows only on a raw list over three or more areas is caught on the PR only if that list is the all-areas write-only list, forward or reversed. Any other such list in canonical order is caught by the wide run, not on the PR. One in another order (for example `[payments:write, documents:read, contacts:write]`, which `enter` passes on as given) is caught by no check. The wide run builds its own Member callers and calls `can()` directly, so it does not check `Workspaces.enter` itself: if `enter` dropped or changed scopes while building the caller, no check in this skill would notice.

Wide bound (accepted by the ADR-0005 orchestration as nightly/sync-time per its CI split), about 50 seconds:

```sh
KVITBIT_FORMAL_WIDE=1 bun test --cwd packages/core ./test/policy/can.property.test.ts -t wide
```

Tool: bun 1.4.2 (root `packageManager`; also confirmed on bun 1.4.4), effect 4.2.0. `bun run test` runs it with the rest of `@kvitbit/core`.

The repo-wide coverage record is `formal/manifest.json`; this skill's entry is `auth-policy.can`. `bun run verify:formal --check-digests` reports checks whose covered files changed since they were last confirmed. Update the entry there when you move the sync commit (`bun run verify:formal --update-digests --only auth-policy.can`).

## Bounds (exact counts, asserted in the test)

- 61 Actions, 4 roles, 12 scope areas, 24 scopes, 4 System jobs, 5 Caller kinds. Roles and jobs are compared with the `Role` and `SystemJob` schemas, and the Caller kinds with a compile-checked record of `Caller["_tag"]`, so a new role, job or caller kind fails the run (or typecheck) until the enumeration covers it.
- `actionScope` equals the spec's area and level for each of the 44 Actions that scopes narrow (session-only and edge-holder Actions ignore scopes; ADR-0016 moved `webhook.manage` out of session-only and added `webhook.read`, `notification.read`, `notification.write`, and WS-05A added `import.run`).
- Member, normalized grants (PR time): every role × (session `"all"` + `4 × 3^6` 6-area half-lattice grants + 324 cross-half pairs + 36 single-area perturbations) × 61 Actions (799,588 calls). Also checks within each 6-area half-lattice that raising one area by one level never removes an Action and that no grant exceeds its role's session.
- Member, raw scope lists: every role × every pair of areas (66) × all 16 raw states of the pair (none, read, write only, both = 1,056), each in two fixed orders, plus the all-12-areas write-only list in both orders (`2 × 1,056 + 2 = 2,114`), × 61 Actions: 515,816 calls. In the default run this catches any lost write ⇒ read rule, since normalized grants always carry the read.
- Member, channel and client: each role × session and all 24 scopes × 4 channels × session or MCP client × 61 Actions (3,904 calls) give the same answer.
- Wide (`KVITBIT_FORMAL_WIDE=1`): every role × every normalized grant across all 12 areas (`3^12 = 531,441` grants) × 61 Actions: 129,671,604 `can` calls; passed at the sync commit.
- Non-Member callers: Account, ShareLinkVisitor (with and without `signedInUser`), InvitationHolder, sealed System for each of the 4 jobs, and an unsealed spread copy of each (12 callers) × every Action.
- `authorizeInWorkspace`: 44 callers (each role with session, all twenty scopes and no scopes, each System job, in Workspace A and B, plus the 12 above) × every Action.
- `checkMembershipChange`: 36 callers (each role × 6 scope sets, plus the 12 above) × 25 changes (Leave, Invite × 4, Remove × 4, SetRole × 16); a denial must carry the right tag, `Forbidden.action`, `Conflict.reason` (`illegal_transition`) and detail.

## Assumptions and what is not covered

- `can` ignores caller fields other than `_tag`, `role`, `scopes` and the System `job` and seal; locale, channel, client and IDs take one value each.
- The scope area of actions that the MCP table does not list comes from R1's area for the action's noun. `member` → `members` and `priceList` → `catalog` follow R1's area names; `invitation` → `members` and `schedule` → `templates` are conventions, not spec statements. The level follows the table row (row 274 and `invitation.read` read, every other Workspace row writes).
- Interpretations of the table: row 274's `*.read` means the actions it lists; `invitation.read` sits in the managers row (279), so it is managers only and not System. For an owner's Leave, a token without `members:write` is `Forbidden{member.leave}` before R3's `Conflict` (R1 first, as `membership.ts` documents). If the spec ever states a different area, update the oracle's `AREA_OF_NOUN`.
- A raw write-only token is treated as holding read (core-ports.md:171 states write implies read at grant time; the oracle applies it at check time too).
- When a membership change both touches the owner and needs `member.manageAdmins`, the spec does not fix which error comes first; the test accepts either `Conflict` or `Forbidden{member.manageAdmins}`.
- The default run covers raw lists over at most two areas, the all-writes list, and every normalized grant; other raw lists over three or more areas are covered only by the wide run, which lists scopes in canonical order. Order is varied only as stated above; duplicate entries are not varied.
- `systemCaller` is covered only as sealed versus an unsealed spread copy; the immutability of a sealed caller is tested in `test/policy.test.ts`, not here.
- R2 (a foreign record is `NotFound`) lives in the store queries. The enumeration proves the policy hands every module the caller's own `workspaceId`; the store and Contacts example tests show a foreign row is `NotFound`. Other modules' use of that `workspaceId` is not covered here. Edge caps (accountant read-only grants, `Workspaces.enter` membership lookup) are outside it.

## Drift or bug?

A failure prints up to five `role [scopes] action: can=…` lines (or `expected …, got …`).

1. Read the failing Action's row in `docs/design/core-ports.md` 2.3 and the rule it cites.
2. If the code disagrees with the spec, it is a real bug: report it with the counterexample in those words and the `table.ts` or `can.ts` line; do not edit the oracle to match.
3. If the spec changed on purpose (a new Action, a moved cell), update the oracle `SPEC` rows with the new line numbers and the domain-size assertions, and say so in the PR.
4. A size assertion failing alone means a domain changed (new Action, area or job); extend the oracle before trusting a pass.

## Update

When the policy or the spec changes on purpose: edit `SPEC`, `AREA_OF_NOUN`, `READS` or `isSessionOnly` in `packages/core/test/policy/can.property.test.ts` from the spec text, never from `table.ts`; update the asserted counts; run the check; break the change once (for example grant `contact.write` to `accountant` in `table.ts`) to see it fail; revert; then move the sync commit below.

## Coverage record

- In sync at `24d6b0531` (merge of `#874`). `docs/design/http-mcp-contracts.md` updates endpoint count (`178` → `180`), adds `imports.prepare`/`imports.status`, and notes import preparation/status grant checks; the role matrix, Action vocabulary (61 Actions), and MCP tool scope oracle are unchanged. Standard (`80` pass, `0` fail) and wide (`KVITBIT_FORMAL_WIDE=1`, all `3^12` normalized grants × 4 roles × 61 Actions = 129,671,604 calls, `1` pass, `0` fail in `41.64s`) enumerations passed on Bun 1.4.4.

- In sync at `6ba796c29`. Import preparation and status reuse existing write grants. The role matrix, Action vocabulary and MCP tool scope oracle are unchanged. Standard and wide enumeration passed.

- Sync commit `335892723` (updated, ADR-0016): 60 Actions, 12 scope areas (`notifications`, `webhooks` added), 24 scopes. `webhook.manage` moved out of session-only to `webhooks:write` (owner/admin); added `webhook.read` (`webhooks:read`, owner/admin), `notification.read` (`notifications:read`, all roles + System), and `notification.write` (`notifications:write`, all roles). PR-time check (6+6 factored halves + 324 cross-half pairs + 36 single-area perturbations + 2,114 raw lists) and wide check (`KVITBIT_FORMAL_WIDE=1`, `3^12 = 531,441` normalized grants × 4 roles × 60 Actions = 127,545,840 calls, 47.4 s) both passed on Bun 1.4.4.

- In sync at `31215281c`. Combining the lookup and feed contracts leaves the role matrix, Actions and MCP scopes unchanged. The standard and wide checks passed.

- In sync at `31f06a998` for `auth-policy.can`. The contract edits cover the workspace feed cursor and cache invalidation. The role table, tool scopes and membership rules are unchanged.
- In sync at `4cb75225b` against `7a6aa3a28`. The match helper uses the equivalent pipe form. HTTP 3.5.5 adds an authorized lookup read and shifts the MCP table without changing its scopes, the role matrix or any Action. The standard and wide checks passed on Bun 1.4.4. The HTTP tests check that a known tag cannot bypass a permission downgrade.

- In sync at `8e61f2b1f`. The uptime and sync documentation moves the MCP scope table without changing it. The standard and wide policy checks passed on Bun 1.4.2.

- In sync at `eebaae9a8`. The combined contract includes both tax profile defaults and sync subscriptions. Neither changes the role matrix or MCP scopes. The standard and wide permission checks passed on Bun 1.4.2.

- In sync at `9d2811628`. Rule S5 and HTTP 3.5.5 add the direct listener and authenticated wakeups. The core role table and MCP tool scopes are unchanged. The ordinary and wide permission checks passed on Bun 1.4.2.

- In sync at `4d5b0908b`. Since `0eec3023d`, the routing table separates public liveness, internal liveness and SQL readiness. The MCP scope table moved without changing. Standard and wide checks passed on Bun 1.4.2. Granting accountants `contact.write` in an isolated copy failed the grant checks.

- In sync at `0eec3023d`. Since `8dd9f5db9`, the filing defaults documentation in `b3bf40afd` reuses `taxProfile.export`. The role matrix and MCP scope table are unchanged. Standard and wide enumeration passed on Bun 1.4.4. Granting ordinary members `taxProfile.export` in an isolated copy failed the normalized grant check. The projection of filing fields is covered by example tests in the Tax Profile module.

- In sync at `8dd9f5db9`. Since `fd5e7069`, only expense supplier origin and DP3 preview documentation changed among covered inputs. The MCP scope table and policy are unchanged. Standard and wide checks passed on Bun 1.4.4. Granting accountants `contact.write` in an isolated copy failed the normalized grant check.

- In sync at `fda9f632`. Since the last recorded check at `20a5600d`, the shared-device, bank account and Android release edits leave the MCP scope table and core policy unchanged. The manifest now reflects the 57 Actions already checked since `535cb148`. The standard and wide runs passed on Bun 1.4.2. Granting accountants `contact.write` in a temporary copy failed both normalized and raw grant checks.

- Sync commit `d8f312f54` (in sync: `can.property.test.ts` only refactored a nested ternary without altering the oracle or domain; standard and wide (`-t wide`) enumerations pass on Bun 1.4.4).
- Sync on `feat/local-first-indexeddb-state` merge `20a5600d` of `origin/main` `7c39d297` (in sync: core-ports 2.1-2.3 is identical to main's, which `535cb148` already synced with the `taxProfile.export` row, and http-mcp-contracts 6.3-6.5 is identical in both parents and the merge. The merged files differ from main only outside the oracle: core-ports gains the branch's 4.11 `Sync` section and rule S8, and http-mcp-contracts gains the branch's 3.2 and 3.5.5 sync text with the 3.5 count now 29 groups and 150 endpoints. The tool table line range above now points at the merged file. The three-file check (74 tests) passes on Bun 1.4.4.)
- Sync on `feat/local-first-indexeddb-state` merge `9a033ad3` of `origin/main` `f017f510` (in sync: the oracle content, core-ports 2.1-2.3 and http-mcp-contracts 6.3-6.5, is identical in both parents and the merge. Against the branch, `docs/design/core-ports.md` gains only main's 4.9 corrective-filings paragraph, and `docs/design/http-mcp-contracts.md` gains only main's section 1 tax export body limit, its 3.5.4 tax export rows, the 6.10 transfer row and the 3.5 count, now 28 groups and 148 endpoints. The three-file check (74 tests) passes on Bun 1.4.4.)
- Sync on `feat/local-first-indexeddb-state` after `acadc5b7` (in sync: `docs/design/core-ports.md` changed only in the new 4.11 `Sync` section and rule S8, after line 1050; `docs/design/http-mcp-contracts.md` changed in 3.2, four 3.5.4 rows and the new 3.5.5, which moved the MCP scope section from 1319-1346 to 1328-1355 without changing it. The three-file check passes: 74 tests on Bun 1.4.4.)
- Sync on `feat/local-first-indexeddb-state` merge `c8590d0b` of `origin/main` `35ba6735` (in sync: against `origin/main`, `docs/design/core-ports.md` differs only in the branch's 4.11 `Sync` section and rule S8, and `docs/design/http-mcp-contracts.md` only outside 6.3-6.5 (3.5 counts now 28 groups and 146 endpoints); against the branch, the 2.1-2.3 oracle range is unchanged and 6.3-6.5 differs only in main's already-synced `core-surface-audit.tsv` paragraph, with every tool-scope row identical).
- Sync commit `535cb148` (updated: the new `taxProfile.export` Action (owner, admin and accountant; `workspace` write; not System) has its own row in core-ports 2.3 (line 283) and R1 names its area. The oracle gained that `SPEC` row and `AREA_OF_NOUN.taxProfile`, its row line numbers now match the table again (they were two lines stale), and the asserted Action count is 57. The three-file check (74 tests) and the wide enumeration (`-t wide`, 64 s) pass on Bun 1.4.4. Able-to-fail: making `taxProfile.export` a read open to every role and System fails `actionScope equals the spec's area and level` (`owner ["workspace:read"] taxProfile.export: can=true`).)
- Sync commit `51f978db` (in sync: `docs/design/core-ports.md` changed only in 4.9, the Tax Exports paragraph (supplier state, person type, blocking warnings); the oracle's sections 2.1-2.3 (lines 157-300) are unchanged. The three-file check (74 tests) passes on Bun 1.4.4.)
- Sync commit `0ab600ed` (in sync: `docs/design/http-mcp-contracts.md` gained the `reports.taxExportPreview` and `reports.taxExport` route rows in 3.5.4 and the `reports_tax_export` transfer row in 6.10, both under the existing `report.export` Action; no role, Action or scope cell changed. The three-file check (74 tests) passes on Bun 1.4.4.)
- Sync commit `cf487945` (in sync: `docs/design/core-ports.md` and `docs/design/http-mcp-contracts.md` changed only outside the oracle content (Foldkit to Effect UI wording at core-ports 21, 44 and 1519; in http-mcp-contracts the edge table, five new endpoint rows in 3.5, the 3.6 Documents row and the capability-audit text). The new rows shift the MCP tool table down; the `1319-1346` reference above was already stale at `8cc335bf`. The three-file check (74 tests) passes on Bun 1.4.4.)
- Sync commit `c88a93b8` (in sync: the merge of `origin/main` into the EPO tax export branch combines the `51f978db`/`0ab600ed` and `cf487945` changes above without touching oracle content; against each parent, `docs/design/core-ports.md` differs only at 21, 44 and 1527 or in 4.9, and `docs/design/http-mcp-contracts.md` only in the 3.5 endpoint count and rows and the 6.10 transfer row. The three-file check (74 tests) passes on Bun 1.4.4.)
- Sync commit `206a1d2a` (in sync: `docs/design/core-ports.md` changed only in section 7 (J3a retention of completed wake executions; 7.2-7.3 exact-time RecurringIssuance, release and digest wakes, the Housekeeping safety net) and in S5-S6 (single-runner Neon connections and topology); the oracle's sections 2.1-2.3 (lines 157-300) are unchanged. The three-file check (74 tests) and the wide enumeration (`-t wide`, 50.5 s) pass on Bun 1.4.4.)
- Sync commit `c603068c`. The normalized and wide enumerations passed for all 56 Actions.

- Sync commit `04c8bfb4`. The oracle now expects session credentials for `webhook.manage`, `workspace.close`, and `workspace.transferOwnership`. The normalized and wide enumerations passed. Removing the session requirement for `webhook.manage` made the grant enumeration fail.
- Sync commit: `77a5bb7` (verification confirmed to describe the covered files at this commit).
- Able-to-fail, recorded 2026-11-24, each reverted with `git checkout` and re-run green:
  - `table.ts`: `contact.write` granted to every role → 2 tests fail (`accountant ["contacts:write"] contact.write: can=true`).
  - `can.ts` `scopesAllow`: write no longer covers read → raw-list test fails (`owner ["members:write"] member.read: can=false`).
  - `Policy.ts`: `authorizeInWorkspace` returns Workspace A for every caller → fails (`Member workspace.read: scoped to …a001`).
  - `membership.ts`: owner target no longer refused → fails (`Member owner "all" {"_tag":"Remove","targetRole":"owner"}: expected Conflict:, got ok`).
  - `membership.ts`: `Conflict.reason` `illegal_transition` changed to `duplicate` → fails (`… {"_tag":"Invite","role":"owner"}: expected Conflict:illegal_transition:, got Conflict:duplicate:`).
  - `packages/domain/src/caller.ts`: a fifth `SystemJob` (`Purge`) added → the domain-size test fails.
