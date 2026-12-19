import { describe, expect, expectTypeOf, test } from "bun:test";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  AuditEntry,
  ContactView,
  DocumentQuery,
  DocumentSummary,
  type Documents,
  DocumentView,
  type ExpenseInput,
  ExpenseQuery,
  ExpenseView,
  IsoDate,
  Page,
  PriceListItemView,
  SharedDocumentView,
  TemplateInput,
  TemplateView,
  type WorkspaceView,
} from "../src/index";

const id = (n: number) => `0192f0c4-1b2c-7d3e-8f40-${Str.padStart(12, "0")(String(n))}`;
const czk = (amount: string) => ({ amount, currency: "CZK" });

const documentJson = {
  id: id(1),
  kind: "invoice",
  number: "2026-0001",
  status: "issued",
  locked: false,
  settlement: "unpaid",
  overdue: false,
  revision: 3,
  taxDocument: true,
  contact: {
    contactId: id(10),
    name: "Buyer s.r.o.",
    ico: "12345678",
    dic: null,
    legalForm: null,
    address: { street: null, city: null, postalCode: null, country: "CZ" },
    billingEmails: ["buyer@example.cz"],
  },
  issuer: {
    workspaceId: id(11),
    name: "Seller",
    ico: null,
    dic: null,
    address: { street: null, city: null, postalCode: null, country: "CZ" },
    registerEntry: null,
    email: null,
    phone: null,
    web: null,
    regime: "vat_payer",
    bankAccount: null,
  },
  dates: { issuedOn: "2026-11-23", taxableSupplyOn: "2026-11-23", dueOn: "2026-12-07" },
  paymentMethod: "bank_transfer",
  lines: [
    {
      id: id(12),
      item: null,
      description: "Work",
      quantity: "1",
      unit: null,
      unitPrice: "1000",
      treatment: "standard",
      ratePercent: "21",
      amount: "1000",
      deducts: null,
    },
  ],
  totals: {
    buckets: [
      {
        treatment: "standard",
        ratePercent: "21",
        base: "1000",
        vat: "210",
        gross: "1210",
        vatCzk: null,
      },
    ],
    net: czk("1000"),
    vat: czk("210"),
    roundingAdjustment: czk("0"),
    gross: czk("1210"),
    vatCzk: null,
  },
  fx: null,
  statutoryNotes: [{ code: "reverse_charge", text: "Daň odvede zákazník." }],
  paymentQr: { format: "spayd", payload: "SPD*1.0*ACC:CZ..." },
  related: [],
  share: null,
  deliveries: [
    {
      id: id(2),
      to: ["buyer@example.cz"],
      purpose: "document",
      status: "sent",
      at: "2026-11-23T10:00:00Z",
    },
  ],
};

describe("DocumentView runtime schema", () => {
  const json = Schema.toCodecJson(DocumentView);
  test("decodes and re-encodes a full view", () => {
    const view = Schema.decodeEffect(json)(documentJson).pipe(Effect.runSync);
    expect(view.totals.gross.amount.pipe(BigDecimal.format)).toBe("1210");
    expect(String(view.dates.dueOn)).toBe(documentJson.dates.dueOn);
    expect(Schema.encodeEffect(json)(view).pipe(Effect.runSync)).toEqual(documentJson);
  });
  test("rejects an unknown status and a malformed id", () => {
    expect(Schema.decodeExit(json)({ ...documentJson, status: "paid" }).pipe(Exit.isFailure)).toBe(
      true,
    );
    expect(Schema.decodeExit(json)({ ...documentJson, id: "x" }).pipe(Exit.isFailure)).toBe(true);
  });
  test("list query fields spread into a query struct; summaries page", () => {
    const query = Schema.Struct({
      ...DocumentQuery.fields,
      cursor: Schema.optional(Schema.String),
    });
    expect(
      Schema.decodeEffect(query)({ kind: "proforma", overdue: true, from: "2026-01-01" }).pipe(
        Effect.runSync,
      ),
    ).toEqual({
      kind: "proforma",
      overdue: true,
      from: IsoDate.make("2026-01-01"),
    });
    const page = Schema.decodeEffect(DocumentSummary.pipe(Page, Schema.toCodecJson))({
      items: [
        {
          id: id(1),
          kind: "invoice",
          number: "2026-0001",
          status: "issued",
          locked: false,
          settlement: "unpaid",
          overdue: false,
          revision: 1,
          contact: { id: id(10), name: "Buyer s.r.o." },
          issuedOn: "2026-11-23",
          dueOn: "2026-12-07",
          total: czk("1210"),
        },
      ],
      nextCursor: null,
    }).pipe(Effect.runSync);
    expect(page.items).toHaveLength(1);
  });
});

