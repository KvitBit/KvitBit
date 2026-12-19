/**
 * Demo API handlers for the `records` page group (Expenses, Contacts, Price List, Reports, FX,
 * and Expense Payments lookup). Backed by the shared `DemoStore`.
 */

import { ContactRole, FromIcoInput } from "@kvitbit/api-contract";
import {
  ContactDefaults,
  CurrencyCode,
  ExpenseStatus,
  ExpenseSupplierRef,
  IsoDate,
  VatTreatment,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type DemoRoute, status } from "./router";
import { demoId } from "./shell";
import {
  type DemoContact,
  type DemoExpense,
  type DemoPriceListItem,
  type DemoStore,
  defaultDemoStore,
} from "./store";

const nowIso = () => DateTime.formatIso(DateTime.nowUnsafe());

const NullableText = Schema.NullOr(Schema.String);
const TextField = Schema.optionalKey(NullableText);
const DecimalText = Schema.String.check(
  Schema.makeFilter((value) => Option.isSome(BigDecimal.fromString(value)), {
    expected: "a decimal string",
  }),
);

// The domain contracts leave some record fields open. Check the fields the demo reads.
const decodeContact = Schema.decodeUnknownResult(
  Schema.Struct({
    roles: ContactRole.pipe(Schema.Array, Schema.NullOr, Schema.optionalKey),
    name: TextField,
    ico: TextField,
    dic: TextField,
    legalForm: TextField,
    address: Schema.Struct({
      street: TextField,
      city: TextField,
      postalCode: TextField,
      country: TextField,
    }).pipe(Schema.NullOr, Schema.optionalKey),
    billingEmails: Schema.String.pipe(Schema.Array, Schema.NullOr, Schema.optionalKey),
    phone: TextField,
    note: TextField,
    defaults: ContactDefaults.pipe(Schema.NullOr, Schema.optionalKey),
  }),
);

const decodeFromIco = Schema.decodeUnknownResult(FromIcoInput);

const decodePriceListItem = Schema.decodeUnknownResult(
  Schema.Struct({
    name: TextField,
    description: TextField,
    unit: TextField,
    unitPrice: Schema.optionalKey(DecimalText),
    currency: CurrencyCode.pipe(Schema.NullOr, Schema.optionalKey),
    vat: VatTreatment.pipe(Schema.NullOr, Schema.optionalKey),
  }),
);

const ExpenseVatInput = Schema.Struct({
  treatment: VatTreatment,
  base: DecimalText,
  vat: Schema.optionalKey(DecimalText),
  selfAssessed: Schema.Literals(["standard", "reduced"]).pipe(Schema.NullOr, Schema.optionalKey),
});

const ExpenseDeductibility = Schema.Union([
  Schema.Literals(["full", "none"]),
  Schema.Struct({ partial: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99 })) }),
]);

const ExpenseDateField = IsoDate.pipe(Schema.NullOr, Schema.optionalKey);
const decodeExpense = Schema.decodeUnknownResult(
  Schema.Struct({
    status: Schema.optionalKey(ExpenseStatus),
    supplier: ExpenseSupplierRef.pipe(Schema.NullOr, Schema.optionalKey),
    supplierDocumentNumber: TextField,
    variableSymbol: TextField,
    issuedOn: ExpenseDateField,
    taxableSupplyOn: ExpenseDateField,
    dueOn: ExpenseDateField,
    currency: CurrencyCode.pipe(Schema.NullOr, Schema.optionalKey),
    total: DecimalText.pipe(Schema.NullOr, Schema.optionalKey),
    vat: ExpenseVatInput.pipe(Schema.Array, Schema.NullOr, Schema.optionalKey),
    deductibility: Schema.optionalKey(ExpenseDeductibility),
    category: TextField,
    tags: Schema.String.pipe(Schema.Array, Schema.NullOr, Schema.optionalKey),
    note: TextField,
  }),
);

const malformedBody = () =>
  status(422, {
    _tag: "Invalid",
    issues: [{ path: [], code: "request.malformed" }],
  });

const expenseSupplier = (
  store: DemoStore,
  supplier: ExpenseSupplierRef | null | undefined,
): DemoExpense["supplier"] => {
  if (supplier === null || supplier === undefined) return null;
  if ("manual" in supplier) {
    const { name, ico = null, dic = null, country = null } = supplier.manual;
    return { contactId: null, name, ico, dic, country };
  }
  if ("contact" in supplier) {
    const contact = Option.getOrUndefined(
      Arr.findFirst(store.contacts, ({ id }) => id === supplier.contact),
    );
    if (contact !== undefined) {
      return {
        contactId: contact.id,
        name: contact.name,
        ico: contact.ico,
        dic: contact.dic,
        country: contact.address.country,
      };
    }
  }
  return null;
};

