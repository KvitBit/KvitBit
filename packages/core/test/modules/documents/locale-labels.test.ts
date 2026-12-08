/**
 * Line descriptions the lifecycle persists in the document language (D8, P2, D7): the PTD
 * advance line, the Final Invoice deduction and the Credit Note's reversed deduction.
 */
import { expect, test } from "bun:test";
import {
  type DocumentId,
  Documents,
  IsoDate,
  LOCALES,
  type Locale,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { DocumentPayments } from "../../../src/modules/documents";
import { NumberingSeries } from "../../../src/modules/numbering";
import { CoreStore } from "../../../src/store/CoreStore";
import { WORKSPACE_A as WS } from "../../helpers";
import { TestCaller } from "../../helpers/callerContext";
import { concreteView, dec, invoiceInput, present, scenario } from "./fixtures";

// Oracle written from the product copy, independent of the lifecycle modules.
const EXPECTED: Readonly<
  Record<
    Locale,
    { readonly advance: string; readonly deduction: string; readonly correction: string }
  >
> = {
  cs: { advance: "Přijatá záloha k", deduction: "Odpočet zálohy", correction: "Oprava" },
  en: {
    advance: "Advance received for",
    deduction: "Advance deduction",
    correction: "Correction of",
  },
  pl: { advance: "Otrzymana zaliczka do", deduction: "Odliczenie zaliczki", correction: "Korekta" },
  sk: { advance: "Prijatá záloha k", deduction: "Odpočet zálohy", correction: "Oprava" },
  uk: {
    advance: "Отриманий аванс за рахунком",
    deduction: "Залік авансу",
    correction: "Коригування",
  },
  vi: {
    advance: "Tiền tạm ứng đã nhận cho",
    deduction: "Khấu trừ tiền tạm ứng",
    correction: "Điều chỉnh",
  },
};

const TODAY = IsoDate.make("2026-11-23");

const pay = (id: DocumentId, amount: string) =>
  Effect.gen(function* () {
    const store = yield* CoreStore;
    const seam = yield* DocumentPayments;
    const caller = yield* TestCaller;
    return yield* store.transaction(
      Effect.gen(function* () {
        const { settleOn: on } = yield* seam.lock(WS, id);
        yield* seam.settle(
          caller,
          WS,
          on.id,
          { amount: BigDecimal.sum(on.paid.amount, dec(amount)), payments: on.payments + 1 },
          { action: "payment.record" },
        );
        const ptd = yield* seam.issuePaymentTaxDocument(caller, WS, on.id, {
          amount: dec(amount),
          paidOn: TODAY,
        });
        return present(ptd);
      }),
    );
  });

const descriptions = (view: Parameters<typeof concreteView>[0]) =>
  EffectArray.map(concreteView(view).lines, (line) => line.description);

const chain = (language: Locale) =>
  Effect.gen(function* () {
    const store = yield* CoreStore;
    yield* store.transaction(
      Effect.flatMap(NumberingSeries, (n) =>
        n.ensureDefaults(WS, ["invoice", "proforma", "credit_note", "payment_tax_document"]),
      ),
    );
    const d = yield* Documents;
    const caller = yield* TestCaller;
    const proforma = yield* d.issue(caller, {
      input: invoiceInput({
        kind: "proforma",
        language,
        lines: [{ description: "Služba", quantity: dec("2"), unitPrice: dec("1000") }],
      }),
    });
    const ptd = yield* pay(proforma.id, "1210");
    const finalInvoice = yield* d.issueFinalInvoice(caller, proforma.id);
    // A partial credit first, so the full one credits the remainder (its supply lines).
    const supplyLine = present(concreteView(finalInvoice).lines[0]).id;
    yield* d.correct(caller, finalInvoice.id, {
      reason: "x",
      lines: [{ line: supplyLine, quantity: dec("1") }],
    });
    const creditNote = yield* d.correct(caller, finalInvoice.id, { reason: "x", lines: "full" });
    return {
      proformaNumber: present(proforma.number),
      ptdNumber: present(ptd.number),
      finalNumber: present(finalInvoice.number),
      ptd: descriptions(ptd),
      finalInvoice: descriptions(finalInvoice),
      creditNote: descriptions(creditNote),
    };
  });

test.each(LOCALES)("lifecycle line labels follow the document language: %s", async (language) => {
  const exit = await scenario(chain(language), { billingA: { seriesByKind: {} } });
  if (Exit.isFailure(exit)) throw new Error(`expected success, got ${String(exit.cause)}`);
  const result = exit.value;
  const expected = EXPECTED[language];
  expect(result.ptd).toEqual([`${expected.advance} ${result.proformaNumber}`]);
  expect(result.finalInvoice).toContain(`${expected.deduction} ${result.ptdNumber}`);
  expect(result.creditNote).toContain(`${expected.correction} ${result.finalNumber}`);
});