describe("closed view schemas expose their concrete fields", () => {
  test("ContactView validates concrete fields and revision", () => {
    const view = Schema.decodeEffect(ContactView)({
      id: id(10),
      roles: ["customer"],
      name: "Buyer",
      ico: null,
      dic: null,
      legalForm: null,
      address: { street: null, city: null, postalCode: null, country: "CZ" },
      billingEmails: ["buyer@example.cz"],
      phone: null,
      note: null,
      defaults: { dueDays: 30 },
      registryFetchedAt: null,
      archived: false,
      revision: 2,
    }).pipe(Effect.runSync);
    expect(view.defaults.dueDays).toBe(30);
    expect(view.name).toBe("Buyer");
    const etag: number = view.revision;
    expect(etag).toBe(2);
    expect(Schema.decodeUnknownExit(ContactView)({ defaults: {} }).pipe(Exit.isFailure)).toBe(true);
  });
  test("an incomplete Expense can be recorded and listed", () => {
    const input: ExpenseInput = { status: "incomplete" };
    expect(input.status).toBe("incomplete");
    expect(
      Schema.decodeEffect(ExpenseQuery)({ incomplete: true, limit: 20 }).pipe(Effect.runSync)
        .incomplete,
    ).toBe(true);
    expect(Schema.decodeExit(ExpenseQuery)({ limit: 0 }).pipe(Exit.isFailure)).toBe(true);
  });
  test("revisioned views type their revision as a number", () => {
    const expense = Schema.decodeEffect(Schema.toCodecJson(ExpenseView))({
      id: id(20),
      revision: 5,
      status: "complete",
      supplier: null,
      supplierDocumentNumber: null,
      variableSymbol: null,
      issuedOn: "2026-11-23",
      taxableSupplyOn: null,
      dueOn: null,
      currency: "CZK",
      total: "100",
      vat: null,
      totals: null,
      selfAssessed: [],
      fx: null,
      totalCzk: "100",
      deductibility: "full",
      deductibleVat: null,
      deductibleVatCzk: null,
      category: null,
      tags: [],
      note: null,
      attachments: [],
      payment: { settlement: "unpaid", paid: null, payments: 0 },
      createdAt: "2026-11-23T10:00:00Z",
      updatedAt: "2026-11-23T10:00:00Z",
    }).pipe(Effect.runSync);
    const item = Schema.decodeEffect(Schema.toCodecJson(PriceListItemView))({
      id: id(21),
      name: "Hosting",
      description: null,
      unit: null,
      unitPrice: "1500",
      currency: "CZK",
      vat: "standard",
      archived: false,
      revision: 1,
    }).pipe(Effect.runSync);
    const revisions: ReadonlyArray<number> = [expense.revision, item.revision];
    expect(revisions).toEqual([5, 1]);
  });
  test("TemplateView exposes the schedule pause reason", () => {
    const baseTemplate = {
      id: id(30),
      name: "Monthly",
      revision: 3,
      archived: false,
      input: {
        kind: "invoice" as const,
        contact: id(10),
        lines: [{ description: "Hosting" }],
        name: "Monthly",
      },
    };
    const view = Schema.decodeEffect(Schema.toCodecJson(TemplateView))({
      ...baseTemplate,
      schedule: {
        id: id(31),
        every: { months: 1 },
        startOn: "2026-01-31",
        endOn: null,
        issueAs: "invoice",
        autoSend: false,
        nextOccurrence: "2026-02-28",
        paused: true,
        pausedReason: "schedule.missed_occurrences",
        pausedError: null,
      },
    }).pipe(Effect.runSync);
    expect(view.schedule?.pausedReason).toBe("schedule.missed_occurrences");
    expect(
      Schema.decodeEffect(Schema.toCodecJson(TemplateView))({
        ...baseTemplate,
        revision: 1,
        schedule: null,
      }).pipe(Effect.runSync).schedule,
    ).toBeNull();
    expect(
      Schema.decodeExit(Schema.toCodecJson(TemplateView))({
        ...baseTemplate,
        revision: 1,
        schedule: { pausedReason: "oops" },
      }).pipe(Exit.isFailure),
    ).toBe(true);
  });
  test("WorkspaceView requires slug, branding and revision", () => {
    expectTypeOf<Pick<WorkspaceView, "branding" | "revision">>().not.toExtend<WorkspaceView>();
    expectTypeOf<Pick<WorkspaceView, "slug" | "revision">>().not.toExtend<WorkspaceView>();
    expectTypeOf<Pick<WorkspaceView, "slug" | "branding">>().not.toExtend<WorkspaceView>();
  });
  test("TemplateInput is DocumentInput without dates plus name and relative due", () => {
    const ok = Schema.decodeEffect(TemplateInput)({
      kind: "invoice",
      contact: id(3),
      lines: [{ description: "Hosting" }],
      name: "Monthly hosting",
      due: { inDays: 14 },
    }).pipe(Effect.runSync);
    expect(ok.name).toBe("Monthly hosting");
    expect(
      Schema.decodeUnknownExit(TemplateInput)({ ...ok, due: { on: "2026-12-01" } }).pipe(
        Exit.isFailure,
      ),
    ).toBe(true);
    expect("issuedOn" in TemplateInput.fields).toBe(false);
  });
});

