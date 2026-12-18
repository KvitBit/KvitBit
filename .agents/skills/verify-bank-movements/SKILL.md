---
name: verify-bank-movements
description: Model-check the Bank Mail Feed and Bank Movement reconciliation lifecycle (ADR-0015: token epoch rotation, archive disable, fingerprint deduplication, split allocation, ignore/ignoreRemainder/reopen, direction matching, and Payments.remove reopening under P3) with TLC and replay its traces on the real BankMovementsLive and PaymentsLive. Use before merging any change to packages/core/src/modules/bankMovements/{feeds,ingest,service,seams}.ts, packages/core/src/modules/payments/service.ts, or formal/bank-movements/**.
---

# Verify Bank Mail Feed and Bank Movement reconciliation

**Properties (ADR-0015).**
- **FingerprintUnique:** Repeating an inbound email with the same movement fingerprint never creates a second `bank_movements` row.
- **NoOverAllocation:** `allocatedAmount + ignoredAmount <= amount` holds for every Bank Movement across partial, split, and remainder-ignore actions.
- **AllocationLedgerMatchesPayments:** `allocatedAmount` always equals the sum of live linked `payments` referencing the movement; removing a linked payment via `Payments.remove` reopens the movement atomically under S4 lock order.
- **IgnoredNeverAllocated:** A movement with status `ignored` always has `allocatedAmount == 0`.
- **DirectionMatchesTarget:** Incoming movements (`in`) allocate only to Documents; outgoing movements (`out`) allocate only to Expenses.
- **P3BlockRespected:** Removing a payment on a Proforma blocked by a live Payment Tax Document (rule P3) fails and leaves the Bank Movement `matched`.
- **RotatedTokenRejected & FeedArchiveMonotone:** Rotating a feed invalidates all prior token epochs; archiving the Bank Account disables the feed permanently.

## Run

```sh
bun run verify:formal --only bank-movements.model --only bank-movements.replay
```

Nightly wide bound:

```sh
bun run verify:formal --wide --only bank-movements.model
```

## Covered files

- `packages/core/src/modules/bankMovements/feeds.ts`
- `packages/core/src/modules/bankMovements/ingest.ts`
- `packages/core/src/modules/bankMovements/service.ts`
- `packages/core/src/modules/bankMovements/seams.ts`
- `packages/core/src/modules/payments/service.ts`
- `formal/bank-movements/**`

## Mutants

Each mutant config in `formal/bank-movements/BankMovements_mutant_*.cfg` injects one defect and must violate its declared invariant:
- `no-fingerprint-dedupe` -> `FingerprintUnique`
- `allow-over-allocation` -> `NoOverAllocation`
- `remove-skips-reopen` -> `AllocationLedgerMatchesPayments`
- `ignore-allocated-movement` -> `IgnoredNeverAllocated`
- `wrong-direction-target` -> `DirectionMatchesTarget`
- `reopen-despite-p3-block` -> `P3BlockRespected`
- `accept-rotated-token` -> `RotatedTokenRejected`
