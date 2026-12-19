/**
 * Demo API handlers for the `documents` page group (screens 08-12) plus unified workspace payment
 * routes. Backed by the shared `DemoStore` so mutations are visible across all demo route groups.
 */
import {
  IssueFromInputPayload,
  RecordPaymentInput,
  ScheduleInput,
  SendInput,
} from "@kvitbit/api-contract";
import {
  byLocale,
  DocumentInput,
  DocumentPatch,
  type Localized,
  TemplateInput,
} from "@kvitbit/domain";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type DemoRoute, status } from "./router";
import { demoId } from "./shell";
import {
  type DemoDocument,
  type DemoDocumentPayment,
  type DemoExpensePayment,
  type DemoStore,
  type DemoTemplate,
  defaultDemoStore,
  recomputeExpensePayment,
  toContactSnapshot,
} from "./store";

const DOC_1_ID = demoId(601);

const decodeDocumentInput = Schema.decodeUnknownOption(Schema.toCodecJson(DocumentInput));
const decodeIssueInput = Schema.decodeUnknownOption(Schema.toCodecJson(IssueFromInputPayload));
const decodeDocumentPatch = Schema.decodeUnknownOption(Schema.toCodecJson(DocumentPatch));
const decodeDelivery = Schema.decodeUnknownOption(SendInput);
const decodePayment = Schema.decodeUnknownOption(Schema.toCodecJson(RecordPaymentInput));
const templateCodec = Schema.toCodecJson(TemplateInput);
const decodeTemplate = Schema.decodeUnknownOption(templateCodec);
const encodeTemplate = Schema.encodeOption(templateCodec);
const decodeSchedule = Schema.decodeUnknownOption(ScheduleInput);

const nowIso = () => DateTime.formatIso(DateTime.nowUnsafe());

export const demoTemplates = (store: DemoStore = defaultDemoStore) =>
  Arr.filter(store.templates, (t) => !t.archived);

const toSummary = (doc: DemoDocument) => ({
  id: doc.id,
  kind: doc.kind,
  number: doc.number,
  status: doc.status,
  locked: doc.locked,
  settlement: doc.settlement,
  overdue: doc.overdue,
  revision: doc.revision,
  contact: { id: doc.contact.contactId, name: doc.contact.name },
  issuedOn: doc.dates.issuedOn,
  dueOn: doc.dates.dueOn,
  total: doc.totals.gross,
});

const dashboardDocument = (doc: DemoDocument) => ({
  id: doc.id,
  kind: doc.kind,
  number: doc.number,
  contact: { id: doc.contact.contactId, name: doc.contact.name },
});