const toExpenseSummary = (e: DemoExpense) => ({
  id: e.id,
  revision: e.revision,
  status: e.status,
  supplierContactId: e.supplier?.contactId ?? null,
  supplierName: e.supplier?.name ?? null,
  supplierDocumentNumber: e.supplierDocumentNumber,
  variableSymbol: e.variableSymbol,
  issuedOn: e.issuedOn,
  total: e.total,
  currency: e.currency,
  category: e.category,
  tags: e.tags,
  attachments: e.attachments.length,
  settlement: e.payment.settlement,
});

// --- Report fixtures -----------------------------------------------------------------------------

const buildExpensesReport = (
  store: DemoStore,
  period: { readonly from: string; readonly to: string },
  groupBy?: string,
) => ({
  report: "expenses",
  period,
  groupBy: groupBy ?? "month",
  rows: [
    {
      key: groupBy === "category" ? "Hardware" : "2026-10",
      label: groupBy === "category" ? "Hardware" : null,
      count: 2,
      net: { amount: "32000.00", currency: "CZK" },
      vat: { amount: "6720.00", currency: "CZK" },
      gross: { amount: "38720.00", currency: "CZK" },
      original: null,
    },
    {
      key: groupBy === "category" ? "Cloud & Hosting" : "2026-11",
      label: groupBy === "category" ? "Cloud & Hosting" : null,
      count: 2,
      net: { amount: "23024.00", currency: "CZK" },
      vat: { amount: "4200.00", currency: "CZK" },
      gross: { amount: "27224.00", currency: "CZK" },
      original: null,
    },
  ],
  totals: {
    count: 4,
    net: { amount: "55024.00", currency: "CZK" },
    vat: { amount: "10920.00", currency: "CZK" },
    gross: { amount: "65944.00", currency: "CZK" },
  },
  incomplete: Arr.filter(store.expenses, (e) => e.status === "incomplete").length,
});

const pickGroupValue = <T>(groupBy: string | undefined, contact: T, currency: T, month: T): T => {
  if (groupBy === "contact") return contact;
  if (groupBy === "currency") return currency;
  return month;
};

const buildRevenueReport = (
  period: { readonly from: string; readonly to: string },
  groupBy?: string,
) => ({
  report: "revenue",
  period,
  groupBy: groupBy ?? "month",
  rows: [
    {
      key: pickGroupValue(groupBy, demoId(201), "EUR", "2026-09"),
      label: pickGroupValue<string | null>(groupBy, "Nordic Craft s.r.o.", "EUR", null),
      count: 3,
      net: { amount: "165000.00", currency: "CZK" },
      vat: { amount: "34650.00", currency: "CZK" },
      gross: { amount: "199650.00", currency: "CZK" },
      original: groupBy === "currency" ? { amount: "7922.62", currency: "EUR" } : null,
    },
    {
      key: pickGroupValue(groupBy, demoId(203), "CZK", "2026-10"),
      label: pickGroupValue<string | null>(groupBy, "Studio Křivánek s.r.o.", "CZK", null),
      count: 4,
      net: { amount: "198000.00", currency: "CZK" },
      vat: { amount: "41580.00", currency: "CZK" },
      gross: { amount: "239580.00", currency: "CZK" },
      original: groupBy === "currency" ? { amount: "239580.00", currency: "CZK" } : null,
    },
    {
      key: pickGroupValue(groupBy, "other", "USD", "2026-11"),
      label: pickGroupValue<string | null>(groupBy, "Ostatní klienti", "USD", null),
      count: 5,
      net: { amount: "242000.00", currency: "CZK" },
      vat: { amount: "50820.00", currency: "CZK" },
      gross: { amount: "292820.00", currency: "CZK" },
      original: groupBy === "currency" ? { amount: "12460.00", currency: "USD" } : null,
    },
  ],
  totals: {
    count: 12,
    net: { amount: "605000.00", currency: "CZK" },
    vat: { amount: "127050.00", currency: "CZK" },
    gross: { amount: "732050.00", currency: "CZK" },
  },
});

