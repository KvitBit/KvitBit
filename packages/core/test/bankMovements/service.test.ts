import { describe, expect, test } from "bun:test";
import {
  BankAccountId,
  BankAccountInput,
  BankMailToken,
  type BankMailWebhookEnvelope,
  BankMovements,
  CurrencyCode,
  Documents,
  ExpenseId,
  Expenses,
  IsoDate,
  MoneyMath,
  Payments,
  RequestKey,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { evaluateInboundAuth, isKnownBankAuthDomain } from "../../src/modules/bankMovements/auth";
import { renderPush } from "../../src/modules/notifications/render";
import { NotificationsRepo } from "../../src/modules/notifications/repo";
import {
  docId,
  expenseFields,
  expenseInput,
  inWorkspace,
  issueInvoice,
  payDocument,
} from "../e2e/payments-flow-fixtures";
import { TestCaller } from "../helpers/callerContext";

const ok = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (exit._tag === "Failure") {
    throw new Error(`Expected flow to succeed:\n${Cause.pretty(exit.cause)}`);
  }
  return exit.value;
};

const CZK = CurrencyCode.make("CZK");
const FEED_ADDRESS_RE = /^bank\.[a-z0-9]{32}@kvitbit\.test$/;
const dec = (s: string) => BigDecimal.fromStringUnsafe(s);

const mustFirst = <T>(items: ReadonlyArray<T>, label: string): Effect.Effect<T> => {
  const first = items[0];
  return first === undefined ? Effect.die(new Error(`missing ${label}`)) : Effect.succeed(first);
};

const tokenFromAddress = (address: string): BankMailToken => {
  const local = Str.split(address, "@")[0] ?? "";
  return BankMailToken.make(Str.slice(5)(local));
};

const makeFioEnvelope = (opts: {
  readonly token: BankMailToken;
  readonly direction: "in" | "out";
  readonly amount: string;
  readonly vs?: string;
  readonly idPokynu: string;
  readonly date?: string;
  readonly message?: string;
  readonly dkimDomain?: string;
  readonly dkimStatus?: "pass" | "fail";
  readonly spfDomain?: string;
  readonly spfStatus?: "pass" | "fail" | "none";
  readonly fromAddress?: string;
}): BankMailWebhookEnvelope => {
  const d = opts.date ?? "23.11.2026";
  const verb = opts.direction === "in" ? "zvýšil" : "snížil";
  const movType = opts.direction === "in" ? "Bezhotovostní příjem" : "Bezhotovostní platba";
  const lines = [
    "Dobrý den,",
    "",
    `zůstatek účtu 2000000001 se ${d} v 10:00 ${verb} o ${opts.amount} CZK.`,
    "",
    "Další parametry",
    `Typ pohybu: ${movType}`,
    "Protistrana: 9876543211/2010 (Acme Czech s.r.o.)",
    `ID pokynu: ${opts.idPokynu}`,
    ...(opts.vs === undefined ? [] : [`Variabilní symbol: ${opts.vs}`]),
    ...(opts.message === undefined ? [] : [`Zpráva pro příjemce: ${opts.message}`]),
    "",
    "Aktuální zůstatek: 90 000,00 CZK",
    "",
    "Fio banka",
  ];
  return {
    version: 1,
    token: opts.token,
    receivedAt: "2026-11-23T10:00:00.000Z",
    remoteIp: "194.228.41.10",
    heloDomain: "mail.fio.cz",
    mailFrom: opts.fromAddress ?? "automat@fio.cz",
    messageId: `<fio-${opts.idPokynu}@fio.cz>`,
    fromAddress: opts.fromAddress ?? "automat@fio.cz",
    subject: opts.direction === "in" ? "Fio banka - příjem na účtu" : "Fio banka - výdaj na účtu",
    date: "Mon, 23 Nov 2026 10:00:00 +0100",
    textBody: EffectArray.join(lines, "\n"),
    htmlBody: null,
    auth: {
      spf: {
        status: opts.spfStatus ?? "pass",
        domain: opts.spfDomain ?? "fio.cz",
      },
      dkim: [
        {
          domain: opts.dkimDomain ?? "fio.cz",
          selector: "fio",
          status: opts.dkimStatus ?? "pass",
        },
      ],
      headerFromDomain: opts.dkimDomain ?? "fio.cz",
    },
  };
};

