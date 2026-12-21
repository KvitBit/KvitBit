import { describe, expect, test } from "bun:test";
import {
  BankAccountId,
  BankMailFeedId,
  BankMailFeedView,
  BankMovementAllocationView,
  BankMovementCandidateView,
  CurrencyCode,
  DocumentId,
  ExpenseId,
  IsoDate,
  PaymentId,
  PossibleDuplicatePaymentView,
} from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

const decode = <S extends Schema.Top & { readonly DecodingServices: never }, A>(
  schema: S,
  input: A,
) => Schema.decodeUnknownEffect(schema)(input).pipe(Effect.exit, Effect.runSync);

const FEED_ID = BankMailFeedId.make("01950000-0000-7000-8000-000000000000");
const ACCOUNT_ID = BankAccountId.make("01950000-0000-7000-8000-000000000001");
const DOC_ID = DocumentId.make("01950000-0000-7000-8000-000000000002");
const EXP_ID = ExpenseId.make("01950000-0000-7000-8000-000000000003");
const PAY_ID = PaymentId.make("01950000-0000-7000-8000-000000000004");
const CZK = CurrencyCode.make("CZK");
const DAY = IsoDate.make("2026-11-23");
const MONEY = { amount: BigDecimal.fromBigInt(1000n), currency: CZK };

describe("BankMovements discriminated view schemas (L-06)", () => {
  test("BankMailFeedView accepts configured, unconfigured-domain, and unprovisioned states only", () => {
    const provisioned = {
      id: FEED_ID,
      bankAccountId: ACCOUNT_ID,
      tokenEpoch: 1,
      allowForwarded: false,
      allowedSenders: [],
      lastReceivedAt: null,
      lastOutcome: null,
      revision: 1,
    };

    expect(
      Exit.isSuccess(
        decode(BankMailFeedView, {
          ...provisioned,
          configured: true,
          enabled: true,
          address: "bank+tok@in.kvitbit.cz",
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decode(BankMailFeedView, {
          ...provisioned,
          configured: false,
          enabled: false,
          address: null,
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decode(BankMailFeedView, {
          id: null,
          bankAccountId: ACCOUNT_ID,
          configured: false,
          enabled: false,
          address: null,
          tokenEpoch: 0,
          allowForwarded: false,
          allowedSenders: [],
          lastReceivedAt: null,
          lastOutcome: null,
          revision: 0,
        }),
      ),
    ).toBe(true);

    // Illegal: configured: true with null address
    expect(
      Exit.isFailure(
        decode(BankMailFeedView, {
          ...provisioned,
          configured: true,
          enabled: true,
          address: null,
        }),
      ),
    ).toBe(true);

    // Illegal: configured: false with non-null address
    expect(
      Exit.isFailure(
        decode(BankMailFeedView, {
          ...provisioned,
          configured: false,
          enabled: true,
          address: "bank+tok@in.kvitbit.cz",
        }),
      ),
    ).toBe(true);

    // Illegal: unprovisioned row claiming enabled: true
    expect(
      Exit.isFailure(
        decode(BankMailFeedView, {
          id: null,
          bankAccountId: ACCOUNT_ID,
          configured: false,
          enabled: true,
          address: null,
          tokenEpoch: 0,
          allowForwarded: false,
          allowedSenders: [],
          lastReceivedAt: null,
          lastOutcome: null,
          revision: 0,
        }),
      ),
    ).toBe(true);
  });

  test("BankMovementAllocationView, CandidateView, and PossibleDuplicatePaymentView discriminate targetKind", () => {
    expect(
      Exit.isSuccess(
        decode(BankMovementAllocationView, {
          paymentId: PAY_ID,
          targetKind: "document",
          targetId: DOC_ID,
          documentKind: "invoice",
          targetLabel: "2026-0001",
          counterpartyName: "Acme",
          amount: MONEY,
          paidOn: DAY,
          taxDocumentId: null,
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decode(BankMovementAllocationView, {
          paymentId: PAY_ID,
          targetKind: "expense",
          targetId: EXP_ID,
          documentKind: null,
          targetLabel: "SUP-1",
          counterpartyName: "Supplier",
          amount: MONEY,
          paidOn: DAY,
          taxDocumentId: null,
        }),
      ),
    ).toBe(true);

    // Illegal: expense allocation carrying a documentKind
    expect(
      Exit.isFailure(
        decode(BankMovementAllocationView, {
          paymentId: PAY_ID,
          targetKind: "expense",
          targetId: EXP_ID,
          documentKind: "invoice",
          targetLabel: "SUP-1",
          counterpartyName: "Supplier",
          amount: MONEY,
          paidOn: DAY,
          taxDocumentId: null,
        }),
      ),
    ).toBe(true);

    // Illegal: document candidate claiming supplier_number match
    expect(
      Exit.isFailure(
        decode(BankMovementCandidateView, {
          targetKind: "document",
          targetId: DOC_ID,
          documentKind: "invoice",
          label: "2026-0001",
          counterpartyName: "Acme",
          variableSymbol: "20260001",
          total: MONEY,
          outstanding: MONEY,
          dueOn: DAY,
          reason: "supplier_number",
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decode(PossibleDuplicatePaymentView, {
          paymentId: PAY_ID,
          targetKind: "expense",
          targetId: EXP_ID,
          targetLabel: "SUP-1",
          amount: MONEY,
          paidOn: DAY,
          method: "bank_transfer",
        }),
      ),
    ).toBe(true);
  });
});
