/**
 * Replays BankMovements.tla traces on the real core (`TestCore`: BankMovementsLive,
 * PaymentsLive, DocumentsLive, ExpensesLive, WorkspacesLive over the in-memory CoreStore).
 *
 * Each test replays a model trace covering one or more invariants:
 * FingerprintUnique, NoOverAllocation, AllocationLedgerMatchesPayments, IgnoredNeverAllocated,
 * DirectionMatchesTarget, P3BlockRespected, RotatedTokenRejected, StatusMatchesTotals,
 * and FeedArchiveMonotone.
 */

import { describe, expect, test } from "bun:test";
import { ok, strictEqual } from "node:assert/strict";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { TestCore, type TestCoreServices } from "../../packages/core/src/testing/index";
import type {
  BankMailWebhookEnvelope,
  BankMovementId,
  BankMovementView,
  CoreError,
  DocumentId,
  ExpenseId,
  MemberCaller,
} from "../../packages/domain/src/contract";
import {
  BankAccountId,
  BankAccountInput,
  BankMailToken,
  BankMovements,
  Caller,
  ContactId,
  Contacts,
  CurrencyCode,
  Documents,
  ExpenseId as ExpenseIdSchema,
  Expenses,
  IsoDate,
  MoneyMath,
  Payments,
  UserId,
  Workspaces,
} from "../../packages/domain/src/contract";

const TEST_NOW = Date.UTC(2026, 10, 23, 9, 0, 0);
const TODAY = IsoDate.make("2026-11-23");
const CZK = CurrencyCode.make("CZK");
const ZERO = BigDecimal.fromBigInt(0n);
const dec = (s: string) => BigDecimal.fromStringUnsafe(s);
const fmt = (d: BigDecimal.BigDecimal) => d.pipe(BigDecimal.normalize, BigDecimal.format);

const accountCaller = Caller.account({
  userId: UserId.make("01900000-0000-7000-8000-00000000b001"),
  email: "owner@example.cz",
  locale: "cs",
  channel: "web",
});

const IdView = Schema.Struct({ id: Schema.String });
const decodeId = Schema.decodeUnknownEffect(IdView);

const AccountRowView = Schema.Struct({
  id: BankAccountId,
  revision: Schema.Finite,
});
const WorkspaceAccountsView = Schema.Struct({
  bankAccounts: Schema.Array(AccountRowView),
});
const decodeAccounts = Schema.decodeUnknownEffect(WorkspaceAccountsView);

const tokenFromAddress = (address: string | null): BankMailToken => {
  const local = Str.split(address ?? "", "@")[0] ?? "";
  return BankMailToken.make(Str.slice(5)(local));
};

const makeFioEnvelope = (opts: {
  readonly token: BankMailToken;
  readonly direction: "in" | "out";
  readonly amount: string;
  readonly idPokynu: string;
}): BankMailWebhookEnvelope => {
  const verb = opts.direction === "in" ? "zvýšil" : "snížil";
  const movType = opts.direction === "in" ? "Bezhotovostní příjem" : "Bezhotovostní platba";
  const lines = [
    "Dobrý den,",
    "",
    `zůstatek účtu 2000000001 se 23.11.2026 v 10:00 ${verb} o ${opts.amount} CZK.`,
    "",
    "Další parametry",
    `Typ pohybu: ${movType}`,
    "Protistrana: 9876543211/2010 (Replay Counterparty s.r.o.)",
    `ID pokynu: ${opts.idPokynu}`,
    "",
    "Aktuální zůstatek: 50 000,00 CZK",
    "",
    "Fio banka",
  ];
  return {
    version: 1,
    token: opts.token,
    receivedAt: "2026-11-23T10:00:00.000Z",
    remoteIp: "194.228.41.10",
    heloDomain: "mail.fio.cz",
    mailFrom: "automat@fio.cz",
    messageId: `<replay-${opts.idPokynu}@fio.cz>`,
    fromAddress: "automat@fio.cz",
    subject: opts.direction === "in" ? "Fio banka - příjem na účtu" : "Fio banka - výdaj na účtu",
    date: "Mon, 23 Nov 2026 10:00:00 +0100",
    textBody: EffectArray.join(lines, "\n"),
    htmlBody: null,
    auth: {
      spf: { status: "pass", domain: "fio.cz" },
      dkim: [{ domain: "fio.cz", selector: "fio", status: "pass" }],
      headerFromDomain: "fio.cz",
    },
  };
};