const sumCzk = (amounts: ReadonlyArray<string>): string => {
  const zero = BigDecimal.fromNumberUnsafe(0);
  const total = Arr.reduce(amounts, zero, (acc, value) =>
    BigDecimal.sum(
      acc,
      Option.getOrElse(BigDecimal.fromString(value), () => zero),
    ),
  );
  return BigDecimal.format(BigDecimal.round(total, { scale: 2, mode: "half-from-zero" }));
};

interface DemoReceivableDocument {
  readonly id: string;
  readonly kind: string;
  readonly number: string;
  readonly contact: { readonly id: string; readonly name: string };
  readonly currency: string;
  readonly dueOn: string;
  readonly daysOverdue: number;
  readonly outstanding: { readonly amount: string; readonly currency: string };
  readonly outstandingCzk: { readonly amount: string; readonly currency: string };
}

interface DemoReceivableBucket {
  readonly bucket: string;
  readonly documents: ReadonlyArray<DemoReceivableDocument>;
}

const demoReceivableBuckets: ReadonlyArray<DemoReceivableBucket> = [
  {
    bucket: "not_due",
    documents: [
      {
        id: demoId(601),
        kind: "invoice",
        number: "2026-0042",
        contact: { id: demoId(201), name: "Nordic Craft s.r.o." },
        currency: "CZK",
        dueOn: "2026-12-05",
        daysOverdue: 0,
        outstanding: { amount: "58685.00", currency: "CZK" },
        outstandingCzk: { amount: "58685.00", currency: "CZK" },
      },
    ],
  },
  {
    bucket: "1_30",
    documents: [
      {
        id: demoId(602),
        kind: "invoice",
        number: "2026-0041",
        contact: { id: demoId(201), name: "Nordic Craft s.r.o." },
        currency: "EUR",
        dueOn: "2026-11-12",
        daysOverdue: 12,
        outstanding: { amount: "2450.00", currency: "EUR" },
        outstandingCzk: { amount: "61740.00", currency: "CZK" },
      },
      {
        id: demoId(603),
        kind: "invoice",
        number: "2026-0038",
        contact: { id: demoId(203), name: "Studio Křivánek s.r.o." },
        currency: "CZK",
        dueOn: "2026-11-20",
        daysOverdue: 4,
        outstanding: { amount: "18150.00", currency: "CZK" },
        outstandingCzk: { amount: "18150.00", currency: "CZK" },
      },
    ],
  },
];

const buildReceivablesReport = (
  period: { readonly from: string; readonly to: string },
  contactId?: string,
) => {
  const buckets = Arr.map(demoReceivableBuckets, ({ bucket, documents }) => {
    const matched =
      contactId === undefined
        ? documents
        : Arr.filter(documents, (doc) => doc.contact.id === contactId);
    const total = sumCzk(Arr.map(matched, (doc) => doc.outstandingCzk.amount));
    return {
      bucket,
      count: matched.length,
      total: { amount: total, currency: "CZK" },
      documents: matched,
    };
  });
  const allDocs = Arr.flatMap(buckets, (b) => b.documents);
  const overdueDocs = Arr.filter(allDocs, (doc) => doc.daysOverdue > 0);
  return {
    report: "receivables",
    period,
    asOf: period.to,
    buckets,
    total: {
      amount: sumCzk(Arr.map(allDocs, (doc) => doc.outstandingCzk.amount)),
      currency: "CZK",
    },
    overdue: {
      total: {
        amount: sumCzk(Arr.map(overdueDocs, (doc) => doc.outstandingCzk.amount)),
        currency: "CZK",
      },
      count: overdueDocs.length,
    },
  };
};