const dashboardFixture = (initialDoc: DemoDocument) => ({
  period: { from: "2026-01-01", to: "2026-11-24" },
  revenue: { amount: "642500", currency: "CZK" },
  unpaid: { amount: "87120", currency: "CZK" },
  overdue: { total: { amount: "87120", currency: "CZK" }, count: 1 },
  expenses: { amount: "184200", currency: "CZK" },
  incompleteExpenses: 2,
  overdueDocuments: [
    {
      ...dashboardDocument(initialDoc),
      currency: "CZK",
      dueOn: "2026-10-29",
      daysOverdue: 26,
      outstanding: { amount: "87120", currency: "CZK" },
      outstandingCzk: { amount: "87120", currency: "CZK" },
    },
  ],
  recentActivity: [
    {
      id: "demo-dashboard-sent",
      kind: "sent",
      at: "2026-10-15T09:05:00Z",
      document: dashboardDocument(initialDoc),
    },
  ],
  cashflow: [
    {
      month: "2025-12",
      in: { amount: "52000", currency: "CZK" },
      out: { amount: "18000", currency: "CZK" },
      net: { amount: "34000", currency: "CZK" },
    },
    {
      month: "2026-01",
      in: { amount: "61000", currency: "CZK" },
      out: { amount: "21000", currency: "CZK" },
      net: { amount: "40000", currency: "CZK" },
    },
    {
      month: "2026-02",
      in: { amount: "48000", currency: "CZK" },
      out: { amount: "15000", currency: "CZK" },
      net: { amount: "33000", currency: "CZK" },
    },
    {
      month: "2026-03",
      in: { amount: "79000", currency: "CZK" },
      out: { amount: "24000", currency: "CZK" },
      net: { amount: "55000", currency: "CZK" },
    },
    {
      month: "2026-04",
      in: { amount: "64000", currency: "CZK" },
      out: { amount: "19000", currency: "CZK" },
      net: { amount: "45000", currency: "CZK" },
    },
    {
      month: "2026-05",
      in: { amount: "82000", currency: "CZK" },
      out: { amount: "22000", currency: "CZK" },
      net: { amount: "60000", currency: "CZK" },
    },
    {
      month: "2026-06",
      in: { amount: "55000", currency: "CZK" },
      out: { amount: "17000", currency: "CZK" },
      net: { amount: "38000", currency: "CZK" },
    },
    {
      month: "2026-07",
      in: { amount: "44000", currency: "CZK" },
      out: { amount: "14000", currency: "CZK" },
      net: { amount: "30000", currency: "CZK" },
    },
    {
      month: "2026-08",
      in: { amount: "68000", currency: "CZK" },
      out: { amount: "16000", currency: "CZK" },
      net: { amount: "52000", currency: "CZK" },
    },
    {
      month: "2026-09",
      in: { amount: "91000", currency: "CZK" },
      out: { amount: "26000", currency: "CZK" },
      net: { amount: "65000", currency: "CZK" },
    },
    {
      month: "2026-10",
      in: { amount: "74000", currency: "CZK" },
      out: { amount: "20000", currency: "CZK" },
      net: { amount: "54000", currency: "CZK" },
    },
    {
      month: "2026-11",
      in: { amount: "86520", currency: "CZK" },
      out: { amount: "21200", currency: "CZK" },
      net: { amount: "65320", currency: "CZK" },
    },
  ],
});

const findDemoDocument = (store: DemoStore, id: string | undefined) =>
  Option.getOrUndefined(Arr.findFirst(store.documents, (d) => d.id === id));

const notFound = (id: string | undefined) =>
  status(404, { _tag: "NotFound", entity: "Document", id });

const listDocuments =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ query }) => {
    const kind = query.get("kind");
    const docStatus = query.get("status");
    const settlement = query.get("settlement");
    const overdue = query.get("overdue");
    const text = Str.trim(Str.toLowerCase(query.get("text") ?? ""));
    const filtered = Arr.filter(store.documents, (d) => {
      if (kind !== null && d.kind !== kind) return false;
      if (docStatus !== null && d.status !== docStatus) return false;
      if (settlement !== null && d.settlement !== settlement) return false;
      if (overdue === "true" && !d.overdue) return false;
      if (
        text !== "" &&
        !Str.includes(text)(Str.toLowerCase(d.number ?? "")) &&
        !Str.includes(text)(Str.toLowerCase(d.contact.name))
      ) {
        return false;
      }
      return true;
    });
    return { items: Arr.map(filtered, toSummary), nextCursor: null };
  };

const buildCreatedDocument = (
  store: DemoStore,
  input: DocumentInput | undefined,
  issued: boolean,
): DemoDocument => {
  const contact =
    Option.getOrUndefined(Arr.findFirst(store.contacts, (c) => c.id === input?.contact)) ??
    store.contacts[0];
  const seq = store.nextSeq();
  const id = demoId(seq);
  const kind = input?.kind ?? "invoice";
  const issuedNumber = kind === "proforma" ? `ZF-2026-00${seq}` : `2026-00${seq}`;
  return {
    ...(store.documents[0] ?? store.initialDocument),
    id,
    kind,
    number: issued ? issuedNumber : null,
    status: issued ? "issued" : "draft",
    locked: false,
    settlement: "unpaid",
    overdue: false,
    revision: 1,
    contact: toContactSnapshot(contact),
    dates: {
      issuedOn: input?.issuedOn ?? "2026-11-24",
      taxableSupplyOn: input?.taxableSupplyOn ?? input?.issuedOn ?? "2026-11-24",
      dueOn: "2026-12-08",
    },
    related: [],
    share: null,
    deliveries: [],
  };
};