interface Seed {
  readonly owner: MemberCaller;
  readonly bankAccountId: BankAccountId;
  readonly bankAccountRevision: number;
  readonly tokenEpoch1: BankMailToken;
  readonly proformaId: DocumentId;
  readonly invoiceId: DocumentId;
  readonly expenseId: ExpenseId;
}

/** Asserts StatusMatchesTotals, NoOverAllocation, AllocationLedgerMatchesPayments, and IgnoredNeverAllocated. */
const assertMovementInvariants = (m: BankMovementView): void => {
  const allocated = m.allocatedAmount.amount;
  const ignored = m.ignoredAmount.amount;
  const total = m.amount.amount;
  const sum = BigDecimal.sum(allocated, ignored);

  // NoOverAllocation
  ok(BigDecimal.isLessThanOrEqualTo(sum, total), "NoOverAllocation");

  // AllocationLedgerMatchesPayments
  let linkedSum = ZERO;
  for (const a of m.allocations) {
    linkedSum = BigDecimal.sum(linkedSum, a.amount.amount);
  }
  strictEqual(fmt(allocated), fmt(linkedSum), "AllocationLedgerMatchesPayments");

  // IgnoredNeverAllocated
  if (m.status === "ignored") {
    strictEqual(fmt(allocated), "0", "IgnoredNeverAllocated");
  }

  // StatusMatchesTotals
  if (m.status === "unmatched") {
    strictEqual(fmt(allocated), "0");
    strictEqual(fmt(ignored), "0");
  } else if (m.status === "partially_matched") {
    ok(BigDecimal.isPositive(allocated));
    ok(BigDecimal.isLessThan(sum, total));
  } else if (m.status === "matched") {
    ok(BigDecimal.isPositive(allocated));
    strictEqual(fmt(sum), fmt(total));
  } else {
    strictEqual(fmt(allocated), "0");
    strictEqual(fmt(ignored), fmt(total));
  }
};

const runReplay = <A>(
  body: (seed: Seed) => Effect.Effect<A, CoreError, TestCoreServices>,
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(TEST_NOW);
      const ws = yield* Workspaces;
      const contacts = yield* Contacts;
      const docs = yield* Documents;
      const expenses = yield* Expenses;
      const bm = yield* BankMovements;

      const owner = yield* ws.create(accountCaller, {
        name: "Replay s.r.o.",
        ico: "27082440",
        taxRegime: "vat_payer",
      });
      yield* ws.saveBankAccount(
        owner,
        BankAccountInput.make({
          iban: "CZ6508000000192000145399",
          currency: CurrencyCode.make("CZK"),
        }),
      );
      const current = yield* ws.current(owner);
      const decoded = yield* decodeAccounts(current).pipe(Effect.orDie);
      const primary = decoded.bankAccounts[0];
      if (primary === undefined) return yield* Effect.die(new Error("no bank account"));

      const feed = yield* bm.updateFeed(owner, primary.id, { enabled: true });
      const tokenEpoch1 = tokenFromAddress(feed.address);

      const customerView = yield* contacts.save(owner, {
        name: "Customer a.s.",
        ico: "25596641",
        dic: "CZ25596641",
        address: { city: "Brno", country: "CZ" },
        roles: ["customer"],
      });
      const customerIdRow = yield* decodeId(customerView).pipe(Effect.orDie);
      const customer = ContactId.make(customerIdRow.id);

      const supplierView = yield* contacts.save(owner, {
        name: "Supplier s.r.o.",
        ico: "27074358",
        dic: "CZ27074358",
        address: { city: "Praha", country: "CZ" },
        roles: ["supplier"],
      });
      const supplierIdRow = yield* decodeId(supplierView).pipe(Effect.orDie);
      const supplier = ContactId.make(supplierIdRow.id);

      // doc1: Proforma (1000 + 21% = 1210 CZK; payment auto-issues PTD -> P3 block)
      const proforma = yield* docs.issue(owner, {
        input: {
          kind: "proforma",
          contact: customer,
          issuedOn: TODAY,
          due: { inDays: 14 },
          lines: [{ description: "Deposit", quantity: dec("1"), unitPrice: dec("1000") }],
        },
      });
      // doc2: Invoice (2000 + 21% = 2420 CZK)
      const invoice = yield* docs.issue(owner, {
        input: {
          kind: "invoice",
          contact: customer,
          issuedOn: TODAY,
          due: { inDays: 14 },
          lines: [{ description: "Work", quantity: dec("2"), unitPrice: dec("1000") }],
        },
      });
      // exp1: Expense (2000 CZK)
      const expenseView = yield* expenses.record(owner, {
        supplier: { contact: supplier },
        supplierDocumentNumber: "EXP-2026-1",
        issuedOn: TODAY,
        taxableSupplyOn: TODAY,
        dueOn: IsoDate.make("2026-12-07"),
        currency: CurrencyCode.make("CZK"),
        total: dec("2000.00"),
        vat: [{ treatment: "standard", base: dec("1652.89"), vat: dec("347.11") }],
        category: "software",
        tags: [],
      });
      const expenseIdRow = yield* decodeId(expenseView).pipe(Effect.orDie);
      const expenseId = ExpenseIdSchema.make(expenseIdRow.id);

      return yield* body({
        owner,
        bankAccountId: primary.id,
        bankAccountRevision: primary.revision,
        tokenEpoch1,
        proformaId: proforma.id,
        invoiceId: invoice.id,
        expenseId,
      });
    }).pipe(
      Effect.provide(
        Layer.merge(
          TestCore({
            registry: {
              "27082440": {
                name: "Replay s.r.o.",
                address: { street: "Dlouhá 1", city: "Praha", postalCode: "11000", country: "CZ" },
                dic: "CZ27082440",
                legalForm: "s.r.o.",
                registerEntry: "C 12345",
                terminatedOn: null,
              },
            },
          }),
          TestClock.layer(),
        ),
      ),
    ),
  );

