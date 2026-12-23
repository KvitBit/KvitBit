import { afterEach, describe, expect, test } from "bun:test";
import { RecordPaymentResult } from "@kvitbit/api-contract";
import { CurrencyCode, DocumentView, IsoDate } from "@kvitbit/domain";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { routes } from "../../src/demo/documents";
import { isStatus, match } from "../../src/demo/router";
import { DEMO_WORKSPACE, demoId } from "../../src/demo/shell";

const wsBase = `/api/v1/workspaces/${DEMO_WORKSPACE.id}`;
const decodeDocument = Schema.decodeUnknownEffect(Schema.toCodecJson(DocumentView));
const decodePaymentResult = Schema.decodeUnknownEffect(Schema.toCodecJson(RecordPaymentResult));

const callDemo = (method: "GET" | "POST" | "DELETE", path: string, body: Schema.Json = null) => {
  const found = match(routes, method, path);
  if (found === undefined) throw new Error(`No route for ${method} ${path}`);
  return found.route.respond({
    method,
    path,
    params: found.params,
    query: new URLSearchParams(),
    body,
  });
};

const unwrapCreated = (res: ReturnType<typeof callDemo>): unknown => {
  if (!isStatus(res) || res.status !== 201) {
    throw new Error("Expected 201 status response");
  }
  return res.body;
};

const createdDocIds: Array<string> = [];
const createdPaymentIds: Array<string> = [];

afterEach(() => {
  for (const paymentId of createdPaymentIds.splice(0)) {
    callDemo("POST", `${wsBase}/payments/${paymentId}/remove`, { reason: "cleanup" });
  }
  for (const docId of createdDocIds.splice(0)) {
    callDemo("DELETE", `${wsBase}/documents/${docId}`);
  }
});

const issueDemoDoc = (kind: "invoice" | "proforma") => {
  const res = callDemo("POST", `${wsBase}/documents/issue`, {
    input: {
      kind,
      contact: demoId(201),
      lines: [
        {
          description: "Demo item",
          quantity: "1",
          unit: "ks",
          unitPrice: "5000",
          vat: "standard",
        },
      ],
    },
  });
  const doc = Effect.runSync(decodeDocument(unwrapCreated(res)));
  createdDocIds.push(doc.id);
  return doc;
};

describe("document payment demo routes", () => {
  test("records a proforma payment with explicit fields and auto-issues a payment tax document", () => {
    const proforma = issueDemoDoc("proforma");
    const res = callDemo("POST", `${wsBase}/payments`, {
      target: { document: proforma.id },
      amount: { amount: "5000", currency: "CZK" },
      paidOn: "2026-11-25",
      method: "card",
      note: "Card settlement",
    });
    const recorded = Effect.runSync(decodePaymentResult(unwrapCreated(res)));
    createdPaymentIds.push(recorded.payment.id);
    for (const issuedDoc of recorded.issued) createdDocIds.push(issuedDoc.id);

    expect(recorded.settlement).toBe("paid");
    expect(BigDecimal.format(recorded.payment.amount.amount)).toBe("5000");
    expect(recorded.payment.paidOn).toBe(IsoDate.make("2026-11-25"));
    expect(recorded.payment.method).toBe("card");
    expect(recorded.payment.note).toBe("Card settlement");
    expect(recorded.payment.bankMovementId).toBeNull();
    expect(recorded.issued).toHaveLength(1);
    const ptd = recorded.issued[0];
    expect(ptd?.kind).toBe("payment_tax_document");
    expect(recorded.payment.taxDocument).toBe(ptd?.id ?? null);
    expect(ptd?.related).toEqual([
      { relation: "advance_of", id: proforma.id, kind: "proforma", number: proforma.number ?? "" },
    ]);

    const listed = callDemo("GET", `${wsBase}/documents/${proforma.id}/payments`);
    expect(Arr.isArray(listed) && listed).toHaveLength(1);
  });

  test("records an invoice payment using document gross and default metadata", () => {
    const invoice = issueDemoDoc("invoice");
    const res = callDemo("POST", `${wsBase}/payments`, {
      target: { document: invoice.id },
    });
    const recorded = Effect.runSync(decodePaymentResult(unwrapCreated(res)));
    createdPaymentIds.push(recorded.payment.id);

    expect(recorded.settlement).toBe("paid");
    expect(recorded.issued).toHaveLength(0);
    expect(recorded.payment.taxDocument).toBeNull();
    expect(recorded.payment.bankMovementId).toBeNull();
    expect(BigDecimal.format(recorded.payment.amount.amount)).toBe(
      BigDecimal.format(invoice.totals.gross.amount),
    );
    expect(recorded.payment.method).toBe("bank_transfer");
    expect(recorded.payment.note).toBeNull();
  });

  test("falls back to default amount when target document is missing", () => {
    const missingId = demoId(9999);
    const res = callDemo("POST", `${wsBase}/payments`, {
      target: { document: missingId },
    });
    const recorded = Effect.runSync(decodePaymentResult(unwrapCreated(res)));
    createdPaymentIds.push(recorded.payment.id);

    expect(BigDecimal.format(recorded.payment.amount.amount)).toBe("1000");
    expect(recorded.payment.amount.currency).toBe(CurrencyCode.make("CZK"));
    expect(recorded.issued).toHaveLength(0);
  });
});