const buildDemoReport = (
  store: DemoStore,
  report: string,
  from: string,
  to: string,
  groupBy?: string,
  contactId?: string,
) => {
  const period = { from, to };
  switch (report) {
    case "expenses":
      return buildExpensesReport(store, period, groupBy);
    case "cashflow":
      return {
        report: "cashflow",
        period,
        points: [
          {
            month: "2026-09",
            in: { amount: "145000.00", currency: "CZK" },
            out: { amount: "31200.00", currency: "CZK" },
            net: { amount: "113800.00", currency: "CZK" },
          },
          {
            month: "2026-10",
            in: { amount: "182500.00", currency: "CZK" },
            out: { amount: "38720.00", currency: "CZK" },
            net: { amount: "143780.00", currency: "CZK" },
          },
          {
            month: "2026-11",
            in: { amount: "128400.00", currency: "CZK" },
            out: { amount: "24200.00", currency: "CZK" },
            net: { amount: "104200.00", currency: "CZK" },
          },
        ],
        totals: {
          in: { amount: "455900.00", currency: "CZK" },
          out: { amount: "94120.00", currency: "CZK" },
          net: { amount: "361780.00", currency: "CZK" },
        },
      };
    case "receivables":
      return buildReceivablesReport(period, contactId);
    case "vat_summary":
      return {
        report: "vat_summary",
        period,
        output: [
          {
            month: "2026-11",
            treatment: "standard",
            ratePercent: "21",
            base: { amount: "380000.00", currency: "CZK" },
            vat: { amount: "79800.00", currency: "CZK" },
            documents: [
              { _tag: "Document", id: demoId(601) },
              { _tag: "Document", id: demoId(603) },
            ],
          },
          {
            month: "2026-11",
            treatment: "reverse_charge",
            ratePercent: "21",
            base: { amount: "3024.00", currency: "CZK" },
            vat: { amount: "635.04", currency: "CZK" },
            documents: [{ _tag: "Expense", id: demoId(402) }],
          },
        ],
        input: [
          {
            month: "2026-11",
            treatment: "standard",
            ratePercent: "21",
            base: { amount: "20000.00", currency: "CZK" },
            vat: { amount: "4200.00", currency: "CZK" },
            documents: [{ _tag: "Expense", id: demoId(401) }],
          },
          {
            month: "2026-11",
            treatment: "reverse_charge",
            ratePercent: "21",
            base: { amount: "3024.00", currency: "CZK" },
            vat: { amount: "635.04", currency: "CZK" },
            documents: [{ _tag: "Expense", id: demoId(402) }],
          },
        ],
        totals: {
          output: { amount: "80435.04", currency: "CZK" },
          input: { amount: "4835.04", currency: "CZK" },
          payable: { amount: "75600.00", currency: "CZK" },
        },
      };
    case "profit":
      return {
        report: "profit",
        period,
        rows: [
          {
            month: "2026-10",
            revenue: { amount: "198000.00", currency: "CZK" },
            expenses: { amount: "32000.00", currency: "CZK" },
            profit: { amount: "166000.00", currency: "CZK" },
          },
          {
            month: "2026-11",
            revenue: { amount: "242000.00", currency: "CZK" },
            expenses: { amount: "23024.00", currency: "CZK" },
            profit: { amount: "218976.00", currency: "CZK" },
          },
        ],
        totals: {
          revenue: { amount: "440000.00", currency: "CZK" },
          expenses: { amount: "55024.00", currency: "CZK" },
          profit: { amount: "384976.00", currency: "CZK" },
        },
      };
    default:
      return buildRevenueReport(period, groupBy);
  }
};

// --- Routes --------------------------------------------------------------------------------------

const listContacts =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const text = Str.toLowerCase(Str.trim(req.query.get("text") ?? ""));
    const ico = Str.trim(req.query.get("ico") ?? "");
    const role = req.query.get("role");
    const items = Arr.filter(store.contacts, (c) => {
      if (role !== null && !Arr.some(c.roles, (value) => value === role)) return false;
      if (ico !== "" && c.ico !== ico) return false;
      if (text === "") return true;
      return (
        Str.includes(text)(Str.toLowerCase(c.name)) ||
        Str.includes(text)(c.ico ?? "") ||
        Arr.some(c.billingEmails, (e) => Str.includes(text)(Str.toLowerCase(e)))
      );
    });
    return { items, nextCursor: null };
  };

const createContact =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const decoded = decodeContact(req.body ?? {});
    if (decoded._tag === "Failure") return malformedBody();
    const body = decoded.success;
    const created: DemoContact = {
      id: store.nextId(),
      roles: body.roles ?? ["customer"],
      name: body.name ?? "Nový kontakt",
      ico: body.ico ?? null,
      dic: body.dic ?? null,
      legalForm: body.legalForm ?? null,
      address: {
        street: body.address?.street ?? null,
        city: body.address?.city ?? null,
        postalCode: body.address?.postalCode ?? null,
        country: body.address?.country ?? "CZ",
      },
      billingEmails: body.billingEmails ?? [],
      phone: body.phone ?? null,
      note: body.note ?? null,
      defaults: body.defaults ?? {
        reminderPolicy: { mode: "inherit" },
      },
      registryFetchedAt: null,
      archived: false,
      revision: 1,
    };
    store.contacts.unshift(created);
    return status(201, created);
  };