const createDraft =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ body }) => {
    const input = Option.getOrUndefined(decodeDocumentInput(body));
    const created = buildCreatedDocument(store, input, false);
    store.documents.unshift(created);
    return status(201, created);
  };

const issueNewDocument =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ body }) => {
    const input = Option.getOrUndefined(decodeIssueInput(body))?.input;
    const created = buildCreatedDocument(store, input, true);
    store.documents.unshift(created);
    return status(201, created);
  };

const documentCrudRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/documents",
    respond: listDocuments(store),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents",
    respond: createDraft(store),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/issue",
    respond: issueNewDocument(store),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId",
    respond: ({ params }) =>
      findDemoDocument(store, params["documentId"]) ?? notFound(params["documentId"]),
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId",
    respond: ({ params, body }) => {
      const found = findDemoDocument(store, params["documentId"]);
      if (found === undefined) return notFound(params["documentId"]);
      const patch = Option.getOrUndefined(decodeDocumentPatch(body));
      if (patch?.number !== undefined) found.number = patch.number;
      found.revision += 1;
      return found;
    },
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId",
    respond: ({ params }) => {
      const idx = Option.getOrUndefined(
        Arr.findFirstIndex(store.documents, (d) => d.id === params["documentId"]),
      );
      if (idx !== undefined) store.documents.splice(idx, 1);
    },
  },
];

const mutateDocument = (
  store: DemoStore,
  id: string | undefined,
  update: (doc: DemoDocument) => unknown,
) => {
  const found = findDemoDocument(store, id);
  if (found === undefined) return notFound(id);
  return update(found);
};

const documentLifecycleRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/issue",
    respond: ({ params }) =>
      mutateDocument(store, params["documentId"], (found) => {
        found.status = "issued";
        const seq = store.nextSeq();
        found.number = found.kind === "proforma" ? `ZF-2026-00${seq}` : `2026-00${seq}`;
        found.revision += 1;
        return found;
      }),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/lock",
    respond: ({ params }) =>
      mutateDocument(store, params["documentId"], (found) => {
        found.locked = true;
        found.revision += 1;
        return found;
      }),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/unlock",
    respond: ({ params }) =>
      mutateDocument(store, params["documentId"], (found) => {
        found.locked = false;
        found.revision += 1;
        return found;
      }),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/cancel",
    respond: ({ params }) =>
      mutateDocument(store, params["documentId"], (found) => {
        found.status = "cancelled";
        found.revision += 1;
        return { document: found, creditNote: null };
      }),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/credit-notes",
    respond: ({ params }) =>
      mutateDocument(store, params["documentId"], (orig) => {
        const id = store.nextId();
        const number = `OD-2026-00${store.nextSeq()}`;
        const cn: DemoDocument = {
          ...orig,
          id,
          kind: "credit_note",
          number,
          status: "issued",
          locked: false,
          settlement: "paid",
          overdue: false,
          revision: 1,
          related: [
            { relation: "corrects", id: orig.id, kind: orig.kind, number: orig.number ?? "" },
          ],
        };
        orig.related = [
          ...orig.related,
          { relation: "corrected_by", id, kind: "credit_note", number },
        ];
        store.documents.unshift(cn);
        return status(201, cn);
      }),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/final-invoice",
    respond: ({ params }) =>
      mutateDocument(store, params["documentId"], (proforma) => {
        const id = store.nextId();
        const number = `2026-00${store.nextSeq()}`;
        const fi: DemoDocument = {
          ...proforma,
          id,
          kind: "invoice",
          number,
          status: "issued",
          locked: false,
          settlement: "paid",
          overdue: false,
          revision: 1,
          taxDocument: true,
          related: [
            {
              relation: "advance_of",
              id: proforma.id,
              kind: "proforma",
              number: proforma.number ?? "",
            },
          ],
        };
        proforma.related = [
          ...proforma.related,
          { relation: "final_invoice_for", id, kind: "invoice", number },
        ];
        store.documents.unshift(fi);
        return status(201, fi);
      }),
  },
];

const DELIVERY_SUBJECT: Localized<string> = {
  cs: "Doklad",
  en: "Document",
  pl: "Dokument",
  sk: "Doklad",
  uk: "Документ",
  vi: "Chứng từ",
};