describe("SharedDocumentView is a closed recipient projection", () => {
  const json = Schema.toCodecJson(SharedDocumentView);
  const branding = {
    pdfTemplate: "classic",
    accentColor: "#1D4ED8",
    footerText: null,
    theme: null,
    logo: null,
    stamp: null,
  };
  const shared = {
    kind: documentJson.kind,
    number: documentJson.number,
    status: documentJson.status,
    settlement: documentJson.settlement,
    taxDocument: documentJson.taxDocument,
    dates: documentJson.dates,
    issuer: documentJson.issuer,
    branding,
    contact: documentJson.contact,
    lines: documentJson.lines,
    totals: documentJson.totals,
    statutoryNotes: documentJson.statutoryNotes,
    paymentQr: documentJson.paymentQr,
    language: "cs",
    amountDue: czk("1210"),
    correctsNumber: null,
    note: null,
    updatedAt: null,
    pdfUrl: "https://kvitbit.example/s/v1.abc/pdf",
    viewerIsIssuer: false,
  };
  const roundTrip = (input: Schema.Json) =>
    Schema.decodeEffect(json)(input).pipe(
      Effect.flatMap(Schema.encodeEffect(json)),
      Effect.runSync,
    );
  test("a Credit Note carries the original number and its language", () => {
    const creditNote = {
      ...shared,
      kind: "credit_note",
      number: "2026-D0001",
      settlement: "paid",
      paymentQr: null,
      language: "en",
      amountDue: czk("0"),
      correctsNumber: "2026-0001",
    };
    expect(roundTrip(creditNote)).toEqual(creditNote);
    expect(roundTrip({ ...creditNote, correctsNumber: "2026-0002" })).not.toEqual(
      roundTrip(creditNote),
    );
    expect(roundTrip({ ...creditNote, language: "cs" })).not.toEqual(roundTrip(creditNote));
  });
  test("a partially paid invoice without QR shows what remains", () => {
    const partial = {
      ...shared,
      settlement: "partially_paid",
      paymentQr: null,
      amountDue: czk("210"),
      note: "Thank you",
      updatedAt: "2026-11-24T08:00:00Z",
    };
    const view = Schema.decodeEffect(json)(partial).pipe(Effect.runSync);
    expect(view.amountDue.amount.pipe(BigDecimal.format)).toBe("210");
    expect(roundTrip(partial)).toEqual(partial);
  });
  test("encoding drops private fields", () => {
    const view = Schema.decodeEffect(json)({
      ...shared,
      deliveries: documentJson.deliveries,
      internalNote: "chase hard",
    }).pipe(Effect.runSync);
    expect(view.paymentQr?.payload).toBe(documentJson.paymentQr.payload);
    const withPrivateFields = {
      ...view,
      deliveries: [{ to: ["buyer@example.cz"] }],
      internalNote: "chase hard",
    };
    const encoded = Schema.encodeEffect(json)(withPrivateFields).pipe(Effect.runSync);
    expect(encoded).toEqual(shared);
    expect(encoded).not.toHaveProperty("deliveries");
    expect(encoded).not.toHaveProperty("internalNote");
  });
});

describe("Documents.list takes filter and paging", () => {
  test("cursor and limit are part of the port input", () => {
    type ListInput = Parameters<Documents["Service"]["list"]>[1];
    const next: ListInput = { kind: "invoice", cursor: "c2", limit: 20 };
    expect(next.cursor).toBe("c2");
    expect(next.limit).toBe(20);
  });
});

describe("AuditEntry runtime schema", () => {
  test("round-trips a System actor", () => {
    const entry = {
      id: id(4),
      at: "2026-11-23T10:00:00Z",
      actor: { _tag: "System", job: { _tag: "PaymentReminders", documentId: id(1) } },
      subject: { entity: "Document", id: id(1) },
      action: "document.send",
      revision: 4,
      changes: [{ path: "dueOn", before: "2026-12-01", after: "2026-12-07" }],
      reason: null,
    };
    const json = Schema.toCodecJson(AuditEntry);
    expect(
      Schema.decodeEffect(json)(entry).pipe(
        Effect.flatMap(Schema.encodeEffect(json)),
        Effect.runSync,
      ),
    ).toEqual(entry);
  });
});