const updateContact =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const idx = Option.getOrElse(
      Arr.findFirstIndex(store.contacts, (c) => c.id === req.params["contactId"]),
      () => -1,
    );
    const existing = store.contacts[idx];
    if (existing === undefined) {
      return status(404, { _tag: "NotFound", entity: "Contact", id: req.params["contactId"] });
    }
    const decoded = decodeContact(req.body ?? {});
    if (decoded._tag === "Failure") return malformedBody();
    const {
      roles,
      name,
      ico = existing.ico,
      dic = existing.dic,
      legalForm = existing.legalForm,
      address,
      billingEmails,
      phone = existing.phone,
      note = existing.note,
      defaults,
    } = decoded.success;
    const updated: DemoContact = {
      ...existing,
      roles: roles ?? existing.roles,
      name: name ?? existing.name,
      ico,
      dic,
      legalForm,
      address: {
        ...existing.address,
        ...address,
        country: address?.country ?? existing.address.country,
      },
      billingEmails: billingEmails ?? existing.billingEmails,
      phone,
      note,
      defaults: defaults ?? existing.defaults,
      revision: existing.revision + 1,
    };
    store.contacts[idx] = updated;
    return updated;
  };

const contactFromIco =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const decoded = decodeFromIco(req.body);
    if (decoded._tag === "Failure") return malformedBody();
    const ico = Str.replace(/\s/g, "")(decoded.success.ico);
    const existing = Option.getOrUndefined(Arr.findFirst(store.contacts, (c) => c.ico === ico));
    if (existing !== undefined) {
      existing.registryFetchedAt = nowIso();
      return existing;
    }
    const created: DemoContact = {
      id: store.nextId(),
      roles: [decoded.success.role ?? "customer"],
      name: `ARES Společnost ${ico} s.r.o.`,
      ico,
      dic: `CZ${ico}`,
      legalForm: "Společnost s ručením omezeným",
      address: {
        street: "Václavské náměstí 1",
        city: "Praha 1",
        postalCode: "110 00",
        country: "CZ",
      },
      billingEmails: [],
      phone: null,
      note: null,
      defaults: { reminderPolicy: { mode: "inherit" } },
      registryFetchedAt: nowIso(),
      archived: false,
      revision: 1,
    };
    store.contacts.unshift(created);
    return created;
  };

const contactRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/contacts",
    respond: listContacts(store),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/contacts/:contactId",
    respond: (req) => {
      const found = Option.getOrUndefined(
        Arr.findFirst(store.contacts, (c) => c.id === req.params["contactId"]),
      );
      return (
        found ?? status(404, { _tag: "NotFound", entity: "Contact", id: req.params["contactId"] })
      );
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/contacts",
    respond: createContact(store),
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/contacts/:contactId",
    respond: updateContact(store),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/contacts/from-ico",
    respond: contactFromIco(store),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/contacts/:contactId/archive",
    respond: (req) => {
      const found = Option.getOrUndefined(
        Arr.findFirst(store.contacts, (c) => c.id === req.params["contactId"]),
      );
      if (found === undefined) {
        return status(404, { _tag: "NotFound", entity: "Contact", id: req.params["contactId"] });
      }
      found.archived = true;
    },
  },
];

const listPriceListItems =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const text = Str.toLowerCase(Str.trim(req.query.get("text") ?? ""));
    const includeArchived = req.query.get("includeArchived") === "true";
    return Arr.filter(store.priceListItems, (item) => {
      if (!includeArchived && item.archived) return false;
      if (text === "") return true;
      return (
        Str.includes(text)(Str.toLowerCase(item.name)) ||
        Str.includes(text)(Str.toLowerCase(item.description ?? ""))
      );
    });
  };

const updatePriceListItem =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const idx = Option.getOrElse(
      Arr.findFirstIndex(store.priceListItems, (i) => i.id === req.params["itemId"]),
      () => -1,
    );
    const existing = store.priceListItems[idx];
    if (existing === undefined) {
      return status(404, { _tag: "NotFound", entity: "PriceListItem", id: req.params["itemId"] });
    }
    const decoded = decodePriceListItem(req.body ?? {});
    if (decoded._tag === "Failure") return malformedBody();
    const {
      name,
      description = existing.description,
      unit = existing.unit,
      unitPrice = existing.unitPrice,
      currency,
      vat = existing.vat,
    } = decoded.success;
    const updated: DemoPriceListItem = {
      ...existing,
      name: name ?? existing.name,
      description,
      unit,
      unitPrice,
      currency: currency ?? existing.currency,
      vat,
      revision: existing.revision + 1,
    };
    store.priceListItems[idx] = updated;
    return updated;
  };

const priceListRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/price-list-items",
    respond: listPriceListItems(store),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/price-list-items",
    respond: (req) => {
      const decoded = decodePriceListItem(req.body ?? {});
      if (decoded._tag === "Failure") return malformedBody();
      const body = decoded.success;
      const created: DemoPriceListItem = {
        id: store.nextId(),
        name: body.name ?? "Položka",
        description: body.description ?? null,
        unit: body.unit ?? null,
        unitPrice: body.unitPrice ?? "0.00",
        currency: body.currency ?? "CZK",
        vat: body.vat ?? null,
        archived: false,
        revision: 1,
      };
      store.priceListItems.unshift(created);
      return status(201, created);
    },
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/price-list-items/:itemId",
    respond: updatePriceListItem(store),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/price-list-items/:itemId/archive",
    respond: (req) => {
      const found = Option.getOrUndefined(
        Arr.findFirst(store.priceListItems, (i) => i.id === req.params["itemId"]),
      );
      if (found === undefined) {
        return status(404, { _tag: "NotFound", entity: "PriceListItem", id: req.params["itemId"] });
      }
      found.archived = true;
    },
  },
];

const createExpense =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const decoded = decodeExpense(req.body ?? {});
    if (decoded._tag === "Failure") return malformedBody();
    const body = decoded.success;
    const now = nowIso();
    const { total = null } = body;
    const created: DemoExpense = {
      id: store.nextId(),
      revision: 1,
      status: body.status ?? "complete",
      supplier: expenseSupplier(store, body.supplier),
      supplierDocumentNumber: body.supplierDocumentNumber ?? null,
      variableSymbol: body.variableSymbol ?? null,
      issuedOn: body.issuedOn ?? null,
      taxableSupplyOn: body.taxableSupplyOn ?? null,
      dueOn: body.dueOn ?? null,
      currency: body.currency ?? null,
      total,
      vat:
        body.vat === null || body.vat === undefined
          ? null
          : Arr.map(body.vat, ({ treatment, base, vat = "0.00", selfAssessed = null }) => ({
              treatment,
              base,
              vat,
              selfAssessed,
            })),
      totals: null,
      selfAssessed: [],
      fx: null,
      totalCzk: total,
      deductibility: body.deductibility ?? "full",
      deductibleVat: null,
      deductibleVatCzk: null,
      category: body.category ?? null,
      tags: body.tags ?? [],
      note: body.note ?? null,
      attachments: [],
      payment: { settlement: "unpaid", paid: null, payments: 0 },
      createdAt: now,
      updatedAt: now,
    };
    store.expenses.unshift(created);
    return status(201, created);
  };

const updateExpense =
  (store: DemoStore): DemoRoute["respond"] =>
  (req) => {
    const idx = Option.getOrElse(
      Arr.findFirstIndex(store.expenses, (e) => e.id === req.params["expenseId"]),
      () => -1,
    );
    const existing = store.expenses[idx];
    if (existing === undefined) {
      return status(404, { _tag: "NotFound", entity: "Expense", id: req.params["expenseId"] });
    }
    const decoded = decodeExpense(req.body ?? {});
    if (decoded._tag === "Failure") return malformedBody();
    const {
      status: expenseStatus = existing.status,
      supplier,
      supplierDocumentNumber = existing.supplierDocumentNumber,
      variableSymbol = existing.variableSymbol,
      issuedOn = existing.issuedOn,
      taxableSupplyOn = existing.taxableSupplyOn,
      dueOn = existing.dueOn,
      currency = existing.currency,
      total = existing.total,
      category = existing.category,
      tags,
      note = existing.note,
    } = decoded.success;
    const updated: DemoExpense = {
      ...existing,
      revision: existing.revision + 1,
      status: expenseStatus,
      supplier: supplier === undefined ? existing.supplier : expenseSupplier(store, supplier),
      supplierDocumentNumber,
      variableSymbol,
      issuedOn,
      taxableSupplyOn,
      dueOn,
      currency,
      total,
      category,
      tags: tags ?? existing.tags,
      note,
      updatedAt: nowIso(),
    };
    store.expenses[idx] = updated;
    return updated;
  };

const expenseRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/expenses",
    respond: (req) => {
      const incomplete = req.query.get("incomplete") === "true";
      const supplierContactId = req.query.get("supplierContactId");
      const items = Arr.map(
        Arr.filter(
          store.expenses,
          (e) =>
            (!incomplete || e.status === "incomplete") &&
            (supplierContactId === null || e.supplier?.contactId === supplierContactId),
        ),
        toExpenseSummary,
      );
      return { items, nextCursor: null };
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/expenses",
    respond: createExpense(store),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/expenses/:expenseId",
    respond: (req) => {
      const found = Option.getOrUndefined(
        Arr.findFirst(store.expenses, (e) => e.id === req.params["expenseId"]),
      );
      return (
        found ?? status(404, { _tag: "NotFound", entity: "Expense", id: req.params["expenseId"] })
      );
    },
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/:workspaceId/expenses/:expenseId",
    respond: updateExpense(store),
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/expenses/:expenseId",
    respond: (req) => {
      const idx = Option.getOrElse(
        Arr.findFirstIndex(store.expenses, (e) => e.id === req.params["expenseId"]),
        () => -1,
      );
      if (idx < 0)
        return status(404, { _tag: "NotFound", entity: "Expense", id: req.params["expenseId"] });
      store.expenses.splice(idx, 1);
    },
  },
];

const expenseAttachmentRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/expenses/:expenseId/attachments",
    respond: (req) => {
      const exp = Option.getOrUndefined(
        Arr.findFirst(store.expenses, (e) => e.id === req.params["expenseId"]),
      );
      if (exp === undefined) {
        return status(404, { _tag: "NotFound", entity: "Expense", id: req.params["expenseId"] });
      }
      const att = {
        id: store.nextId(),
        expenseId: exp.id,
        name: "doklad-priloha.pdf",
        contentType: "application/pdf",
        bytes: 64200,
        sha256: "demo-sha256-upload",
        createdAt: nowIso(),
      };
      exp.attachments.push(att);
      exp.revision += 1;
      return status(201, { ...att, expenseRevision: exp.revision });
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/expenses/:expenseId/attachments/:attachmentId",
    respond: () => status(200, { ok: true }),
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/expenses/:expenseId/attachments/:attachmentId",
    respond: (req) => {
      const exp = Option.getOrUndefined(
        Arr.findFirst(store.expenses, (e) => e.id === req.params["expenseId"]),
      );
      if (exp === undefined) {
        return status(404, { _tag: "NotFound", entity: "Expense", id: req.params["expenseId"] });
      }
      exp.attachments = Arr.filter(exp.attachments, (a) => a.id !== req.params["attachmentId"]);
    },
  },
];

const FX_RATES = new Map([
  ["EUR", "25.20"],
  ["USD", "23.45"],
  ["GBP", "29.80"],
  ["PLN", "5.85"],
  ["CHF", "26.90"],
]);

const reportRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/expenses/:expenseId/payments",
    respond: (req) =>
      Arr.filter(store.expensePayments, (p) => p.target.expense === req.params["expenseId"]),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/reports/:report",
    respond: (req) =>
      buildDemoReport(
        store,
        req.params["report"] ?? "revenue",
        req.query.get("from") ?? "2026-01-01",
        req.query.get("to") ?? "2026-12-31",
        req.query.get("groupBy") ?? undefined,
        req.query.get("contactId") ?? undefined,
      ),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/reports/:report/export",
    respond: (req) => ({
      report: req.params["report"] ?? "revenue",
      format: req.query.get("format") ?? "csv",
      exported: true,
    }),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/fx-rates/:currency",
    respond: (req) => {
      const currency = req.params["currency"] ?? "EUR";
      return {
        currency,
        rate: FX_RATES.get(currency) ?? "25.00",
        quantity: 1,
        fixingDate: req.query.get("on") ?? "2026-11-24",
        source: "cnb",
      };
    },
  },
];

export const createRecordRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  ...contactRoutes(store),
  ...priceListRoutes(store),
  ...expenseRoutes(store),
  ...expenseAttachmentRoutes(store),
  ...reportRoutes(store),
];

export const routes: ReadonlyArray<DemoRoute> = createRecordRoutes(defaultDemoStore);
