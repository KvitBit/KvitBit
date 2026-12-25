---
name: verify-cli-auth
description: Model-check the CLI secret-URL sign-in (start, poll, decide and expiry under concurrent row locks, unpolled key cleanup) and the CLI keychain save (overlapping logins, readback failure) with bounded TLC models, and replay their traces on the real CliAuthGroupLive handlers and the real CLI saveStoredConfig. Use before merging any change to apps/server/src/auth/cliAuthService.ts, apps/server/src/http/groups/cliAuth.ts, packages/adapters/src/sql/transaction.ts, packages/api-contract/src/{cliAuth,groups/cliAuth}.ts, apps/server/test/http/harness.ts, packages/cli/src/{keyring,settings}.ts, packages/cli/src/commands/{login,config}.ts, or formal/cli-auth/**.
---

# Verify CLI sign-in

**Property (session).** One CLI sign-in session (an `auth.verification` row `cli-auth:<hash>`) mints at most one API Key, only for an approver with `apiKey.manage`, and only while the row is live by a clock read after the request's last lock. The key is inert (disabled, expiring with the session) until the one poll that consumes the Approved row enables it and hands it out; expiry cleanup never deletes a handed-out key.

| Invariant | Meaning |
|---|---|
| `AtMostOneDelivery` | at most one poll hands the key out |
| `AtMostOneKey` | at most one key is minted per session |
| `NoKeyAfterDeny` | a session never has both a Deny and a key |
| `ApproveOnlyAuthorized` | only an approver with `apiKey.manage` mints a key |
| `NoApproveAfterExpiry` / `NoDeliveryAfterExpiry` | the approve's or delivering poll's clock at its lock is before `expires_at` |
| `ApprovedHasKey` | a live Approved row still has its key, unless member removal deleted it |
| `DeliveredHasKey` | a delivery implies a minted key |
| `NoLiveUndeliveredKey` | an enabled key was handed out by a poll |
| `DeliveredKeyLive` | a handed-out key stays enabled; only member removal deletes it |

**Harm (session).** A key for a user who may not have one, a key or delivery past the TTL, a usable key nobody holds, or cleanup deleting the key the CLI just saved.

**Property (keychain).** However `kvitbit login`s and `config set`s to one server and config file overlap, a config pointer (`keyringAccount`) always names an entry that holds the key of the login that wrote that config (`PointerResolves`), and once they finish, a login that fell back to the config file leaves no copy of its key under its own account (`FallbackLeavesNoEntry`).

**Harm (keychain).** The CLI reports no stored key after a successful login, or resolves another login's key (possibly for another Workspace), or a key the user thinks lives only in `config.json` stays in the keychain.

Four checks: the session model (`cli-auth.session`, every interleaving of start, approves, a deny and polls, each split at its row lock, with clock ticks, sweeps, reclaims and revokes anywhere) with its replay on the real `CliAuthGroupLive` through `makeHarness` (`cli-auth.session-replay`, PGlite and TestClock), and the keychain model (`cli-auth.keyring`) with its replay (`cli-auth.keyring-replay`). A pass covers the models within their bounds and the replayed traces, not every interleaving of a real database or OS keychain.

## Does my change touch it?

Covered files (`formal/manifest.json` holds their sha256 at the sync commit):

- `apps/server/src/auth/cliAuthService.ts`: `makeStart`, `purgeExpiredSessions` (expired rows, then disabled keys past `expires_at`, both `skip locked`), `consumePollRow` (lock, clock, expiry, enable `where enabled = false`), `lockPendingRow`, `liveNow`, `applyDecision`, `insertCliApiKey` (disabled, session expiry)
- `apps/server/src/http/groups/cliAuth.ts`: `CliAuthGroupLive` (thin HTTP adapter delegating to `CliAuthService`)
- `packages/adapters/src/sql/transaction.ts`: `transactionWithRetry` (a retry re-runs the body, so the clock is re-read after the lock)
- `packages/api-contract/src/cliAuth.ts`, `packages/api-contract/src/groups/cliAuth.ts`, `apps/server/test/http/harness.ts`: the wire shapes and the harness the session replay drives (replay only)
- `packages/cli/src/keyring.ts`: `storeInKeyring` (set, readback, remove on fallback), the `Keyring` service the replay replaces
- `packages/cli/src/settings.ts`: `saveStoredConfig` (the read, persist, write, drop sequence), `keyringAccountFor` (one account per login), `persistApiKey` (store and verify), `dropPreviousEntry` (remove the previous pointer's account after the save), `readStored`, `writeStored` (atomic rename)
- `packages/cli/src/commands/login.ts` (`saveCredentials`) and `packages/cli/src/commands/config.ts` (`config set`): callers of `saveStoredConfig`

If `bun run verify:formal --check-digests` names these checks, run them.

## Run

```sh
bun run verify:formal --only cli-auth.session --only cli-auth.session-replay --only cli-auth.keyring --only cli-auth.keyring-replay
```

Exit 0 means both base models passed, every mutant failed with its declared violation, and both replays passed. The nightly `bun run verify:formal --wide` runs the `_wide.cfg` configs. Tools: tla2tools 1.7.4 and JDK 17 (pinned in `formal/toolchain/toolchain.json`), bun 1.4.2 (also run on 1.4.4). Read every TLC result with `/statechart`.

Reachability probes are not manifest checks (a probe's invariant cannot sit in the base config). Run them by hand with the pinned jar; each must exit 12 with the named violation:

```sh
jar=$(bun formal/toolchain/toolchain.ts | sed -n 's/.*: //p' | head -1)
cd formal/cli-auth
java -cp "$jar" tlc2.TLC -workers 1 -fp 0 -config CliKeyring_probe_pointer.cfg CliKeyring.tla   # NoPointerRun
java -cp "$jar" tlc2.TLC -workers 1 -fp 0 -config CliKeyring_probe_fallback.cfg CliKeyring.tla  # NoFallbackRun
java -cp "$jar" tlc2.TLC -workers 1 -fp 0 -config CliAuthSession_probe_happy.cfg CliAuthSession.tla  # NoHappyPath
```

## The session model (`formal/cli-auth/CliAuthSession.tla`)

| Model step | Code (`cliAuthService.ts` unless noted) | Effect |
|---|---|---|
| `Start` | `makeStart`: clock, `expiresAt = now + TTL`, purge, insert Pending | row pending |
| `Tick` | time | now + 1 |
| `Sweep` | first delete of `purgeExpiredSessions` (`skip locked`) and Better Auth's verification cleanup, which deletes any expired row at any time | expired, unlocked row absent; key untouched |
| `Reclaim` | second delete of `purgeExpiredSessions`: `enabled = false and expires_at <= now` | an undelivered key past its expiry goes |
| `Revoke` | member removal (`workspace/revokeCredentials.ts`) | key absent |
| `Snap(p)` | the request enters the handler | stale-clock mutants read the clock here |
| `DecideLock(d)` | `lockPendingRow` (row `for update`, Pending else NotFound); Approve also locks the Workspace row; `liveNow` (clock after the last lock); `enter` and `can(apiKey.manage)` | verdict, lock held |
| `DecideCommit(d)` | Deny: row to Denied. Approve: `insertCliApiKey` (disabled, session expiry), seal, row to Approved. NotFound and Forbidden roll back | row; key disabled |
| `PollLock(p)` | `consumePollRow`: `for update`, then the clock and the expiry check | verdict under the lock |
| `PollCommit(p)` | delete the row; Approved: unseal, `update ... set enabled = true, expires_at = null where id = keyId and enabled = false returning id`; no row back is Expired | key handed out, or Expired |
| `Receive` / `Lose` | `login.ts` `pollOnce` (retries transport errors) | saved, or the reply lost after COMMIT |

Mutants (each must fail with its invariant): `clock-before-lock` (`NoApproveAfterExpiry`), `poll-clock-before-lock` (`NoDeliveryAfterExpiry`), `no-lock` (`NoKeyAfterDeny`), `no-lock-double-approve` (`AtMostOneKey`), `poll-keeps-row` (keeps the row and drops the `enabled = false` guard; `AtMostOneDelivery`), `approve-any-status` (`NoKeyAfterDeny`), `unauthorized-approve` (`ApproveOnlyAuthorized`), `key-enabled-at-approve` (the pre-fix lifecycle; `NoLiveUndeliveredKey`), `reclaim-any-key` (`DeliveredKeyLive`). When two invariants break at the same BFS depth TLC reports the first it reaches, so a mutant config leaves the competing one out (commented) and a sibling keeps it. Keeping the row alone, or dropping the `enabled = false` guard alone, is caught by neither model nor replay: each guard alone prevents a second hand-out.

## The keychain model (`formal/cli-auth/CliKeyring.tla`)

One process per login against one origin and config file; each step is one call another login can observe.

| Model step | Code | Effect |
|---|---|---|
| Begin | `readStored` in `saveStoredConfig` | remember the account the config points to |
| Write | `storeInKeyring`: `keyring.set` | `ok` and `readfail` store the key, `setfail` stores nothing |
| Check | `storeInKeyring`: `keyring.get`, then `keyring.remove` on fallback | keychain on a matching readback, else config and the entry goes |
| Save | `writeStored` in `saveStoredConfig` (rename) | last writer wins |
| Drop | `dropPreviousEntry` in `saveStoredConfig`: `keyring.remove(previous.keyringAccount)` unless the new config names it | the previous login's entry goes |

Accounts: 0 is an earlier login's entry; with `Bug = "none"` login p writes account p (`keyringAccountFor` appends a uuid). Mutants: `shared-account` (one account per origin and file, the pre-fix code) violates `PointerResolves`; `keep-on-failure` (no removal on fallback) violates `FallbackLeavesNoEntry`; `drop-before-save` (Drop right after Begin, the pre-fix order) violates `PointerResolves`.

## Bounds

- Session base (`CliAuthSession.cfg`): TTL 2 ticks, MaxTime 3; approves `a1`, `a2` (authorized) and `a3` (unauthorized); deny `d1`; polls `p1`, `p2`; one row and its key: 373,093 distinct states, depth 25, complete search.
- Session wide (`CliAuthSession_wide.cfg`, nightly): TTL 3, MaxTime 4, polls `p1`-`p3`: 4,252,049 distinct states, about 110 s, complete search.
- Session replay (`cliAuthSession.replay.test.ts`): 9 sequential traces, each checking `NoLiveUndeliveredKey` and `DeliveredKeyLive` on real rows: S1 happy path (disabled at approve, enabled at delivery, survives a later sweep and reclaim); S2 deny; S3 deny then approve; S4 non-manager approve rolls back; S5 the `expires_at - 1 ms` and `expires_at` boundary on decide, poll, purge and reclaim; S6 past TTL; S7a unpolled key reclaimed after an expired poll; S7b unpolled key reclaimed after a Better Auth sweep; S8 a key deleted before delivery answers Expired.
- Keychain base (`CliKeyring.cfg`): two overlapping logins, starting from no config or a pointer to an earlier entry, each `set` outcome `ok`, `readfail` or `setfail`: 672 distinct states, depth 11, complete search.
- Keychain wide (`CliKeyring_wide.cfg`): three logins: 26,392 distinct states, depth 16, complete search.
- Keychain replay (`cliKeyring.replay.test.ts`): 8 tests. Each login runs `saveStoredConfig` directly with a gated `Keyring` (over one shared in-memory store) and a gated `FileSystem` (pausing `readFileString` for Begin and `rename` for Save) against a temp config file, so each test runs one model interleaving on the real save protocol: K1 one login; K2 relogin drops the previous entry; K3 `setfail` and `readfail` fall back with no entry left; K4 the `shared-account` counterexample (readbacks cross); K5 a failing login overlapping a good one; K6 Begin before the other login's Save; K7 a failed config write keeps the previous login.

## Assumptions and what is not covered

- Session: one lock stands for the verification row lock and, on Approve, the Workspace row lock, so a clock read between the two locks is not caught. A membership change racing decide (F3) is argued by reading (below).
- Each decide or poll is one transaction split at its lock: the lock step checks, the commit step writes, a failed check rolls back. A commit may land after `expires_at`; the invariants use the clock at the lock.
- Cleanup is eventual: an undelivered key stays disabled until a later `start` reclaims it. The model shows it is never usable meanwhile, not that it is ever reclaimed. A reply lost after the delivering poll commits leaves a live key with no holder; the server cannot tell it from a saved one.
- F1 needs a lock wait, which a sequential PGlite replay cannot produce; only the model covers it. A Postgres 17 contention test would show it on real code.
- Not covered: key secrecy and sealing, the HTTP layer, rate limits, `getSessionHandler`. The harness fakes API-key authentication, so the replay checks the stored row (enabled, `expires_at`, hash); `PrincipalResolverLive` rejecting disabled and expired keys is assumed.
- Keychain: the OS tools (`security`, `secret-tool`, PowerShell) are a black box with set, get and remove. Each keyring call and config read or write is atomic.
- An overlapping login that loses the config save race, or whose config write fails, leaves its own entry behind. That is a leak, not a dangling pointer, and the model has no invariant for it; replays K6 and K7 pin it.
- Both `saveCredentials` (`login.ts`) and `config set` (`config.ts`) call `saveStoredConfig` (`settings.ts`), which the keychain replay drives directly through gated `Keyring` and `FileSystem` services.

## Drift or bug?

1. Read the violation with `/statechart` and retell it in code nouns ("decide waits on the row lock, the TTL passes, decide mints a key").
2. Replay that path on the real code: a sequential path goes in `cliAuthSession.replay.test.ts` or `cliKeyring.replay.test.ts`, one step per model action (the keychain replay's driver orders overlapping logins).
3. If the real code shows the bad outcome, it is a real bug: report the path and file:line, keep the model and test strict, and do not patch product code in the verification change.
4. A server path that needs two transactions open at once (a decide or poll waiting on a row lock) cannot be replayed on PGlite, which runs one connection. A green replay settles nothing there: report the path as unresolved until a Postgres 17 contention test (`*.contention.ts`, the CI pg-contention job) replays it.
5. Only when the path is replayable and the real code is right is the model wrong: a step is coarser or finer than the code's (check the step tables against the changed file), or a precondition is missing. Fix the model, not the invariant.
6. A replay failing alone (model passes) means the code stopped matching the step table, for example a clock read moved before a lock, or a keyring removal on an account another login may use.

## Update

When a change to the covered files is intended: re-read the changed code against the step tables; change the models or replay traces to match; keep every invariant as written; run the command above; break the real code once (for example drop `yield* keyring.remove(account)` in `storeInKeyring`, or insert the key enabled in `insertCliApiKey`) to see the replay fail, undo only the break with `git checkout HEAD -- <file>`, rerun green; then `bun run verify:formal --update-digests --only <id>` for each check and move the sync commit below and in the manifest entries. Commit verification and digest updates separately from product fixes.

## Coverage record

- Sync commit: `d81323c1e` (in sync: `apps/server/src/auth/cliAuthService.ts` and `packages/cli/src/settings.ts` import shared `schemaIssuePaths` from `@kvitbit/api-contract` without changing locks, expiry checks, key enable/reclaim transitions, or keyring save/drop ordering; `cli-auth.session`, `cli-auth.session-replay`, `cli-auth.keyring`, and `cli-auth.keyring-replay` rerun green).
- Sync commit: `b12dfea60` (in sync: `apps/server/src/auth/cliAuthService.ts` and `packages/cli/src/{settings,commands/config}.ts` log error causes or sanitized decode field paths for `no-dropped-error-argument` without changing row locks, expiry checks, key enable/reclaim transitions, or the keyring save/drop sequence; `cli-auth.session`, `cli-auth.session-replay`, `cli-auth.keyring`, and `cli-auth.keyring-replay` rerun green).
- Sync commit: `d8f312f54` (in sync: `cliAuth.ts`, `keyring.ts`, `login.ts`, and `cliKeyring.replay.test.ts` only renamed `*Shape` types to `*Service`/`*Values` and refactored nested ternaries; keyring and session models, mutants, and replays rerun green).
- Sync commit: `33810b3e` (the F1, F2 and F4 fixes below, from `b9aac6ee` and `33810b3e`).
- Findings from building the models:
  - F1: `decide` and `poll` checked `expires_at` against a clock read before their transaction, so a request that waited on the row lock could approve or deliver after expiry (mutants `clock-before-lock`, `poll-clock-before-lock`).
  - F2: an approved key nobody polled stayed enabled with no holder. Approval now inserts it disabled with the session's expiry, the delivering poll enables it, and the `start` purge reclaims disabled keys past expiry. A first fix (`b9aac6ee`) deleted the key through the session row, which Better Auth's verification cleanup can delete first; `33810b3e` replaced it. Mutants `key-enabled-at-approve` and `reclaim-any-key`.
  - F4: overlapping logins shared one keychain account, and a readback mismatch removed the other login's entry, leaving a pointer to nothing (mutant `shared-account`). Fixed in `b9aac6ee`; `33810b3e` also moved the previous entry's removal after the config write (mutant `drop-before-save`).
- Refuted by reading: a membership change racing decide. Decide locks the Workspace row before `Workspaces.enter`, and `setRole` and `leave` lock it before `removeMembership` (`packages/core/src/modules/workspaces/live.ts`); not modelled.
- Session able-to-fail, recorded 2026-12-08 on the 9-trace replay, each temporary product edit reverted: key inserted enabled → S1, S4, S5, S7a, S7b; start reclaim removed → S5, S7a, S7b; reclaim `<` for `<=` → S5, S7a; `liveNow` `<` for `<=` → S5; `consumePollRow` `<` for `<=` → S5, S7a; poll ignoring a missing key → S8. Reverting the F1 clock move cannot fail a sequential replay.
- Session mutants (`bun run verify:formal --only cli-auth.session`): clock-before-lock 2,008 distinct states, poll-clock-before-lock 87,068, no-lock 3,260, no-lock-double-approve 3,100, poll-keeps-row 19,026, approve-any-status 2,683, unauthorized-approve 163, key-enabled-at-approve 136, reclaim-any-key 16,558.
- Keychain able-to-fail, recorded 2026-12-08, each break undone and rerun green: `settings.ts` at `2f167b36` (shared account) → K2, K4, K5, K6 fail; `storeInKeyring` without the fallback removal → K3 (both) and K5 fail; the previous entry removed inside `persistApiKey` again (before the save) → K2 and K7 fail.