const BankAccountRowView = Schema.Struct({
  id: BankAccountId,
  revision: Schema.Finite,
});
const WorkspaceAccountsView = Schema.Struct({
  bankAccounts: Schema.Array(BankAccountRowView),
});
const decodeWorkspaceAccounts = Schema.decodeUnknownEffect(WorkspaceAccountsView);

const workspaceBankAccounts = Effect.gen(function* () {
  const caller = yield* TestCaller;
  const ws = yield* Workspaces;
  const current = yield* ws.current(caller);
  const decoded = yield* decodeWorkspaceAccounts(current).pipe(Effect.orDie);
  return decoded.bankAccounts;
});

const firstBankAccountId = Effect.gen(function* () {
  const accounts = yield* workspaceBankAccounts;
  const first = accounts[0];
  if (first === undefined) return yield* Effect.die(new Error("no bank account"));
  return first.id;
});

describe("BankMovements core integration", () => {
  test("feed lifecycle: enable, derive dot-prefixed address, rotate invalidates old token, archive disables feed", async () => {
    const res = ok(
      await inWorkspace(() =>
        Effect.gen(function* () {
          const caller = yield* TestCaller;
          const bm = yield* BankMovements;
          const ws = yield* Workspaces;
          const bankAccountId = yield* firstBankAccountId;

          const initial = yield* bm.getFeed(caller, bankAccountId);
          const enabled = yield* bm.updateFeed(caller, bankAccountId, { enabled: true });
          const oldToken = tokenFromAddress(enabled.address ?? "");

          const rotated = yield* bm.rotateFeed(caller, bankAccountId);
          const newToken = tokenFromAddress(rotated.address ?? "");

          const oldRejected = yield* bm.ingestEmail(
            makeFioEnvelope({
              token: oldToken,
              direction: "in",
              amount: "500,00",
              idPokynu: "1001",
            }),
          );

          // Add second CZK bank account so we can archive the first one cleanly.
          const accountsBefore = yield* workspaceBankAccounts;
          const rev = accountsBefore[0]?.revision ?? 1;
          yield* ws.saveBankAccount(
            caller,
            BankAccountInput.make({
              name: "Second CZK",
              currency: CurrencyCode.make("CZK"),
              iban: "CZ6508000000192000145399",
            }),
          );
          const accountsAfter = yield* workspaceBankAccounts;
          const replacement = EffectArray.findFirst(
            accountsAfter,
            (b) => !EffectArray.some(accountsBefore, (a) => a.id === b.id),
          );
          if (Option.isNone(replacement)) return yield* Effect.die(new Error("no replacement"));
          yield* ws.removeBankAccount(caller, bankAccountId, replacement.value.id, rev);

          const afterArchive = yield* bm.getFeed(caller, bankAccountId);
          const disabledIngest = yield* bm.ingestEmail(
            makeFioEnvelope({
              token: newToken,
              direction: "in",
              amount: "500,00",
              idPokynu: "1002",
            }),
          );

          return {
            initial,
            enabled,
            rotated,
            oldToken,
            newToken,
            oldRejected,
            afterArchive,
            disabledIngest,
          };
        }),
      ),
    );

    expect(res.initial.enabled).toBe(false);
    expect(res.initial.address).toBeNull();
    expect(res.enabled.enabled).toBe(true);
    expect(res.enabled.address).toMatch(FEED_ADDRESS_RE);
    expect(res.rotated.tokenEpoch).toBe(2);
    expect(res.newToken).not.toBe(res.oldToken);
    expect(res.oldRejected.outcome).toBe("unknown_token");
    expect(res.afterArchive.enabled).toBe(false);
    expect(res.disabledIngest.outcome).toBe("feed_disabled");
  });

  test("auth policy: rejects unauthenticated mail, allows forwarded mail + Gmail confirm when allowForwarded=true", async () => {
    const res = ok(
      await inWorkspace(() =>
        Effect.gen(function* () {
          const caller = yield* TestCaller;
          const bm = yield* BankMovements;
          const bankAccountId = yield* firstBankAccountId;
          const feed = yield* bm.updateFeed(caller, bankAccountId, { enabled: true });
          const token = tokenFromAddress(feed.address ?? "");

          // Unauthenticated mail -> auth_rejected, logged in 14-day inbound log, no movement
          const badAuth = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "in",
              amount: "1200,00",
              idPokynu: "2001",
              dkimStatus: "fail",
              spfStatus: "fail",
            }),
          );

          // Enable forwarding + allowed sender
          yield* bm.updateFeed(caller, bankAccountId, {
            allowForwarded: true,
            allowedSenders: ["owner@example.com"],
          });

          // Gmail forwarding confirmation with approve + cancel links -> approve URL only!
          const confirm = yield* bm.ingestEmail({
            version: 1,
            token,
            receivedAt: "2026-11-23T10:05:00.000Z",
            remoteIp: "209.85.220.41",
            heloDomain: "mail-sor-f41.google.com",
            mailFrom: "forwarding-noreply@google.com",
            messageId: "<gmail-confirm-1@google.com>",
            fromAddress: "forwarding-noreply@google.com",
            subject: "Gmail Forwarding Confirmation - Receive Mail from owner@example.com",
            date: "Mon, 23 Nov 2026 10:05:00 +0100",
            textBody: EffectArray.join(
              [
                "owner@example.com has requested to automatically forward mail to your email address.",
                "Confirmation code: 482910482",
                "Please click the link below to confirm the request:",
                "https://mail-settings.google.com/mail/vf-%5Babc123%5D-xyz",
                "If you accidentally clicked the link, cancel here:",
                "https://mail-settings.google.com/mail/uf-%5Bcancel999%5D-zzz",
              ],
              "\n",
            ),
            htmlBody: null,
            auth: {
              spf: { status: "pass", domain: "google.com" },
              dkim: [{ domain: "google.com", selector: "20230601", status: "pass" }],
              headerFromDomain: "google.com",
            },
          });

          const logs = yield* bm.listInboundLogs(caller, bankAccountId);
          return { badAuth, confirm, logs };
        }),
      ),
    );

    expect(res.badAuth.outcome).toBe("auth_rejected");
    expect(res.badAuth.movementIds).toHaveLength(0);
    expect(res.confirm.outcome).toBe("forwarding_confirmation");
    expect(res.logs.items.length).toBe(2);
    const confirmLog = Option.getOrUndefined(
      EffectArray.findFirst(res.logs.items, (l) => l.outcome === "forwarding_confirmation"),
    );
    expect(confirmLog?.forwardingConfirmation?.requesterEmail).toBe("owner@example.com");
    expect(confirmLog?.forwardingConfirmation?.confirmationCode).toBe("482910482");
    expect(confirmLog?.forwardingConfirmation?.approveUrl).toContain("/mail/vf-");
    expect(confirmLog?.forwardingConfirmation?.approveUrl).not.toContain("/mail/uf-");
  });

  test("auto-match incoming Invoice, dedupe repeat email, outgoing Expense VS & supplierDocumentNumber fallback, and possible_duplicate guard", async () => {
    const res = ok(
      await inWorkspace(({ customer, supplier }) =>
        Effect.gen(function* () {
          const caller = yield* TestCaller;
          const bm = yield* BankMovements;
          const docs = yield* Documents;
          const expenses = yield* Expenses;
          const bankAccountId = yield* firstBankAccountId;
          const feed = yield* bm.updateFeed(caller, bankAccountId, { enabled: true });
          const token = tokenFromAddress(feed.address ?? "");

          // 1. Incoming invoice auto-match + dedupe
          const inv1 = yield* issueInvoice({ contact: customer });
          const inv1Vs = inv1.variableSymbol ?? "20260001";
          const inRes = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "in",
              amount: "2980,00",
              vs: inv1Vs,
              idPokynu: "3001",
            }),
          );
          const dupRes = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "in",
              amount: "2980,00",
              vs: inv1Vs,
              idPokynu: "3001",
            }),
          );
          const inv1After = yield* docs.get(caller, docId(inv1));

          // 2. Possible duplicate guard: manual payment within ±2d with exact amount -> queues for review
          const inv2 = yield* issueInvoice({ contact: customer });
          const inv2Vs = inv2.variableSymbol ?? "20260002";
          yield* payDocument({ document: docId(inv2), amount: "2980" });
          const dupGuardRes = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "in",
              amount: "2980,00",
              vs: inv2Vs,
              idPokynu: "3002",
              date: "24.11.2026",
            }),
          );
          const dupMovId = yield* mustFirst(dupGuardRes.movementIds, "dup movement");
          const dupMovement = yield* bm.get(caller, dupMovId);

          // 3. Outgoing Expense matched by explicit variableSymbol
          const exp1 = yield* expenses.record(caller, {
            ...expenseInput(supplier),
            supplierDocumentNumber: "FV-2026-999",
            variableSymbol: "20268888",
          });
          const exp1Id = ExpenseId.make(expenseFields(exp1).id);
          const outRes1 = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "out",
              amount: "121,00",
              vs: "0020268888",
              idPokynu: "3003",
            }),
          );
          const exp1View = yield* expenses.get(caller, exp1Id);
          const exp1After = expenseFields(exp1View);

          // 4. Outgoing Expense matched by supplierDocumentNumber digits fallback when variableSymbol is null
          const exp2 = yield* expenses.record(caller, {
            ...expenseInput(supplier),
            supplierDocumentNumber: "DOC-2026-7777",
          });
          const exp2Id = ExpenseId.make(expenseFields(exp2).id);
          const outRes2 = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "out",
              amount: "121,00",
              vs: "20267777",
              idPokynu: "3004",
            }),
          );
          const exp2View = yield* expenses.get(caller, exp2Id);
          const exp2After = expenseFields(exp2View);

          // 5. Invalid Expense variableSymbol rejected
          const badVsExit = yield* Effect.exit(
            expenses.record(caller, {
              ...expenseInput(supplier),
              variableSymbol: "NOT-DIGITS",
            }),
          );

          // 6. Verify alert events emitted and PII-free push rendering
          const notifRepo = yield* NotificationsRepo;
          const events = yield* notifRepo.findStaleEvents("2099-01-01T00:00:00.000Z");

          return {
            inRes,
            dupRes,
            inv1After,
            dupMovement,
            outRes1,
            exp1After,
            outRes2,
            exp2After,
            badVsExit,
            events,
          };
        }),
      ),
    );

    expect(res.inRes.outcome).toBe("processed");
    expect(res.dupRes.outcome).toBe("duplicate");
    expect(res.inv1After.settlement).toBe("paid");
    expect(res.dupMovement.status).toBe("unmatched");
    expect(res.dupMovement.reviewReason).toBe("possible_duplicate");
    expect(res.dupMovement.possibleDuplicate).not.toBeNull();
    expect(res.outRes1.outcome).toBe("processed");
    expect(res.exp1After.payment.settlement).toBe("paid");
    expect(res.outRes2.outcome).toBe("processed");
    expect(res.exp2After.payment.settlement).toBe("paid");
    expect(Exit.isFailure(res.badVsExit)).toBe(true);
    expect(EffectArray.some(res.events, (e) => e.topic === "bank_payment.matched")).toBe(true);
    expect(EffectArray.some(res.events, (e) => e.topic === "bank_payment.unmatched")).toBe(true);

    // PII-free push check (ADR-0010)
    const matchedPush = renderPush({
      topic: "bank_payment.matched",
      severity: "info",
      locale: "en",
    });
    expect(matchedPush.body).not.toContain("1210");
    expect(matchedPush.body).not.toContain("Acme");
  });

  test("split allocation, partial remainder ignore/reopen, idempotency C3, and Payments.remove reopens movement", async () => {
    const res = ok(
      await inWorkspace(({ customer }) =>
        Effect.gen(function* () {
          const caller = yield* TestCaller;
          const bm = yield* BankMovements;
          const payments = yield* Payments;
          const bankAccountId = yield* firstBankAccountId;
          const feed = yield* bm.updateFeed(caller, bankAccountId, { enabled: true });
          const token = tokenFromAddress(feed.address ?? "");

          const invA = yield* issueInvoice({ contact: customer });
          const invB = yield* issueInvoice({ contact: customer });

          // Unmatched movement for 3000 CZK (no VS)
          const ingested = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "in",
              amount: "3000,00",
              idPokynu: "4001",
            }),
          );
          const movId = yield* mustFirst(ingested.movementIds, "unmatched movement");
          const before = yield* bm.get(caller, movId);

          // Split allocate 1210 to invA and 1000 to invB (leaves 790 remaining) with RequestKey
          const reqKey = RequestKey.make("alloc-key-1");
          const allocInput = {
            allocations: [
              { target: { document: docId(invA) }, amount: MoneyMath.make(dec("1210"), CZK) },
              { target: { document: docId(invB) }, amount: MoneyMath.make(dec("1000"), CZK) },
            ] as const,
            expectedRevision: before.revision,
          };
          const afterAlloc = yield* bm.allocate(caller, movId, allocInput, { requestKey: reqKey });
          // C3 idempotent replay returns identical result
          const replayed = yield* bm.allocate(caller, movId, allocInput, { requestKey: reqKey });

          // Close remaining 790 via ignoreRemainder -> status becomes "matched"
          const afterIgnoreRem = yield* bm.ignoreRemainder(caller, movId, {
            reason: "bank fee",
            expectedRevision: afterAlloc.revision,
          });

          // Reopen -> clears ignoredAmount and returns to "partially_matched"
          const afterReopen = yield* bm.reopen(caller, movId, {
            expectedRevision: afterIgnoreRem.revision,
          });

          // Remove one linked payment via Payments.remove -> decrements allocatedAmount & stays reopened
          const firstAlloc = yield* mustFirst(afterReopen.allocations, "first allocation");
          yield* payments.remove(caller, firstAlloc.paymentId, "wrong invoice");
          const afterPayRemove = yield* bm.get(caller, movId);

          // Remove second linked payment -> fully back to "unmatched", then ignore -> "ignored"
          const secondAlloc = yield* mustFirst(afterPayRemove.allocations, "second allocation");
          yield* payments.remove(caller, secondAlloc.paymentId, "reset");
          const afterAllRemoved = yield* bm.get(caller, movId);
          const afterIgnore = yield* bm.ignore(caller, movId, {
            reason: "internal transfer",
            expectedRevision: afterAllRemoved.revision,
          });

          return {
            before,
            afterAlloc,
            replayed,
            afterIgnoreRem,
            afterReopen,
            afterPayRemove,
            afterAllRemoved,
            afterIgnore,
          };
        }),
      ),
    );

    expect(res.before.status).toBe("unmatched");
    expect(res.afterAlloc.status).toBe("partially_matched");
    expect(BigDecimal.format(res.afterAlloc.allocatedAmount.amount)).toBe("2210");
    expect(BigDecimal.format(res.afterAlloc.remainingAmount.amount)).toBe("790");
    expect(res.afterAlloc.allocations).toHaveLength(2);
    expect(res.replayed.revision).toBe(res.afterAlloc.revision);

    expect(res.afterIgnoreRem.status).toBe("matched");
    expect(BigDecimal.format(res.afterIgnoreRem.ignoredAmount.amount)).toBe("790");
    expect(BigDecimal.format(res.afterIgnoreRem.remainingAmount.amount)).toBe("0");

    expect(res.afterReopen.status).toBe("partially_matched");
    expect(BigDecimal.format(res.afterReopen.ignoredAmount.amount)).toBe("0");
    expect(res.afterReopen.reviewReason).toBe("manual_reopen");

    expect(res.afterPayRemove.status).toBe("partially_matched");
    expect(res.afterPayRemove.allocations).toHaveLength(1);

    expect(res.afterAllRemoved.status).toBe("unmatched");
    expect(BigDecimal.format(res.afterAllRemoved.allocatedAmount.amount)).toBe("0");
    expect(res.afterIgnore.status).toBe("ignored");
  });

  test("Proforma P3 block refuses Payments.remove and keeps Bank Movement matched", async () => {
    const res = ok(
      await inWorkspace(({ customer }) =>
        Effect.gen(function* () {
          const caller = yield* TestCaller;
          const bm = yield* BankMovements;
          const docs = yield* Documents;
          const payments = yield* Payments;
          const bankAccountId = yield* firstBankAccountId;
          const feed = yield* bm.updateFeed(caller, bankAccountId, { enabled: true });
          const token = tokenFromAddress(feed.address ?? "");

          // Issue a Proforma (workspace is VAT payer -> payment auto-issues a PTD!)
          const proforma = yield* docs.issue(caller, {
            input: {
              kind: "proforma",
              contact: customer,
              issuedOn: IsoDate.make("2026-11-23"),
              due: { inDays: 14 },
              lines: [{ description: "Deposit", quantity: dec("1"), unitPrice: dec("1000") }],
            },
          });
          const proformaVs = proforma.variableSymbol ?? "20260099";
          const ingested = yield* bm.ingestEmail(
            makeFioEnvelope({
              token,
              direction: "in",
              amount: "1210,00",
              vs: proformaVs,
              idPokynu: "5001",
            }),
          );
          const movId = yield* mustFirst(ingested.movementIds, "proforma movement");
          const movBefore = yield* bm.get(caller, movId);
          const firstAlloc = yield* mustFirst(movBefore.allocations, "proforma allocation");
          const paymentId = firstAlloc.paymentId;

          // Removing the Proforma payment is blocked by P3 (PTD not credited)
          const removeExit = yield* Effect.exit(
            payments.remove(caller, paymentId, "attempt remove"),
          );
          const movAfter = yield* bm.get(caller, movId);
          return { movBefore, removeExit, movAfter };
        }),
      ),
    );

    expect(res.movBefore.status).toBe("matched");
    expect(res.movBefore.allocations[0]?.taxDocumentId).not.toBeNull();
    expect(Exit.isFailure(res.removeExit)).toBe(true);
    expect(res.movAfter.status).toBe("matched");
    expect(BigDecimal.format(res.movAfter.allocatedAmount.amount)).toBe("1210");
  });

  test("listFeeds, list filtering/cursor pagination, and forwarded-mode allowedSenders rules", async () => {
    const res = ok(
      await inWorkspace(() =>
        Effect.gen(function* () {
          const caller = yield* TestCaller;
          const bm = yield* BankMovements;
          const bankAccountId = yield* firstBankAccountId;

          const feedsBefore = yield* bm.listFeeds(caller);
          const feed = yield* bm.updateFeed(caller, bankAccountId, {
            enabled: true,
            allowForwarded: true,
            allowedSenders: ["owner@example.com", "@forward.example.org", "relay.example.net"],
          });
          const feedsAfter = yield* bm.listFeeds(caller);
          const token = tokenFromAddress(feed.address ?? "");

          // Forwarded mail via DKIM pass on exact allowed sender
          const fwdExact = yield* bm.ingestEmail({
            ...makeFioEnvelope({
              token,
              direction: "in",
              amount: "500,00",
              idPokynu: "6001",
            }),
            mailFrom: "owner@example.com",
            fromAddress: "owner@example.com",
            auth: {
              spf: { status: "fail", domain: "example.com" },
              dkim: [{ domain: "example.com", selector: "s1", status: "pass" }],
              headerFromDomain: "example.com",
            },
          });

          // Forwarded mail via SPF pass on @domain allowed sender
          const fwdAtDomain = yield* bm.ingestEmail({
            ...makeFioEnvelope({
              token,
              direction: "out",
              amount: "250,00",
              idPokynu: "6002",
            }),
            mailFrom: "billing@sub.forward.example.org",
            fromAddress: "billing@sub.forward.example.org",
            auth: {
              spf: { status: "pass", domain: "sub.forward.example.org" },
              dkim: [],
              headerFromDomain: "sub.forward.example.org",
            },
          });

          // Forwarded mail via SPF pass on bare domain rule
          const fwdBareDomain = yield* bm.ingestEmail({
            ...makeFioEnvelope({
              token,
              direction: "in",
              amount: "750,00",
              idPokynu: "6003",
            }),
            mailFrom: "alerts@relay.example.net",
            fromAddress: "alerts@relay.example.net",
            auth: {
              spf: { status: "pass", domain: "relay.example.net" },
              dkim: [],
              headerFromDomain: "relay.example.net",
            },
          });

          // Forwarded mail from unlisted sender -> auth_rejected
          const fwdBlocked = yield* bm.ingestEmail({
            ...makeFioEnvelope({
              token,
              direction: "in",
              amount: "100,00",
              idPokynu: "6004",
            }),
            mailFrom: "stranger@untrusted.example",
            fromAddress: "stranger@untrusted.example",
            auth: {
              spf: { status: "pass", domain: "untrusted.example" },
              dkim: [{ domain: "untrusted.example", selector: "s1", status: "pass" }],
              headerFromDomain: "untrusted.example",
            },
          });

          const page1 = yield* bm.list(caller, { direction: "in", bankAccountId, limit: 1 });
          const cursor = page1.nextCursor;
          const page2 = yield* bm.list(
            caller,
            cursor !== null
              ? { direction: "in", bankAccountId, limit: 1, cursor }
              : { direction: "in", bankAccountId, limit: 1 },
          );
          const badCursorExit = yield* Effect.exit(
            bm.list(caller, cursor !== null ? { direction: "out", cursor } : { direction: "out" }),
          );
          const searched = yield* bm.list(caller, { status: "unmatched", search: "6002" });
          return {
            feedsBefore,
            feedsAfter,
            fwdExact,
            fwdAtDomain,
            fwdBareDomain,
            fwdBlocked,
            page1,
            page2,
            badCursorExit,
            searched,
          };
        }),
      ),
    );

    expect(res.feedsBefore.length).toBeGreaterThanOrEqual(1);
    expect(res.feedsBefore[0]?.enabled).toBe(false);
    expect(res.feedsAfter[0]?.enabled).toBe(true);
    expect(res.fwdExact.outcome).toBe("processed");
    expect(res.fwdAtDomain.outcome).toBe("processed");
    expect(res.fwdBareDomain.outcome).toBe("processed");
    expect(res.fwdBlocked.outcome).toBe("auth_rejected");
    expect(res.page1.items).toHaveLength(1);
    expect(res.page1.nextCursor).not.toBeNull();
    expect(res.page2.items).toHaveLength(1);
    expect(Exit.isFailure(res.badCursorExit)).toBe(true);
    expect(res.searched.items).toHaveLength(1);
  });

  test("direct auth binds SPF and DKIM domains to the From header bank provider (incl. KB sibling domains)", () => {
    const token = BankMailToken.make("a0b1c2d3e4f5061728394a5b6c7d8e9f");
    const base = makeFioEnvelope({
      token,
      direction: "in",
      amount: "1 000,00",
      idPokynu: "7001",
    });

    // Cross-bank SPF pass (rb.cz) claiming From fio.cz must fail when forwarding is off
    const crossBankSpf = evaluateInboundAuth({
      envelope: {
        ...base,
        mailFrom: "notify@rb.cz",
        fromAddress: "automat@fio.cz",
        auth: {
          spf: { status: "pass", domain: "rb.cz" },
          dkim: [],
          headerFromDomain: "fio.cz",
        },
      },
      allowForwarded: false,
      allowedSenders: [],
    });
    expect(crossBankSpf.passed).toBe(false);

    // Cross-bank DKIM pass (rb.cz) claiming From fio.cz must fail when forwarding is off
    const crossBankDkim = evaluateInboundAuth({
      envelope: {
        ...base,
        fromAddress: "automat@fio.cz",
        auth: {
          spf: { status: "fail", domain: "fio.cz" },
          dkim: [{ domain: "rb.cz", selector: "s1", status: "pass" }],
          headerFromDomain: "fio.cz",
        },
      },
      allowForwarded: false,
      allowedSenders: [],
    });
    expect(crossBankDkim.passed).toBe(false);

    // Non-bank From with bank DKIM must fail when forwarding is off
    const nonBankFrom = evaluateInboundAuth({
      envelope: {
        ...base,
        fromAddress: "spoof@attacker.example",
        auth: {
          spf: { status: "fail", domain: "attacker.example" },
          dkim: [{ domain: "fio.cz", selector: "s1", status: "pass" }],
          headerFromDomain: "attacker.example",
        },
      },
      allowForwarded: false,
      allowedSenders: [],
    });
    expect(nonBankFrom.passed).toBe(false);

    // KB sibling domains (kb.cz and kbinfo.cz) belong to the same bank provider
    const kbSiblingSpf = evaluateInboundAuth({
      envelope: {
        ...base,
        mailFrom: "servis@kbinfo.cz",
        fromAddress: "servis@kb.cz",
        auth: {
          spf: { status: "pass", domain: "kbinfo.cz" },
          dkim: [],
          headerFromDomain: "kb.cz",
        },
      },
      allowForwarded: false,
      allowedSenders: [],
    });
    expect(kbSiblingSpf.passed).toBe(true);
    expect(kbSiblingSpf.detail).toBe("spf:kbinfo.cz");

    const kbSiblingDkim = evaluateInboundAuth({
      envelope: {
        ...base,
        fromAddress: "servis@kbinfo.cz",
        auth: {
          spf: { status: "fail", domain: "kbinfo.cz" },
          dkim: [{ domain: "kb.cz", selector: "k1", status: "pass" }],
          headerFromDomain: "kbinfo.cz",
        },
      },
      allowForwarded: false,
      allowedSenders: [],
    });
    expect(kbSiblingDkim.passed).toBe(true);
    expect(kbSiblingDkim.detail).toBe("dkim:kb.cz");

    // Trailing dot and subdomain match on same bank provider
    const fioSubdomainSpf = evaluateInboundAuth({
      envelope: {
        ...base,
        fromAddress: "automat@fio.cz",
        auth: {
          spf: { status: "pass", domain: "mail.fio.cz." },
          dkim: [],
          headerFromDomain: "fio.cz",
        },
      },
      allowForwarded: false,
      allowedSenders: [],
    });
    expect(fioSubdomainSpf.passed).toBe(true);
    expect(isKnownBankAuthDomain("mail.kbinfo.cz.")).toBe(true);
    expect(isKnownBankAuthDomain("attacker.example")).toBe(false);
  });
});