// Previews only compute the would-be result; they never change demo state.
const documentPreviewRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/deliveries/preview",
    respond: ({ params, body }) => {
      const found = findDemoDocument(store, params["documentId"]);
      if (found === undefined) return notFound(params["documentId"]);
      const input = Option.getOrUndefined(decodeDelivery(body));
      const purpose = input?.purpose ?? "document";
      const language = input?.language ?? "cs";
      const number = found.number ?? "";
      return {
        purpose,
        to: [...(input?.to ?? found.contact.billingEmails)],
        language,
        subject: `${byLocale(language, DELIVERY_SUBJECT)} ${number}`,
        attachments: [{ filename: `${number}.pdf`, contentType: "application/pdf" }],
        armsReminders: purpose === "document" && (input?.reminders ?? true),
      };
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/final-invoice/preview",
    respond: ({ params }) => {
      const found = findDemoDocument(store, params["documentId"]);
      if (found === undefined) return notFound(params["documentId"]);
      return { ...found, kind: "invoice", number: null, status: "draft", taxDocument: true };
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/credit-notes/preview",
    respond: ({ params }) => {
      const found = findDemoDocument(store, params["documentId"]);
      if (found === undefined) return notFound(params["documentId"]);
      return { ...found, kind: "credit_note", number: null, status: "draft" };
    },
  },
];

const deliveryAndHistoryRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/deliveries",
    respond: ({ params, body }) => {
      const found = findDemoDocument(store, params["documentId"]);
      const deliveryId = store.nextId();
      if (found !== undefined) {
        const input = Option.getOrUndefined(decodeDelivery(body));
        found.deliveries = [
          {
            id: deliveryId,
            to: [...(input?.to ?? found.contact.billingEmails)],
            purpose: input?.purpose ?? "document",
            status: "queued",
            at: "2026-11-24T13:00:00Z",
          },
          ...found.deliveries,
        ];
      }
      return status(202, { deliveryId, status: "queued" });
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/history",
    respond: ({ params }) => [
      {
        id: demoId(910),
        at: "2026-10-15T09:00:00Z",
        actor: { _tag: "Member", userId: demoId(1), channel: "web", client: null },
        subject: { entity: "Document", id: params["documentId"] ?? DOC_1_ID },
        action: "document.issue",
        revision: 1,
        changes: [],
        reason: null,
      },
    ],
  },
];

const documentShareRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/share-link",
    respond: ({ params }) => {
      const found = findDemoDocument(store, params["documentId"]);
      const url = `https://kvitbit.com/i/demo-${params["documentId"]}`;
      if (found !== undefined) found.share = { url, views: 0, lastViewedAt: null };
      return { url };
    },
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/share-link",
    respond: ({ params }) => {
      const found = findDemoDocument(store, params["documentId"]);
      if (found !== undefined) found.share = null;
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/share-link/views",
    respond: () => ({
      items: [
        { id: demoId(920), kind: "view", at: "2026-11-20T10:15:00Z", device: "desktop" },
        { id: demoId(921), kind: "download", at: "2026-11-20T10:16:00Z", device: "desktop" },
      ],
      nextCursor: null,
    }),
  },
];

const recordExpensePayment = (store: DemoStore, input: RecordPaymentInput) => {
  const expenseId = "expense" in input.target ? input.target.expense : "";
  const exp = Option.getOrUndefined(Arr.findFirst(store.expenses, (e) => e.id === expenseId));
  if (exp === undefined) {
    return status(404, { _tag: "NotFound", entity: "Expense", id: expenseId });
  }
  const amount =
    input.amount === undefined
      ? { amount: exp.total ?? "0.00", currency: exp.currency ?? "CZK" }
      : { amount: BigDecimal.format(input.amount.amount), currency: input.amount.currency };
  const payment: DemoExpensePayment = {
    id: store.nextId(),
    revision: 1,
    target: { expense: exp.id },
    amount,
    paidOn: input.paidOn ?? Str.slice(0, 10)(nowIso()),
    method: input.method ?? "bank_transfer",
    note: input.note ?? null,
    taxDocument: null,
    bankMovementId: null,
    createdAt: nowIso(),
  };
  store.expensePayments.unshift(payment);
  recomputeExpensePayment({ store, expense: exp });
  return status(201, {
    payment,
    settlement: exp.payment.settlement === "unpaid" ? "paid" : exp.payment.settlement,
    issued: [],
  });
};

