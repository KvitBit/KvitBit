---
name: verify-vat-numbering-math
description: "Check VAT rounding, VAT buckets, CZK conversion, document numbering patterns and the Proforma -> Payment Tax Document -> Final Invoice -> Credit Note chain against independent BigInt and grammar oracles. Use before merging any change to packages/domain/src/engines/{vat,decimal,fx,numbering,calendar}.ts, packages/core/src/engines/{vat,decimal,fx,numbering,calendar}.ts, or to the Final Invoice, Credit Note, correction or payment code in packages/core/src/modules/documents/, and when a VAT, CZK or document-number amount looks wrong."
---

# Verify VAT and numbering math

ADR-0005 Tier 1 checks for `@kvitbit/core`. They run the real engine functions and the real Documents service (in-memory layers) and compare the results to oracles written apart from the engine: bigint arithmetic for money, a character scanner for patterns. They do not call the code they check.

Terms: **verification** means every case in a stated finite space was enumerated. **Property test** means seeded generated inputs. A property test is sampled, so it is not a proof.

## Run

From the repo root (Bun 1.4.2 per `packageManager`; the checks were last run with Bun 1.4.4):

```sh
bun test --cwd packages/core test/engines/vat-rounding.property.test.ts test/engines/numbering.property.test.ts test/engines/advance-chain.property.test.ts
```

Expected: 22 pass, 0 fail, about 5 s in total (the chain file's `beforeAll` has a 30 s limit; on a heavily loaded machine it can time out before any assertion, so rerun before reading it as a failure). One file at a time: `bun test --cwd packages/core test/engines/<file>`. The checks are also part of the normal `bun test` in `packages/core`.

The central coverage record is `formal/manifest.json`; this skill's entries are `vat.rounding-residue`, `vat.buckets-czk`, `numbering.grammar`, `numbering.format-periods` and `advance-chain.net-to-zero`. `bun run verify:formal --check-digests` reports any covered file whose content changed since its entry was last confirmed. The table below lists the same coverage per check.

## Does my change touch this?

Yes, if the diff touches a file in the table, or anything those symbols call: `effect`'s `BigDecimal.round` or `divideUnsafe`, `parseIsoDate` in `packages/domain/src/engines/calendar.ts` (re-exported by `packages/core/src/engines/calendar.ts`), `mergeBuckets` or the totals step in `packages/core/src/modules/documents/compose.ts`, `VatMath.netDeductions` in `packages/domain/src/engines/vat.ts` or `taxableBucketsCzk` in `packages/core/src/modules/reports/compute.ts` (both sides of rule D8's CZK VAT), `remainingBuckets` in `credit.ts`.

| Check | File | Covered files | Guarded symbols |
|---|---|---|---|
| 1 Rounding residue (verification) | `vat-rounding.property.test.ts` | `packages/domain/src/engines/{decimal,vat,fx}.ts`, `packages/core/src/engines/{decimal,vat,fx}.ts` | `roundAt`, `divideRound`, `VatMath.calculate` (bucket rounding, rules 3-5), `toCzk` |
| 2 Buckets and CZK (property) | `vat-rounding.property.test.ts` | `packages/domain/src/engines/{vat,fx,decimal}.ts`, `packages/core/src/engines/{vat,fx,decimal}.ts`; treatments from `packages/domain/src/vocabulary.ts` | `VatMath.calculate`, `TREATMENTS`, `rateFor`, `assemble` (via `calculate`), `toCzk` |
| 3a Pattern grammar (verification) | `numbering.property.test.ts` | `packages/domain/src/engines/numbering.ts`, `packages/core/src/engines/numbering.ts` | `parsePattern`, `format` |
| 3b Format, periods, limits (property) | `numbering.property.test.ts` | `packages/domain/src/engines/{numbering,calendar}.ts`, `packages/core/src/engines/{numbering,calendar}.ts` | `format`, `periodKey`, `fitsLength`, `MAX_NUMBER_LENGTH`, `MAX_COUNTER` |
| 4 Advance chain net to zero (property) | `advance-chain.property.test.ts` | `packages/domain/src/engines/{vat,fx}.ts`, `packages/core/src/engines/{vat,fx}.ts`; `packages/core/src/modules/documents/{final,credit,corrections,payments,compose,reports}.ts`; `packages/core/src/modules/reports/compute.ts` | `VatMath.splitAdvance`, `VatMath.fromBuckets`, `VatMath.negate`, `VatMath.netDeductions`, `deductionLines`, `issueFinalInvoice`, `remainderSpec`, `deductionBucketsOf`, `partialSpec`, `creditNoteRecord` field `fx`, `issuePaymentTaxDocument`, `mergeBuckets`, `reportFigures`, `ReportCompute.taxableBucketsCzk` |