const mustFirstId = (ids: ReadonlyArray<BankMovementId>): Effect.Effect<BankMovementId> => {
  const first = ids[0];
  return first === undefined
    ? Effect.die(new Error("expected movement id"))
    : Effect.succeed(first);
};

describe("BankMovements.tla traces on real core", () => {
  test("FingerprintUnique: repeat IngestEmail(fp_in, 1) deduplicates to a single movement", async () => {
    const out = await runReplay((seed) =>
      Effect.gen(function* () {
        const bm = yield* BankMovements;
        const env = makeFioEnvelope({
          token: seed.tokenEpoch1,
          direction: "in",
          amount: "2000,00",
          idPokynu: "FP-1",
        });
        const first = yield* bm.ingestEmail(env);
        const second = yield* bm.ingestEmail(env);
        const page = yield* bm.list(seed.owner);
        const firstId = yield* mustFirstId(first.movementIds);
        const mov = yield* bm.get(seed.owner, firstId);
        return { first, second, count: page.items.length, mov };
      }),
    );
    expect(out.first.outcome).toBe("processed");
    expect(out.second.outcome).toBe("duplicate");
    expect(out.count).toBe(1);
    assertMovementInvariants(out.mov);
  });

  test("NoOverAllocation & StatusMatchesTotals: partial allocate, over-allocation rejected, exact remainder completes", async () => {
    const out = await runReplay((seed) =>
      Effect.gen(function* () {
        const bm = yield* BankMovements;
        const ing = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: seed.tokenEpoch1,
            direction: "in",
            amount: "2000,00",
            idPokynu: "ALLOC-1",
          }),
        );
        const id = yield* mustFirstId(ing.movementIds);
        const m0 = yield* bm.get(seed.owner, id);
        const m1 = yield* bm.allocate(seed.owner, id, {
          allocations: [
            { target: { document: seed.invoiceId }, amount: MoneyMath.make(dec("1200"), CZK) },
          ],
          expectedRevision: m0.revision,
        });
        const overExit = yield* Effect.exit(
          bm.allocate(seed.owner, id, {
            allocations: [
              { target: { document: seed.invoiceId }, amount: MoneyMath.make(dec("900"), CZK) },
            ],
            expectedRevision: m1.revision,
          }),
        );
        const m2 = yield* bm.allocate(seed.owner, id, {
          allocations: [
            { target: { document: seed.invoiceId }, amount: MoneyMath.make(dec("800"), CZK) },
          ],
          expectedRevision: m1.revision,
        });
        return { m0, m1, overExit, m2 };
      }),
    );
    assertMovementInvariants(out.m0);
    assertMovementInvariants(out.m1);
    expect(out.m1.status).toBe("partially_matched");
    expect(Exit.isFailure(out.overExit)).toBe(true);
    assertMovementInvariants(out.m2);
    expect(out.m2.status).toBe("matched");
  });

  test("AllocationLedgerMatchesPayments: Allocate -> IgnoreRemainder -> Reopen -> RemovePayment reopens movement", async () => {
    const out = await runReplay((seed) =>
      Effect.gen(function* () {
        const bm = yield* BankMovements;
        const payments = yield* Payments;
        const ing = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: seed.tokenEpoch1,
            direction: "in",
            amount: "2000,00",
            idPokynu: "REOPEN-1",
          }),
        );
        const id = yield* mustFirstId(ing.movementIds);
        const m0 = yield* bm.get(seed.owner, id);
        const m1 = yield* bm.allocate(seed.owner, id, {
          allocations: [
            { target: { document: seed.invoiceId }, amount: MoneyMath.make(dec("1000"), CZK) },
          ],
          expectedRevision: m0.revision,
        });
        const m2 = yield* bm.ignoreRemainder(seed.owner, id, {
          reason: "fee",
          expectedRevision: m1.revision,
        });
        const m3 = yield* bm.reopen(seed.owner, id, { expectedRevision: m2.revision });
        const alloc = m3.allocations[0];
        if (alloc === undefined) return yield* Effect.die(new Error("expected allocation"));
        yield* payments.remove(seed.owner, alloc.paymentId, "reopen test");
        const m4 = yield* bm.get(seed.owner, id);
        return { m1, m2, m3, m4 };
      }),
    );
    assertMovementInvariants(out.m1);
    assertMovementInvariants(out.m2);
    expect(out.m2.status).toBe("matched");
    assertMovementInvariants(out.m3);
    expect(out.m3.status).toBe("partially_matched");
    assertMovementInvariants(out.m4);
    expect(out.m4.status).toBe("unmatched");
  });

  test("IgnoredNeverAllocated: Ignore rejected while allocated, succeeds after RemovePayment", async () => {
    const out = await runReplay((seed) =>
      Effect.gen(function* () {
        const bm = yield* BankMovements;
        const payments = yield* Payments;
        const ing = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: seed.tokenEpoch1,
            direction: "in",
            amount: "2000,00",
            idPokynu: "IGN-1",
          }),
        );
        const id = yield* mustFirstId(ing.movementIds);
        const m0 = yield* bm.get(seed.owner, id);
        const m1 = yield* bm.allocate(seed.owner, id, {
          allocations: [
            { target: { document: seed.invoiceId }, amount: MoneyMath.make(dec("1000"), CZK) },
          ],
          expectedRevision: m0.revision,
        });
        const badIgnore = yield* Effect.exit(
          bm.ignore(seed.owner, id, { reason: "invalid", expectedRevision: m1.revision }),
        );
        const alloc = m1.allocations[0];
        if (alloc === undefined) return yield* Effect.die(new Error("expected allocation"));
        yield* payments.remove(seed.owner, alloc.paymentId, "unallocate");
        const m2 = yield* bm.get(seed.owner, id);
        const m3 = yield* bm.ignore(seed.owner, id, {
          reason: "internal transfer",
          expectedRevision: m2.revision,
        });
        return { badIgnore, m2, m3 };
      }),
    );
    expect(Exit.isFailure(out.badIgnore)).toBe(true);
    assertMovementInvariants(out.m2);
    assertMovementInvariants(out.m3);
    expect(out.m3.status).toBe("ignored");
  });

  test("DirectionMatchesTarget: incoming rejects Expense, outgoing rejects Document and accepts Expense", async () => {
    const out = await runReplay((seed) =>
      Effect.gen(function* () {
        const bm = yield* BankMovements;
        const inIng = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: seed.tokenEpoch1,
            direction: "in",
            amount: "500,00",
            idPokynu: "DIR-IN",
          }),
        );
        const inId = yield* mustFirstId(inIng.movementIds);
        const inMov = yield* bm.get(seed.owner, inId);
        const inToExp = yield* Effect.exit(
          bm.allocate(seed.owner, inId, {
            allocations: [
              { target: { expense: seed.expenseId }, amount: MoneyMath.make(dec("500"), CZK) },
            ],
            expectedRevision: inMov.revision,
          }),
        );

        const outIng = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: seed.tokenEpoch1,
            direction: "out",
            amount: "500,00",
            idPokynu: "DIR-OUT",
          }),
        );
        const outId = yield* mustFirstId(outIng.movementIds);
        const outMov = yield* bm.get(seed.owner, outId);
        const outToDoc = yield* Effect.exit(
          bm.allocate(seed.owner, outId, {
            allocations: [
              { target: { document: seed.invoiceId }, amount: MoneyMath.make(dec("500"), CZK) },
            ],
            expectedRevision: outMov.revision,
          }),
        );
        const outToExp = yield* bm.allocate(seed.owner, outId, {
          allocations: [
            { target: { expense: seed.expenseId }, amount: MoneyMath.make(dec("500"), CZK) },
          ],
          expectedRevision: outMov.revision,
        });
        return { inToExp, outToDoc, outToExp };
      }),
    );
    expect(Exit.isFailure(out.inToExp)).toBe(true);
    expect(Exit.isFailure(out.outToDoc)).toBe(true);
    assertMovementInvariants(out.outToExp);
    expect(out.outToExp.status).toBe("matched");
  });

  test("P3BlockRespected: Proforma payment removal blocked by live PTD keeps Bank Movement matched", async () => {
    const out = await runReplay((seed) =>
      Effect.gen(function* () {
        const bm = yield* BankMovements;
        const payments = yield* Payments;
        const ing = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: seed.tokenEpoch1,
            direction: "in",
            amount: "1210,00",
            idPokynu: "P3-1",
          }),
        );
        const id = yield* mustFirstId(ing.movementIds);
        const m0 = yield* bm.get(seed.owner, id);
        const m1 = yield* bm.allocate(seed.owner, id, {
          allocations: [
            { target: { document: seed.proformaId }, amount: MoneyMath.make(dec("1210"), CZK) },
          ],
          expectedRevision: m0.revision,
        });
        const alloc = m1.allocations[0];
        if (alloc === undefined) return yield* Effect.die(new Error("expected allocation"));
        const removeExit = yield* Effect.exit(
          payments.remove(seed.owner, alloc.paymentId, "p3 check"),
        );
        const m2 = yield* bm.get(seed.owner, id);
        return { m1, removeExit, m2 };
      }),
    );
    assertMovementInvariants(out.m1);
    expect(out.m1.allocations[0]?.taxDocumentId).not.toBeNull();
    expect(Exit.isFailure(out.removeExit)).toBe(true);
    assertMovementInvariants(out.m2);
    expect(out.m2.status).toBe("matched");
  });

  test("RotatedTokenRejected & FeedArchiveMonotone: RotateFeed invalidates epoch 1, Archive disables feed", async () => {
    const out = await runReplay((seed) =>
      Effect.gen(function* () {
        const bm = yield* BankMovements;
        const ws = yield* Workspaces;
        const rotated = yield* bm.rotateFeed(seed.owner, seed.bankAccountId);
        const tokenEpoch2 = tokenFromAddress(rotated.address);

        const oldEpochRes = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: seed.tokenEpoch1,
            direction: "in",
            amount: "100,00",
            idPokynu: "ROT-OLD",
          }),
        );
        const newEpochRes = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: tokenEpoch2,
            direction: "in",
            amount: "100,00",
            idPokynu: "ROT-NEW",
          }),
        );

        // Archive bank account via replacement
        const wsBefore = yield* ws.current(seed.owner);
        const beforeArchive = yield* decodeAccounts(wsBefore).pipe(Effect.orDie);
        yield* ws.saveBankAccount(
          seed.owner,
          BankAccountInput.make({
            iban: "CZ6508000000192000145399",
            currency: CurrencyCode.make("CZK"),
          }),
        );
        const wsAfter = yield* ws.current(seed.owner);
        const afterSave = yield* decodeAccounts(wsAfter).pipe(Effect.orDie);
        const replacement = EffectArray.findFirst(
          afterSave.bankAccounts,
          (b) => !EffectArray.some(beforeArchive.bankAccounts, (a) => a.id === b.id),
        );
        if (Option.isNone(replacement)) return yield* Effect.die(new Error("no replacement"));
        yield* ws.removeBankAccount(
          seed.owner,
          seed.bankAccountId,
          replacement.value.id,
          seed.bankAccountRevision,
        );

        const afterArchiveRes = yield* bm.ingestEmail(
          makeFioEnvelope({
            token: tokenEpoch2,
            direction: "in",
            amount: "200,00",
            idPokynu: "ROT-ARCHIVED",
          }),
        );
        const feedAfter = yield* bm.getFeed(seed.owner, seed.bankAccountId);
        return { rotated, oldEpochRes, newEpochRes, afterArchiveRes, feedAfter };
      }),
    );
    expect(out.rotated.tokenEpoch).toBe(2);
    expect(out.oldEpochRes.outcome).toBe("unknown_token");
    expect(out.newEpochRes.outcome).toBe("processed");
    expect(out.feedAfter.enabled).toBe(false);
    expect(out.afterArchiveRes.outcome).toBe("feed_disabled");
  });
});