const recordDocumentPayment = (store: DemoStore, input: RecordPaymentInput | undefined) => {
  const docId =
    input !== undefined && "document" in input.target ? input.target.document : undefined;
  const doc = findDemoDocument(store, docId);
  const amount = input?.amount;
  const payment: DemoDocumentPayment = {
    id: store.nextId(),
    revision: 1,
    target: { document: docId },
    amount:
      amount === undefined
        ? (doc?.totals.gross ?? { amount: "1000", currency: "CZK" })
        : { amount: BigDecimal.format(amount.amount), currency: amount.currency },
    paidOn: input?.paidOn ?? "2026-11-24",
    method: input?.method ?? "bank_transfer",
    note: input?.note ?? null,
    taxDocument: null,
    bankMovementId: null,
    createdAt: "2026-11-24T13:10:00Z",
  };
  const issued: Array<DemoDocument> = [];
  if (doc !== undefined) {
    doc.settlement = "paid";
    doc.overdue = false;
    doc.revision += 1;
    if (doc.kind === "proforma") {
      const ptd: DemoDocument = {
        ...doc,
        id: store.nextId(),
        kind: "payment_tax_document",
        number: `DD-2026-00${store.nextSeq()}`,
        taxDocument: true,
        related: [
          { relation: "advance_of", id: doc.id, kind: "proforma", number: doc.number ?? "" },
        ],
      };
      payment.taxDocument = ptd.id;
      store.documents.unshift(ptd);
      issued.push(ptd);
    }
  }
  store.documentPayments.unshift(payment);
  return status(201, { payment, settlement: "paid", issued });
};

const recordPayment =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ body }) => {
    const input = Option.getOrUndefined(decodePayment(body));
    if (input !== undefined && "expense" in input.target) {
      return recordExpensePayment(store, input);
    }
    return recordDocumentPayment(store, input);
  };

const removePayment =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ params }) => {
    const paymentId = params["paymentId"];
    const docIdx = Option.getOrUndefined(
      Arr.findFirstIndex(store.documentPayments, (p) => p.id === paymentId),
    );
    if (docIdx !== undefined) {
      store.documentPayments.splice(docIdx, 1);
      return;
    }
    const expIdx = Option.getOrUndefined(
      Arr.findFirstIndex(store.expensePayments, (p) => p.id === paymentId),
    );
    if (expIdx === undefined) {
      return status(404, { _tag: "NotFound", entity: "Payment", id: paymentId });
    }
    const [removed] = store.expensePayments.splice(expIdx, 1);
    const exp =
      removed === undefined
        ? undefined
        : Option.getOrUndefined(
            Arr.findFirst(store.expenses, (e) => e.id === removed.target.expense),
          );
    if (exp !== undefined) recomputeExpensePayment({ store, expense: exp });
  };

const paymentRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/documents/:documentId/payments",
    respond: ({ params }) =>
      Arr.filter(store.documentPayments, (p) => p.target.document === params["documentId"]),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/payments",
    respond: recordPayment(store),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/payments/:paymentId/remove",
    respond: removePayment(store),
  },
];

const findTemplate = (store: DemoStore, id: string | undefined) =>
  Option.getOrUndefined(Arr.findFirst(store.templates, (t) => t.id === id));

const templateNotFound = (id: string | undefined) =>
  status(404, { _tag: "NotFound", entity: "Template", id });

const templateRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/templates",
    respond: () => demoTemplates(store),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId",
    respond: ({ params }) =>
      findTemplate(store, params["templateId"]) ?? templateNotFound(params["templateId"]),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/templates",
    respond: ({ body }) => {
      const input = Option.getOrUndefined(decodeTemplate(body));
      const created: DemoTemplate = {
        id: store.nextId(),
        name: input?.name ?? "Šablona",
        revision: 1,
        archived: false,
        input: input === undefined ? {} : Option.getOrElse(encodeTemplate(input), () => ({})),
        schedule: null,
      };
      store.templates.unshift(created);
      return status(201, created);
    },
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId",
    respond: ({ params, body }) => {
      const found = findTemplate(store, params["templateId"]);
      if (found === undefined) return templateNotFound(params["templateId"]);
      const input = Option.getOrUndefined(decodeTemplate(body));
      found.name = input?.name ?? found.name;
      found.input = input === undefined ? {} : Option.getOrElse(encodeTemplate(input), () => ({}));
      found.revision += 1;
      return found;
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId/archive",
    respond: ({ params }) => {
      const found = findTemplate(store, params["templateId"]);
      if (found !== undefined) found.archived = true;
    },
  },
];

const decodeJsonObject = Schema.decodeUnknownOption(Schema.JsonObject);

const decodePreviewUsePatch = Schema.decodeUnknownOption(
  Schema.Struct({
    patch: Schema.optionalKey(Schema.JsonObject),
  }),
);

const previewUseSeed = (
  input: Schema.Json,
  patch: Schema.JsonObject | undefined,
): Schema.JsonObject => {
  const base: Record<string, Schema.Json> = {};
  const decodedBase = Option.getOrUndefined(decodeJsonObject(input));
  if (decodedBase !== undefined) {
    for (const [key, value] of Rec.toEntries(decodedBase)) {
      if (value !== undefined) base[key] = value;
    }
  }
  if (patch !== undefined) {
    for (const [key, value] of Rec.toEntries(patch)) {
      if (value !== undefined) base[key] = value;
    }
  }
  return base;
};

const recurringTemplateRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId/schedule",
    respond: ({ params, body }) => {
      const found = findTemplate(store, params["templateId"]);
      if (found === undefined) return templateNotFound(params["templateId"]);
      const input = Option.getOrUndefined(decodeSchedule(body));
      found.schedule = {
        id: found.schedule?.id ?? store.nextId(),
        every: input?.every ?? { months: 1 },
        startOn: input?.startOn ?? "2026-12-01",
        endOn: input?.endOn ?? null,
        issueAs: input?.issueAs ?? "invoice",
        autoSend: input?.autoSend ?? false,
        nextOccurrence: input?.startOn ?? "2026-12-01",
        paused: false,
        pausedReason: null,
        pausedError: null,
      };
      found.revision += 1;
      return found;
    },
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId/schedule",
    respond: ({ params }) => {
      const found = findTemplate(store, params["templateId"]);
      if (found === undefined) return templateNotFound(params["templateId"]);
      found.schedule = null;
      found.revision += 1;
      return found;
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId/resume",
    respond: ({ params }) => {
      const found = findTemplate(store, params["templateId"]);
      if (found === undefined) return templateNotFound(params["templateId"]);
      if (found.schedule !== null) {
        found.schedule.paused = false;
        found.schedule.pausedReason = null;
        found.schedule.pausedError = null;
      }
      found.revision += 1;
      return found;
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId/runs",
    respond: ({ params }) => ({
      items: store.runsByTemplate.get(params["templateId"] ?? "") ?? [],
      nextCursor: null,
    }),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId/preview-use",
    respond: ({ params, body }) => {
      const found = findTemplate(store, params["templateId"]);
      if (found === undefined) return templateNotFound(params["templateId"]);
      if (found.archived) {
        return status(409, { _tag: "Conflict", reason: "illegal_transition" });
      }
      return previewUseSeed(found.input, Option.getOrUndefined(decodePreviewUsePatch(body))?.patch);
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/templates/:templateId/documents",
    respond: () => status(201, store.documents[3] ?? store.documents[0]),
  },
];

export const createDocumentRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/reports/dashboard",
    respond: () => dashboardFixture(store.initialDocument),
  },
  ...documentCrudRoutes(store),
  ...documentLifecycleRoutes(store),
  ...documentPreviewRoutes(store),
  ...deliveryAndHistoryRoutes(store),
  ...documentShareRoutes(store),
  ...paymentRoutes(store),
  ...templateRoutes(store),
  ...recurringTemplateRoutes(store),
];

export const routes: ReadonlyArray<DemoRoute> = createDocumentRoutes(defaultDemoStore);