All test files are in `packages/core/test/engines/`.

## What each check promises

**1. Rounding residue (verification).**
- Property: every VatMath rounding is half away from zero to 2 decimals, for every remainder below the minor unit.
- Harm if broken: VAT, bases and CZK VAT on issued tax documents are off by a haléř, and the VAT return disagrees with the documents.
- Space enumerated: `roundAt(x, 2)` for every residue of the dropped digits at scales 3 to 7 (10 + 100 + 1,000 + 10,000 + 100,000 residues), cents 0, 50 and 99 (with and without carry), integer parts 0, 7 and 123456789012345, both signs: 999,990 inputs per sign, 1,999,980 in total. Bottom-up bucket VAT through `calculate`: every base residue mod 100, both rates (21, 12), both signs, at two offsets. Top-down: every gross residue mod 121 and mod 112. `toCzk`: every residue of 0.01 x a 3-decimal rate for quantity 1 (1,000) and quantity 100 (100,000), both signs, plus a large amount.

**2. Buckets and CZK (property, 400 + 400 seeded inputs).**
- Property: lines group into one bucket per (treatment, ratePercent) in `VatTreatment` order (the oracle takes the treatments from the domain contract, not from the engine's `TREATMENTS`), each bucket rounds its own sum, CZK VAT is converted per bucket and summed with no second rounding, and the totals and whole-unit adjustment equal the oracle exactly.
- Harm if broken: zero-rated treatments (exempt, reverse charge, outside scope) merge into one line of the VAT summary, or CZK VAT is rounded twice, so the tax document misstates the VAT.
- Documented residue: engine CZK VAT per bucket is within 0.005 CZK of the exact `vat x rate / quantity`, and the document's CZK VAT is the exact sum of bucket CZK VAT, so it is within 0.005 x (number of buckets) of exact.

**3a. Pattern grammar (verification).**
- Property: `parsePattern` gives the same tokens, reset and rejection reason as the grammar in the `numbering.ts` header, and `format` renders each accepted pattern as the grammar says.
- Harm if broken: a series accepts a pattern that numbers documents wrongly, or rejects a valid one.
- Space enumerated: every string of length 0 to 6 over `Y M N a 1 - space` (137,257 patterns), and every accepted one rendered for counters 1, 10 and 12345.

**3b. Format, periods, limits (property: 2,000 patterns; 500 x 20; 500 x 30; 500 x 30; plus a boundary table).**
- Property: numbers read back to their counter and date fields (never truncated); `fitsLength` agrees with the 20-character limit, which the test pins itself (20 passes, 21 fails, also when a counter outgrows its run), and so is the counter ceiling 2^31 - 2 (`MAX_COUNTER`, `checkNextCounter`); within one `periodKey` the same counter gives the same number and distinct counters give distinct numbers; across periods numbers collide only for patterns with `YY` but no `YYYY`, on years congruent modulo 100 (a multiple of 100 apart), with the same counter (and the same month for monthly patterns). Valid patterns are generated against the oracle with bounded retries, so an engine that rejects valid patterns fails at once with the pattern instead of hanging.
- Harm if broken: two documents in a period get the same number, or a number changes when only the day changes.
- Cross-period collisions: `YY-NNN` gives `26-001` for 2026 and 2126. This does not cause duplicates. Numbers are reserved per (workspace, kind) and the allocator skips reserved numbers (`packages/core/src/modules/numbering/service.ts`, the `tryReserve` loop), so the later century gets the next free counter.

**4. Advance chain net to zero (property, 120 seeded chains).**
- Property (Filip's decisions 2 and 3), per VAT bucket. In document currency, exactly: Proforma = Payment Tax Documents + Final Invoice; Final Invoice + its Credit Notes = 0; each PTD + its Credit Note = 0. Each PTD splits its payment like an independent largest-remainder oracle, with VAT top-down per share. Each PTD uses the CNB fixing of its own receipt day, and the Final Invoice the fixing of its tax point. Both are checked against the fixture, not against the service's answer. Each PTD bucket's CZK VAT = round2(VAT x that rate). Each Final Invoice bucket's CZK VAT = round2((Proforma VAT - PTD VAT) x the Final Invoice rate), netted by the oracle itself, and the document's CZK VAT is their sum (D8, §37a). The VAT report (each stored record through the real `reportFigures` and `taxableBucketsCzk`) declares the same CZK VAT per bucket as the Final Invoice and as each of its Credit Notes stores. Revenue's full supply of the Final Invoice (`reportFigures` totals) is within 0.01 CZK per bucket of round2(Proforma VAT x the Final Invoice rate): the stored net plus the deductions at the Final Invoice's fixing, two roundings. Partial Credit Notes convert at the Final Invoice rate. Credit Notes cancel CZK VAT exactly. A Credit Note keeps the original's FX (rate, quantity, fixing date, source) and VAT rates, even when it is issued on a later day with another CNB fixing.
- Harm if broken: an advance and its Final Invoice declare more or less VAT than the supply, a storno leaves VAT behind, or the Final Invoice prints a CZK VAT the VAT return does not declare, so the VAT return and the documents disagree.
- Chains: EUR or CZK; prices with or without VAT; 1 to 4 standard or reduced lines, each with quantity 1-12 or `null` (unitless supply lines) and a unit price up to 5,000 with 0-2 decimals; 1 to 3 payments in whole minor units on receipt days 2026-11-16..23, covering all or part of the gross (never more); a Final Invoice with no patch on 2026-11-23; an optional partial credit (1 unit of line 1); a full credit 0 to 2 days later; then a full credit of every PTD. Fixings rise and fall from day to day, so some PTD rates are above the Final Invoice rate and some below. The test asserts that each shape occurs in more than 5 chains, that unitless supply lines retain their `null` quantity and unit price through Final Invoice and full Credit Note reversal, and that some Final Invoice buckets end negative after per-PTD rounding (`negativeFiBuckets > 0`; 11 at these seeds). Not generated: overpayment, a patched Final Invoice, manual FX overrides, whole-unit payment rounding.

## Resolved finding F1 (Final Invoice CZK VAT vs the VAT report)

Found by check 4 at `77a5bb7`, fixed in `2fa0670`. `compose.ts` stored a Final Invoice bucket's CZK VAT as round2(supply VAT x FI rate) minus the PTDs' stored CZK VAT (converted at the PTDs' own rates); the VAT report netted in the document currency and converted the remainder at the FI rate. Counterexample (seed 58256): an EUR Proforma, standard VAT 5,057.28 EUR; PTDs on 2026-11-18 at 24.974 (VAT 205.25), 2026-11-21 at 24.485 (VAT 984.10) and 2026-11-23 at 24.459 (VAT 1,532.91); the Final Invoice at 24.459, VAT 2,335.02 EUR, stored 56,980.96 CZK against 57,112.25 CZK in the report. Filip decided for legislative adhesion (§37a ZDPH, per-bucket conversion as the report does). Compose stores the net through `VatMath.netDeductions` (`vat.ts` rule 9); `reportFigures` gives every deduction bucket its CZK VAT at the document's own fixing, and `taxableBucketsCzk` nets CZK VAT too, so the report declares exactly the stored net CZK VAT (also for a closing Credit Note, whose stored CZK VAT clears the remainder exactly); the partial-credit cap in `corrections.ts` is the supply's CZK VAT at the original's fixing less what earlier Credit Notes stored (as for any invoice); `reportFigures` keeps a bucket closed in the document currency when it carries a CZK residual, and converts the net VAT when a stored net bucket has no CZK VAT (review round 2, `2090595`); a remainder Credit Note (`remainderSpec` in `credit.ts`) emits supply lines only for buckets open in the document currency, never for a CZK-only residual (council follow-up, `eecb9be`). core-ports D8 states the rule. The pinned D8-as-composed test became the D8 (§37a) test with its own netting oracle, and the `test.failing` FINDING became the plain document-equals-report test. `packages/core/test/modules/documents/final.test.ts` keeps the seed-58256 numbers (stored and reported 57,112.25 CZK; full supply 123,696.01 CZK) the cap case (a 100 EUR supply line credited at 25 after a 60.50 EUR advance at 24) the remainder after that credit (only the deduction reversed; CZK VAT and revenue close to zero), the same chain at 24.450 where the closing note's CZK residual (256.72) is declared as stored, repeated one-unit credits refused past the supply's CZK VAT, and a stored net bucket without CZK VAT as plain regression tests.

## Bounds and assumptions

- Check 1 covers scales 3 to 7. The domain sets no limit on line decimals. Larger scales are covered only if `BigDecimal.round` depends on the dropped digits as it does up to scale 7. The integer part is assumed not to matter beyond the three values tried.
- The VAT rate table (`VAT_RATE_TABLE`) has one entry (2024-01-01: 21 / 12), so no date gives a different rate. Check 4 shows the Credit Note keeps the original's `ratePercent`. It cannot show that a different later rate would be ignored. When a second table entry is added, add chains that cross it.
- CNB rates are taken as 3 decimals with quantity 1 or 100 (check 1). Quantity 1000 is not enumerated.
- Whole-unit payment rounding (scale 0) is only sampled (check 2), not enumerated.
- Check 3a enumerates patterns up to 6 characters. Longer patterns, control characters and too-long patterns are only sampled (check 3b).
- Check 4 runs the vat_payer regime only, with `CZ_BUYER` and `paymentRounding` `none`, on in-memory layers (`DocumentsTestLayer`) with the TestClock starting 2026-11-23. Postgres, concurrency and other regimes are out of scope.
- The partial-credit cap at the Final Invoice's fixing (`corrections.ts`, `correct`) is not reached by check 4 (its partial credit is one unit, far below the cap); only the `final.test.ts` regression covers it. The same holds for a remainder Credit Note after the supply is fully credited (`remainderSpec`, and the CZK residual it leaves in `reportFigures`) and for repeated line credits against the cap.
- Seeds are fixed. On failure the message starts with `seed=<n>`. Rerun the same file and the same seed fails again.

## Coverage record

- Sync commit: `f8618cd82` (in sync: `packages/core/test/engines/advance-chain.property.test.ts` only switched barrel imports from `../../src/testing` and `../helpers` to direct repo/caller modules to decouple it from unrelated core mutants; all 22 VAT, numbering, and advance-chain checks re-run green).
- Sync commit: `d8f312f54` (in sync: `engines/{numbering,calendar}.ts`, `documents/compose.ts`, `reports/compute.ts`, and the property tests only renamed `*Shape` types and refactored nested ternaries; all VAT, numbering, and advance-chain property checks pass on Bun 1.4.4).
- Sync commit: `51f978db` (in sync: the advance-chain harness only adds `ContactsRepoMemory` to the `ReportsSourceLive` layer, which now reads supplier Contacts for Expenses; the harness records no Expenses, so no read changes; 10 tests pass on Bun 1.4.4). Before:
- Sync commit: `8d40efb7`. Extended the advance-chain generator to emit unitless (`null`) supply lines alongside positive integer quantities (1-12) and added the unitless Final Invoice + full Credit Note preservation/reversal assertion. Before: `c603068c` (the advance-chain oracle asserted equality between stored and reported CZK VAT with positive integer quantities only).
- Sync commit: `fcb0f29` (integration: in sync, F2 only reorders the row insert before the number reservation in `final.ts`, `credit.ts`, `corrections.ts` and `payments.ts`, no amount changes; core property and exhaustive checks green at `fcb0f29`). Before: `2090595` (checks 1, 2, 3a and 3b in sync: `2fa0670`, `5669f20`, `eecb9be` and `2090595` add `netDeductions` to `vat.ts` and leave `calculate`, `assemble`, `toCzk` and `numbering.ts` unchanged; check 4 updated for F1 and its review round 1). The checks describe the covered files as they are at this commit.
- Able-to-fail gate, run on 2026-11-24 at `77a5bb7` (rows 7-10 came from review round 1, row 12 from review round 2, row 13 from the council; rows 11 and 14 were run at `2fa0670` for F1, rows 15-16 at `5669f20` after F1 review round 1; the chain breaks were rerun after the chain test was split into separate tests): each break below was applied to the real code, caught, reverted with `git checkout -- <file>`, and the file was green again.

| Break | File | Caught by |
|---|---|---|
| `roundAt` mode `half-even` | `src/engines/decimal.ts` | Check 1 (`roundAt(5e-3) = 0, want 1e-2`; bottom-up and top-down VAT); check 4 (PTD CZK VAT off by 0.01) |
| Buckets keyed by rate only (zero-rated treatments merge) | `src/engines/vat.ts` (`calculate`) | Check 2 (`buckets standard\|21,outside_scope\|0, oracle standard\|21,reverse_charge\|0,outside_scope\|0`) |
| Counter truncated to its width | `src/engines/numbering.ts` (`format`) | Checks 3a and 3b (`format(YYYYN, 10) = 20260`; distinct counters give the same number) |
| Final Invoice deduction VAT re-derived from the PTD base | `src/modules/documents/final.ts` (`deductionLines`) | Check 4 (`Proforma - PTDs - Final Invoice reduced\|12 does not net to zero: vat 0.01`) |
| Partial Credit Note converted at another rate | `src/modules/documents/corrections.ts` (`partialSpec` fx) | Check 4 (`partial Credit Note standard vatCzk ... at the Final Invoice rate`) |
| Credit Note does not inherit FX (`fx: null`) | `src/modules/documents/credit.ts` (Credit Note record) | Check 4 (`Credit Note: fx null, expected [...]`) |
| `outside_scope` dropped from `TREATMENTS` | `src/engines/vat.ts` | Check 2 (`buckets reduced\|12, oracle reduced\|12,outside_scope\|0`) |
| Every PTD converted at the 2026-11-23 fixing | `src/modules/documents/payments.ts` (`issuePaymentTaxDocument`) | Check 4 (`PTD ... (received 2026-11-18): fx [...2026-11-23...], expected [...2026-11-18...]`) |
| `MAX_NUMBER_LENGTH` raised to 21 | `src/engines/numbering.ts` | Checks 3b (oracle disagrees with `too_long`; boundary table) |
| `parsePattern` rejects every pattern | `src/engines/numbering.ts` | Checks 3a and 3b (fail at once: `engine rejects "N"`) |
| Old D8 rule restored: compose stores round2(supply VAT x FI rate) - PTDs' stored CZK VAT | `src/modules/documents/compose.ts` (totals step, file from `056f9fe`) | Check 4 D8 test (`vatCzk 56980.96, want round2(2335.02 x 24.459) = 57112.25`) and document-equals-report test (`stored vatCzk 56980.96, VAT report 57112.25`); the `final.test.ts` regression |
| VAT report adds advance deductions instead of netting them | `src/modules/reports/compute.ts` (`taxableBucketsCzk`) | Check 4 report test (`VAT report standard\|21: 190279.77, want ... = 57112.25`) |
| `splitAdvance` leftovers ignore the remainders | `src/engines/vat.ts` (`splitAdvance`) | Check 4 split oracle (`PTD ... standard\|21: gross/vat/base 24062.47/..., oracle 24062.48/...`) |
| `netDeductions` keeps the first input's stored `vatCzk` instead of converting the net VAT (breaks the document and the report alike) | `src/engines/vat.ts` (`netDeductions`) | Check 4 D8 test (`vatCzk 123696.01, want ... = 57112.25`) and report test (`VAT report standard\|21: 190411.06`); the document-equals-report test also fails here (123696.01 vs 190411.06) |
| `taxableBucketsCzk` reconverts the net VAT instead of netting CZK VAT | `src/modules/reports/compute.ts` | Check 4 document-equals-report test on a Credit Note (`seed=327502: Credit Note OD-2026-0002 standard\|21: ... stored vatCzk -61921.62, VAT report -61921.63`) |
| `reportFigures` keeps the PTDs' stored CZK VAT on the deductions | `src/modules/documents/reports.ts` | Check 4 revenue test (`seed=58256: revenue standard\|21: full-supply vatCzk 123827.3, want 123696.01 +- 0.01`); the `final.test.ts` regression |

## When a check fails

Read the message. It names the seed, the document or input, the bucket, and the engine value next to the expected value.

- **Real bug**: the oracle states the rule from the file header (`vat.ts` rules 1-8, the `numbering.ts` grammar, D8 in `final.ts`, D6/D7 in `credit.ts`/`corrections.ts`) or from Filip's decisions, and the engine differs. Do not change the oracle to match. Report the counterexample in the code's words (inputs, expected vs actual, file:line), and fix product code only if that is your task.
- **Drift (intended change)**: the change deliberately alters a rule, for example a new rounding mode, a new token, a new VAT treatment or a second rate-table entry. Update the oracle to the new rule in the same change, cite the rule's new wording in the commit, and rerun the able-to-fail gate for that check.
- **Harness drift**: the chain test fails before its assertions (`chain failed: <cause>`). First read the cause: a service that refuses a valid chain (an `Invalid`, `Conflict` or defect on an issue, payment, Final Invoice or correction) is a product regression. It is harness drift only when a service signature, fixture or seam changed (`DocumentPayments`, `scenario`, `invoiceInput`). Then fix the test harness.

## Updating

1. Change the oracle or generator only for an intended rule change (see Drift), and say which rule it now follows.
2. Run the command above until it is green, then repeat the able-to-fail break for the check you changed. It must fail on the break and pass after `git checkout`.
3. Update the bounds, covered files and symbols here, and the matching entries in `formal/manifest.json`. Run `bun run verify:formal --check-digests`.
4. Move the sync commit forward only after you confirm that the checks describe the covered code at the new commit. For gaps left by earlier changes, use `/maintain-formal-verification-skill`.
