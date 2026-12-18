/**
 * Narrow cross-module seams owned by `bankMovements`:
 * - `BankMovementPaymentsLive`: called by `Payments.remove` (S4 lock order) to reopen the
 *   linked Bank Movement when a Payment is soft-deleted.
 * - `BankMailFeedRevokerLive`: called by `Workspaces.removeBankAccount` to disable the feed
 *   when its Bank Account is archived.
 * - `BankMailTokensFake`: deterministic test implementation of `@kvitbit/domain/ports`
 *   `BankMailTokens`.
 */

import {
  type BankMailFeedId,
  BankMailToken,
  type BankMovementId,
  type Caller,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { BankMailTokens } from "@kvitbit/domain/ports";
import * as BigDecimal from "effect/BigDecimal";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { appendAudit } from "../../shared/audit";
import { sha256Hex } from "../../shared/hash";
import { IdGenerator } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { BankMovementPayments } from "../payments/ports";
import { BankMailFeedRevoker } from "../workspaces/ports";
import { BankMovementsRepo } from "./repo";

const ZERO = BigDecimal.fromBigInt(0n);

const computeNextAllocated = (
  current: BigDecimal.BigDecimal,
  removed: BigDecimal.BigDecimal,
): BigDecimal.BigDecimal => {
  const diff = current.pipe(BigDecimal.subtract(removed), BigDecimal.normalize);
  return BigDecimal.isPositive(diff) ? diff : ZERO;
};

/** Reopens a Bank Movement inside `Payments.remove`'s transaction (S4: movement already locked). */
export const BankMovementPaymentsLive: Layer.Layer<
  BankMovementPayments,
  never,
  BankMovementsRepo | CoreStore | IdGenerator
> = Layer.effect(
  BankMovementPayments,
  Effect.gen(function* () {
    const repo = yield* BankMovementsRepo;
    const buildContext = yield* Effect.context<CoreStore | IdGenerator>();
    const context = Context.pick(CoreStore, IdGenerator)(buildContext);
    return BankMovementPayments.of({
      lock: Effect.fn("BankMovementPayments.lock")((workspaceId, movementId) =>
        repo.lock(workspaceId, movementId).pipe(
          Effect.asVoid,
          Effect.catchTag("NotFound", () => Effect.void),
        ),
      ),
      onPaymentRemoved: Effect.fn("BankMovementPayments.onPaymentRemoved")(function* (
        caller: Caller,
        workspaceId: WorkspaceId,
        movementId: BankMovementId,
        removedAmount: BigDecimal.BigDecimal,
      ) {
        const row = yield* repo
          .lock(workspaceId, movementId)
          .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
        if (row === null) return;
        const nextAllocated = computeNextAllocated(row.allocatedAmount, removedAmount);
        const nextStatus = BigDecimal.isPositive(nextAllocated) ? "partially_matched" : "unmatched";
        const nowInstant = yield* DateTime.now;
        const now = DateTime.formatIso(nowInstant);
        const updated = yield* repo
          .update(
            {
              ...row,
              allocatedAmount: nextAllocated,
              ignoredAmount: ZERO,
              ignoreReason: null,
              status: nextStatus,
              reviewReason: "manual_reopen",
              updatedAt: now,
            },
            row.revision,
          )
          .pipe(
            Effect.catchTags({
              NotFound: Effect.die,
              Conflict: Effect.die,
              UniqueViolation: Effect.die,
            }),
          );
        const callSite = yield* Effect.context<never>();
        yield* appendAudit(caller, {
          workspaceId,
          subject: { entity: "BankMovement", id: movementId },
          action: "bankMovement.reopenedByPaymentRemoval",
          revision: updated.revision,
          changes: [
            {
              path: "allocatedAmount",
              before: row.allocatedAmount.pipe(BigDecimal.normalize, BigDecimal.format),
              after: BigDecimal.format(nextAllocated),
            },
            { path: "status", before: row.status, after: updated.status },
          ],
          reason: null,
        }).pipe(Effect.provideContext(Context.merge(context, callSite)));
      }),
    });
  }),
);

/** Disables a Bank Account's Bank Mail Feed when the account is archived. */
export const BankMailFeedRevokerLive: Layer.Layer<BankMailFeedRevoker, never, BankMovementsRepo> =
  BankMovementsRepo.pipe(
    Effect.map((repo) =>
      BankMailFeedRevoker.of({
        disableForBankAccount: Effect.fn("BankMailFeedRevoker.disableForBankAccount")(
          function* (workspaceId, bankAccountId) {
            const found = yield* repo.findFeedByAccount(workspaceId, bankAccountId);
            if (Option.isNone(found)) return;
            const locked = yield* repo
              .lockFeed(workspaceId, found.value.id)
              .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
            if (locked === null || !locked.enabled) return;
            const nowInstant = yield* DateTime.now;
            const now = DateTime.formatIso(nowInstant);
            yield* repo
              .updateFeed({ ...locked, enabled: false, updatedAt: now }, locked.revision)
              .pipe(
                Effect.catchTags({
                  NotFound: Effect.die,
                  Conflict: Effect.die,
                  UniqueViolation: Effect.die,
                }),
              );
          },
        ),
      }),
    ),
    Layer.effect(BankMailFeedRevoker),
  );

const BASE36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

const tokenFromHex = (hex: string): BankMailToken => {
  let out = "";
  for (let i = 0; i < 32; i++) {
    const start = (i * 2) % hex.length;
    const byte = Number.parseInt(Str.slice(start, start + 2)(hex), 16);
    out += BASE36_ALPHABET[byte % BASE36_ALPHABET.length];
  }
  return BankMailToken.make(out);
};

/** Deterministic in-memory `BankMailTokens` for unit and integration tests. */
export const BankMailTokensFake = (
  domain: string | null = "kvitbit.test",
): Layer.Layer<BankMailTokens> =>
  Layer.succeed(
    BankMailTokens,
    BankMailTokens.of({
      domain,
      derive: Effect.fn("BankMailTokens.derive")(function* (
        feedId: BankMailFeedId,
        tokenEpoch: number,
      ) {
        const seed = yield* sha256Hex(`kvitbit/bank-mail-token/v1:${feedId}:${tokenEpoch}`);
        const token = tokenFromHex(seed);
        const tokenHash = yield* sha256Hex(token);
        const resolvedDomain = domain ?? "unconfigured.invalid";
        return { token, address: `bank.${token}@${resolvedDomain}`, tokenHash };
      }),
      hash: Effect.fn("BankMailTokens.hash")((token: BankMailToken) => sha256Hex(token)),
    }),
  );
