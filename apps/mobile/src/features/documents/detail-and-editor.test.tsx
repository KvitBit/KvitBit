import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import {
  ContactId,
  DocumentId,
  DocumentView,
  LineId,
  TemplateId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act, type ReactNode } from "react";
import {
  fakeTransfer,
  useFakeTransfer as registerFakeTransfer,
} from "../../platform/transfer/testing";
import { ApiProvider } from "../../runtime/api-provider-view";
import type { ApiRunner } from "../../runtime/api-runtime";
import { SessionProvider } from "../../session/session-provider";
import { tokenStore } from "../../session/token-store";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { lookupResponse } from "../../testing/lookups";
import { SignedInFixture, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { parseLineView } from "./codecs";
import type { CreditNoteFormValues } from "./credit-form";
import { reactEventHandler } from "./react-event.test-utils";
import { uiShim } from "./test-ui-shim";

interface MountedApi {
  current?: ApiRunner;
}

const pushed: string[] = [];
const replaced: string[] = [];
let mockParams: Record<string, string> = {};
const copiedStrings: string[] = [];
let clipboardAvailable = true;
const overlay = recordedOverlay();

mock.module("expo-router", () => ({
  ...expoRouterStandIn({
    useLocalSearchParams: () => mockParams,
  }),
  router: {
    push: (href: string) => pushed.push(href),
    replace: (href: string) => replaced.push(href),
    back: () => undefined,
    canGoBack: () => true,
  },
}));

mock.module("expo-clipboard", () => ({
  setStringAsync: (value: string) =>
    Effect.sync(() => {
      if (clipboardAvailable) copiedStrings.push(value);
      return clipboardAvailable;
    }).pipe(Effect.runPromise),
}));

const realUi = { ...(await import("../../ui")) };
const transferFake = fakeTransfer();
registerFakeTransfer(transferFake);

const { DocumentQuickActions } = await import("./quick-actions");
const { DocumentDetailScreen } = await import("./detail-screen");
const { DocumentEditorScreen, CreditNoteCreatorScreen } = await import("./editor-screen");
const { DocumentsListScreen } = await import("./list-screen");
const { CreditNoteModal, RecordPaymentModal, SendEmailModal } = await import("./modals");

const { default: DocumentNewRoute } = await import("../../../app/w/[ws]/documents/new/[kind]");
const { default: DocumentEditRoute } = await import("../../../app/w/[ws]/documents/[id]/edit");

const waitFor = (check: () => boolean, label?: string): Promise<void> =>
  waitForRender({ check, label, attempts: 250 });

const uuidV7Pattern = /^[0-9a-f-]{14}7[0-9a-f-]{21}$/;
const WS_ID = WorkspaceId.make("01930000-0000-7000-8000-000000000001");
const WS_SLUG = WorkspaceSlug.make("acme");
const DOC_ID = DocumentId.make("01930000-0000-7000-8000-000000000101");
const FINAL_ID = DocumentId.make("01930000-0000-7000-8000-000000000199");
const CON_ID = ContactId.make("01930000-0000-7000-8000-000000000201");
const TEMPLATE_ID = TemplateId.make("01930000-0000-7000-8000-000000000901");
const CONTACT_SERIES = "01930000-0000-7000-8000-000000000602";

const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WS_SLUG,
  name: "Acme s.r.o.",
  role: "admin",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

type WireDocOverrides = Partial<
  Pick<DocumentView, "id" | "kind" | "number" | "status" | "settlement" | "revision" | "share">
>;
const makeWireDoc = (overrides: WireDocOverrides = {}) => ({
  id: DOC_ID,
  kind: "proforma",
  number: "ZF-2026-001",
  status: "issued",
  locked: false,
  settlement: "paid",
  overdue: false,
  revision: 3,
  taxDocument: false,
  contact: {
    contactId: CON_ID,
    name: "Beta s.r.o.",
    ico: "12345678",
    dic: "CZ12345678",
    legalForm: "s.r.o.",
    address: { street: "Ulice 1", city: "Praha", postalCode: "11000", country: "CZ" },
    billingEmails: ["billing@beta.cz"],
  },
  issuer: {
    workspaceId: WS_ID,
    name: "Acme s.r.o.",
    ico: "87654321",
    dic: "CZ87654321",
    address: { street: "Hlavní 2", city: "Brno", postalCode: "60200", country: "CZ" },
    registerEntry: null,
    email: "info@acme.cz",
    phone: null,
    web: null,
    regime: "vat_payer",
    bankAccount: {
      id: "01930000-0000-7000-8000-000000000301",
      name: "EUR",
      currency: "EUR",
      accountNumber: null,
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
    },
  },
  dates: {
    issuedOn: "2026-11-20",
    taxableSupplyOn: "2026-11-20",
    dueOn: "2026-12-04",
  },
  paymentMethod: "bank_transfer",
  lines: [
    {
      id: "01930000-0000-7000-8000-000000000401",
      item: null,
      description: "Development sprint",
      quantity: "10",
      unit: "h",
      unitPrice: "100",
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
        vatCzk: "5292",
      },
    ],
    net: { amount: "1000", currency: "EUR" },
    vat: { amount: "210", currency: "EUR" },
    roundingAdjustment: { amount: "0", currency: "EUR" },
    gross: { amount: "1210", currency: "EUR" },
    vatCzk: { amount: "5292", currency: "CZK" },
  },
  fx: {
    rate: "25.20",
    quantity: 1,
    fixingDate: "2026-11-20",
    source: "cnb",
  },
  statutoryNotes: [],
  paymentQr: null,
  related: [
    {
      relation: "tax_document_for",
      id: "01930000-0000-7000-8000-000000000155",
      kind: "payment_tax_document",
      number: "DD-2026-001",
    },
  ],
  share: {
    url: "https://kvitbit.com/i/tok123",
    views: 2,
    lastViewedAt: "2026-11-21T14:00:00.000Z",
  },
  deliveries: [],
  ...overrides,
});

describe("DocumentDetailScreen and DocumentEditorScreen", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let wireDoc = makeWireDoc();
  const paymentId = "01930000-0000-7000-8000-000000000501";
  let creditRevision = 7;
  let finalRevision = 7;
  let conflictRead: (() => Promise<Response>) | null = null;
  let calls: Array<{
    method: string;
    path: string;
    body?: unknown;
    key: string | null;
    ifMatch: string | null;
  }> = [];
  let dropNext: string | null = null;
  let dropIssueBeforeCommit = false;
  let holdFxResponse: Promise<void> | null = null;
  let documentChanged = false;
  let holdWorkspaceResponse: Promise<void> | null = null;
  let queueDraftCreate = false;
  let holdCreate: Promise<void> | null = null;
  let denyLookups = false;
  let offline = false;
  let committed: Map<string, ReturnType<typeof makeWireDoc>>;
  let templateTerms: { language: string; series: string; pricesIncludeVat: boolean } | null = null;
  let testSessionId = 0;
  let membershipRevoked = false;

  beforeAll(() => {
    mock.module("../../ui", () => uiShim);
    registerFakeTransfer(transferFake);
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const body =
          req.method !== "GET" && req.method !== "DELETE"
            ? await req.json().catch(() => undefined)
            : undefined;
        const key = req.headers.get("Idempotency-Key");
        calls.push({
          method: req.method,
          path: url.pathname,
          body,
          key,
          ifMatch: req.headers.get("If-Match"),
        });

        if (offline) return new Response(null, { status: 503 });
        if (req.method === "GET" && url.pathname === "/api/v1/workspaces") {
          return Response.json(membershipRevoked ? [] : [WORKSPACE]);
        }
        if (conflictRead !== null && Str.endsWith("/changes")(url.pathname)) {
          if (documentChanged) {
            return Response.json({
              changes: [
                { collection: "documents", id: FINAL_ID, op: "upsert", seq: 1, revision: 4 },
              ],
              nextCursor: "1",
              hasMore: false,
              tag: "feed-v2",
            });
          }
          return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
        }
        if (req.method === "GET" && Str.endsWith("/changes")(url.pathname)) {
          return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
        }
        if (Str.endsWith("/get-session")(url.pathname)) {
          return Response.json({
            user: {
              id:
                conflictRead === null
                  ? `documents-test-user-${testSessionId}`
                  : `conflict-${testSessionId}-${wireDoc.id}`,
              email: "documents@example.test",
            },
          });
        }

        if (req.method === "POST" && Str.endsWith("/preview")(url.pathname)) {
          if (dropNext === url.pathname) {
            dropNext = null;
            return new Response(null, { status: 503 });
          }
          if (Str.endsWith("/deliveries/preview")(url.pathname)) {
            return Response.json({
              purpose: body.purpose,
              to: body.to,
              language: body.language,
              subject: `Invoice ZF-2026-001 (${body.language})`,
              body: `Preview message for ${body.purpose}`,
              attachments: [{ filename: "ZF-2026-001.pdf", contentType: "application/pdf" }],
              armsReminders: body.reminders === true,
            });
          }
          if (Str.endsWith("/final-invoice/preview")(url.pathname)) {
            return Response.json(
              makeWireDoc({
                kind: "invoice",
                number: null,
                status: "draft",
                revision: finalRevision,
              }),
            );
          }
          if (Str.endsWith("/credit-notes/preview")(url.pathname)) {
            const credit = makeWireDoc({
              kind: "credit_note",
              number: null,
              status: "draft",
              revision: creditRevision,
            });
            credit.totals.gross.amount = creditRevision === 7 ? "1210" : "605";
            return Response.json(credit);
          }
          return Response.json(makeWireDoc({ kind: "invoice", number: null, status: "draft" }));
        }
        if (req.method === "GET" && Str.endsWith("/documents")(url.pathname)) {
          return Response.json({
            items: [
              {
                ...wireDoc,
                contact: { id: CON_ID, name: "Beta s.r.o." },
                ...wireDoc.dates,
                total: wireDoc.totals.gross,
              },
            ],
            nextCursor: null,
          });
        }
        if (
          req.method === "POST" &&
          (Str.endsWith("/credit-notes")(url.pathname) || Str.endsWith("/cancel")(url.pathname))
        ) {
          const cancel = Str.endsWith("/cancel")(url.pathname);
          if (dropNext === url.pathname) {
            dropNext = null;
            creditRevision += 1;
            wireDoc = { ...wireDoc, revision: wireDoc.revision + 1 };
            wireDoc.totals.gross.amount = "605";
            return Response.json(
              {
                _tag: "PreconditionFailed",
                currentRevision: cancel ? wireDoc.revision : creditRevision,
              },
              { status: 412 },
            );
          }
          if (key === null) return new Response(null, { status: 400 });
          const replay = committed.get(key);
          if (replay === undefined) {
            committed.set(
              key,
              makeWireDoc({ id: FINAL_ID, kind: "credit_note", number: "CN-2026-001" }),
            );
            return new Response(null, { status: 503 });
          }
          return cancel
            ? Response.json({ document: wireDoc, creditNote: replay })
            : Response.json(replay, { status: 201 });
        }
        if (req.method === "POST" && Str.endsWith("/deliveries")(url.pathname)) {
          return Response.json(
            { deliveryId: "01930000-0000-7000-8000-000000000701", status: "queued" },
            { status: 202 },
          );
        }
        if (Str.endsWith("/reports/receivables")(url.pathname)) {
          const outstanding = { amount: "100", currency: "EUR" };
          return Response.json({
            report: "receivables",
            period: { from: "2026-11-01", to: "2026-11-30" },
            buckets: [
              { bucket: "not_due", documents: [{ id: DOC_ID, currency: "EUR", outstanding }] },
            ],
          });
        }
        if (req.method === "GET" && Str.endsWith(`/documents/${wireDoc.id}`)(url.pathname)) {
          if (conflictRead !== null) return conflictRead();
          return Response.json(wireDoc);
        }
        if (req.method === "PATCH" && Str.endsWith(`/documents/${wireDoc.id}`)(url.pathname)) {
          if (req.headers.get("If-Match") !== `"${wireDoc.revision}"`) {
            return Response.json(
              { _tag: "PreconditionFailed", currentRevision: wireDoc.revision },
              { status: 412 },
            );
          }
          if (templateTerms !== null) {
            templateTerms = {
              language: body.language ?? templateTerms.language,
              series: body.series ?? templateTerms.series,
              pricesIncludeVat: body.pricesIncludeVat ?? templateTerms.pricesIncludeVat,
            };
          }
          wireDoc = { ...wireDoc, revision: wireDoc.revision + 1 };
          return Response.json(wireDoc);
        }
        if (req.method === "POST" && Str.endsWith("/issue")(url.pathname) && key !== null) {
          const earlier = committed.get(key);
          if (earlier !== undefined)
            return Response.json(earlier, {
              status: Str.endsWith(`/documents/${DOC_ID}/issue`)(url.pathname) ? 200 : 201,
            });
          const fromDraft = Str.endsWith(`/documents/${DOC_ID}/issue`)(url.pathname);
          if (dropNext === url.pathname && dropIssueBeforeCommit) {
            dropNext = null;
            return new Response("{", {
              status: fromDraft ? 200 : 201,
              headers: { "content-type": "application/json" },
            });
          }
          const issued = makeWireDoc({
            id: fromDraft ? DOC_ID : FINAL_ID,
            revision: wireDoc.revision + 1,
            kind: "invoice",
            number: "2026-0099",
          });
          committed.set(key, issued);
          if (fromDraft) wireDoc = issued;
          if (dropNext === url.pathname) {
            dropNext = null;
            return new Response("{", {
              status: fromDraft ? 200 : 201,
              headers: { "content-type": "application/json" },
            });
          }
          return Response.json(issued, { status: fromDraft ? 200 : 201 });
        }
        if (
          req.method === "POST" &&
          Str.endsWith(`/templates/${TEMPLATE_ID}/documents`)(url.pathname)
        ) {
          templateTerms = {
            language: body.patch.language,
            series: body.patch.series,
            pricesIncludeVat: body.patch.pricesIncludeVat,
          };
          if (dropNext === url.pathname) {
            dropNext = null;
            return new Response("{", {
              status: 201,
              headers: { "content-type": "application/json" },
            });
          }
          return Response.json(wireDoc, { status: 201 });
        }
        if (req.method === "GET" && Str.endsWith(`/templates/${TEMPLATE_ID}`)(url.pathname)) {
          return Response.json({
            revision: 9,
            schedule: null,
            input: {
              contact: CON_ID,
              kind: "invoice",
              pricesIncludeVat: true,
              note: dropNext === null ? "Newer template note" : "Imported template note",
            },
          });
        }
        if (req.method === "GET" && Str.endsWith(`/contacts/${CON_ID}`)(url.pathname)) {
          return Response.json({
            id: CON_ID,
            name: "Beta s.r.o.",
            archived: false,
            revision: 1,
            defaults: { language: "en", preferredSeriesByKind: { invoice: CONTACT_SERIES } },
          });
        }
        if (req.method === "GET" && Str.endsWith(`/documents/${DOC_ID}/payments`)(url.pathname)) {
          return Response.json([
            {
              id: paymentId,
              revision: 1,
              target: { document: DOC_ID },
              amount: { amount: "1210", currency: "EUR" },
              paidOn: "2026-11-21",
              method: "bank_transfer",
              note: "Wire",
              taxDocument: "01930000-0000-7000-8000-000000000155",
              createdAt: "2026-11-21T10:00:00.000Z",
            },
          ]);
        }
        if (req.method === "POST" && Str.endsWith(`/payments/${paymentId}/remove`)(url.pathname)) {
          return new Response(null, { status: 204 });
        }
        if (req.method === "POST" && Str.endsWith("/payments")(url.pathname)) {
          if (dropNext === url.pathname) {
            dropNext = null;
            return new Response("{", {
              status: 201,
              headers: { "content-type": "application/json" },
            });
          }
          return Response.json(
            {
              payment: {
                id: "01930000-0000-7000-8000-000000000502",
                revision: 1,
                target: { document: DOC_ID },
                amount: { amount: "100", currency: "EUR" },
                paidOn: "2026-11-21",
                method: "bank_transfer",
                note: null,
                taxDocument: null,
                createdAt: "2026-11-21T10:00:00.000Z",
              },
              settlement: "partially_paid",
              issued: [],
            },
            { status: 201 },
          );
        }
        if (
          req.method === "POST" &&
          Str.endsWith(`/documents/${DOC_ID}/final-invoice`)(url.pathname)
        ) {
          if (dropNext === url.pathname) {
            dropNext = null;
            finalRevision += 1;
            return Response.json(
              { _tag: "PreconditionFailed", currentRevision: finalRevision },
              { status: 412 },
            );
          }
          return Response.json(
            makeWireDoc({ id: FINAL_ID, kind: "invoice", number: "2026-0099" }),
            { status: 201 },
          );
        }
        if (
          req.method === "DELETE" &&
          Str.endsWith(`/documents/${DOC_ID}/share-link`)(url.pathname)
        ) {
          wireDoc = makeWireDoc({ share: null });
          return new Response(null, { status: 204 });
        }
        if (
          req.method === "GET" &&
          Str.endsWith(`/documents/${DOC_ID}/share-link/views`)(url.pathname)
        ) {
          return Response.json({ items: [], nextCursor: null });
        }
        if (req.method === "GET" && Str.endsWith(`/workspaces/${WS_ID}/lookups`)(url.pathname)) {
          if (holdWorkspaceResponse !== null) {
            const held = holdWorkspaceResponse;
            holdWorkspaceResponse = null;
            await held;
          }
          if (denyLookups) return new Response(null, { status: 503 });
          return lookupResponse({
            workspace: {
              slug: WS_SLUG,
              revision: 1,
              taxRegime: "vat_payer",
              defaults: {
                currency: "CZK",
                language: "cs",
                dueDays: 14,
                paymentMethod: "bank_transfer",
                paymentRounding: "none",
                note: null,
                preferredSeriesByKind: {},
              },
              branding: {
                pdfTemplate: "classic",
                accentColor: "#1B4332",
                footerText: null,
                theme: null,
                logo: null,
                stamp: null,
              },
            },
            series: [
              {
                id: "01930000-0000-7000-8000-000000000601",
                kind: "invoice",
                name: "Invoices",
                pattern: "YYYY-NNNN",
                isDefault: true,
                periodKey: "2026",
                nextCounter: 1,
                nextNumber: "2026-0001",
              },
            ],
            bankAccounts: [
              {
                id: "01930000-0000-7000-8000-000000000302",
                name: "CZK",
                iban: "CZ6508000000192000145399",
                bic: "GIBACZPX",
                currency: "CZK",
                isDefault: true,
                revision: 1,
              },
            ],
            templates: [
              {
                id: TEMPLATE_ID,
                revision: 9,
                schedule: null,
                input: {
                  contact: CON_ID,
                  kind: "invoice",
                  pricesIncludeVat: true,
                  lines: [
                    { description: "Audit", unitPrice: "1000", quantity: "1", vat: "standard" },
                  ],
                  name: "Sample",
                  note: dropNext === null ? "Newer template note" : "Imported template note",
                },
              },
            ],
            branding: {
              pdfTemplate: "classic",
              accentColor: "#1B4332",
              footerText: null,
              theme: null,
              resolvedTheme: null,
              logo: null,
              stamp: null,
              revision: 1,
            },
          });
        }
        if (req.method === "GET" && Str.endsWith(`/workspaces/${WS_ID}`)(url.pathname)) {
          if (holdWorkspaceResponse !== null) {
            const held = holdWorkspaceResponse;
            holdWorkspaceResponse = null;
            await held;
          }
          return Response.json({
            slug: WS_SLUG,
            revision: 1,
            taxRegime: "vat_payer",
            defaults: {
              currency: "CZK",
              language: "cs",
              dueDays: 14,
              paymentMethod: "bank_transfer",
              paymentRounding: "none",
              note: null,
              preferredSeriesByKind: {},
            },
            branding: {
              pdfTemplate: "classic",
              accentColor: "#1B4332",
              footerText: null,
              theme: null,
              logo: null,
              stamp: null,
            },
          });
        }
        if (req.method === "GET" && Str.endsWith("/contacts")(url.pathname)) {
          return Response.json({
            items: [
              {
                id: CON_ID,
                name: "Beta s.r.o.",
                ico: "12345678",
                dic: "CZ12345678",
                billingEmails: ["billing@beta.cz"],
                archived: false,
                defaults: {},
                revision: 1,
              },
            ],
            nextCursor: null,
          });
        }
        if (req.method === "GET" && Str.endsWith("/price-list-items")(url.pathname)) {
          return Response.json([]);
        }
        if (req.method === "GET" && Str.endsWith("/bank-accounts")(url.pathname)) {
          return Response.json([
            {
              id: "01930000-0000-7000-8000-000000000302",
              name: "CZK",
              iban: "CZ6508000000192000145399",
              bic: "GIBACZPX",
              currency: "CZK",
              isDefault: true,
              revision: 1,
            },
          ]);
        }
        if (req.method === "GET" && Str.endsWith("/numbering-series")(url.pathname)) {
          return Response.json([
            {
              id: "01930000-0000-7000-8000-000000000601",
              kind: "invoice",
              name: "Invoices",
              pattern: "YYYY-NNNN",
              isDefault: true,
              periodKey: "2026",
              nextCounter: 1,
              nextNumber: "2026-0001",
            },
          ]);
        }
        if (
          req.method === "GET" &&
          Str.endsWith("/fx-rates/EUR")(url.pathname) &&
          holdFxResponse !== null
        ) {
          const held = holdFxResponse;
          holdFxResponse = null;
          await held;
        }
        if (req.method === "POST" && Str.endsWith("/documents")(url.pathname)) {
          if (holdCreate !== null) await holdCreate;
          if (queueDraftCreate) return new Response(null, { status: 503 });
          return Response.json(
            makeWireDoc({ id: FINAL_ID, kind: "invoice", number: null, status: "draft" }),
            { status: 201 },
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });
  });

  beforeEach(async () => {
    testSessionId += 1;
    membershipRevoked = false;
    await tokenStore.write("docs-test-session");
    pushed.length = 0;
    replaced.length = 0;
    copiedStrings.length = 0;
    clipboardAvailable = true;
    overlay.toasts.length = 0;
    overlay.answer = true;
    transferFake.downloads.length = 0;
    transferFake.opened.length = 0;
    transferFake.shared.length = 0;
    calls = [];
    committed = new Map();
    dropNext = null;
    documentChanged = false;
    conflictRead = null;
    dropIssueBeforeCommit = false;
    holdFxResponse = null;
    holdWorkspaceResponse = null;
    queueDraftCreate = false;
    offline = false;
    denyLookups = false;
    holdCreate = null;
    templateTerms = null;
    wireDoc = makeWireDoc();
    creditRevision = 7;
    finalRevision = 7;
    mockParams = { id: DOC_ID };
  });

  afterEach(async () => {
    await act(async () => {
      await Effect.runPromise(Effect.sleep(25));
    });
    await root.render(null);
    await tokenStore.clear();
  });

  afterAll(() => {
    server.stop(true);
    mock.module("../../ui", () => realUi);
  });

  const show = (node: ReactNode, token = "tok") =>
    root.render(
      <TestProviders locale="en" overlay={overlay}>
        <SessionProvider origin={server.url.origin}>
          <SignedInFixture>
            <ApiProvider token={token} origin={server.url.origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                {node}
              </WorkspaceProvider>
            </ApiProvider>
          </SignedInFixture>
        </SessionProvider>
      </TestProviders>,
    );

  const click = (testId: string) =>
    act(() => {
      reactEventHandler(root.container().querySelector(`[data-testid="${testId}"]`), "onClick")();
    });

  const change = (testId: string, value: string) =>
    act(() => {
      const input = root.container().querySelector(`[data-testid="${testId}"]`);
      reactEventHandler(
        input,
        "onChange",
      )({
        target: { value },
      });
    });

  test.each(["correct", "creator", "cancel"] as const)(
    "%s requires review after 412 and replays a lost response",
    async (flow) => {
      const creator = flow === "creator";
      const cancel = flow === "cancel";
      wireDoc = makeWireDoc({ kind: "invoice" });
      const path = `/api/v1/workspaces/${WS_ID}/documents/${DOC_ID}/${cancel ? "cancel" : "credit-notes"}`;
      const attempts = () => Arr.filter(calls, (c) => c.path === path);
      const reasonId = creator
        ? "credit-note-create-reason"
        : cancel
          ? "cancel-reason-input"
          : "credit-note-reason";
      const submit = creator
        ? "credit-note-create-submit"
        : cancel
          ? "cancel-document-submit"
          : "credit-note-submit";
      const reason = () =>
        root.container().querySelector<HTMLInputElement>(`[data-testid="${reasonId}"]`);
      const total = () =>
        root
          .container()
          .querySelector(`[data-testid="${cancel ? "cancel" : "credit-note"}-preview-total"]`)
          ?.textContent;
      if (creator) {
        await show(<CreditNoteCreatorScreen />);
        await waitFor(
          () => root.container().querySelector(`[data-testid="credit-source-${DOC_ID}"]`) !== null,
          "source invoice",
        );
        await act(() => {
          reactEventHandler(
            root.container().querySelector(`[data-testid="credit-source-${DOC_ID}"] button`),
            "onClick",
          )();
        });
      } else {
        mockParams = { id: DOC_ID, dialog: flow };
        await show(<DocumentDetailScreen />);
      }
      await waitFor(() => reason() !== null, "reason");
      await change(reasonId, "Returned items");
      await waitFor(() => Boolean(total()), "opening amounts");
      dropNext = path;
      await click(submit);
      await waitFor(() => Str.includes("605")(total() ?? ""), "updated amounts");
      expect(reason()?.value).toBe("Returned items");
      expect(attempts()).toHaveLength(1);
      expect(attempts()[0]?.ifMatch).toBe(cancel ? '"3"' : '"7"');
      expect(attempts()[0]?.key).toBeTruthy();
      await click(submit);
      await waitFor(
        () =>
          committed.size === 1 &&
          (creator
            ? Str.includes("Please try again")(root.container().textContent ?? "")
            : overlay.toasts.length >= 2),
        "lost response",
      );
      expect(attempts()).toHaveLength(2);
      expect(attempts()[1]?.ifMatch).toBe(cancel ? '"4"' : '"8"');
      expect(attempts()[1]?.key).toBeTruthy();
      expect(attempts()[1]?.key).not.toBe(attempts()[0]?.key);
      expect(attempts()[1]?.body).toEqual(attempts()[0]?.body);
      await click(submit);
      await waitFor(
        () => Arr.some(creator ? replaced : pushed, (href) => Str.includes(FINAL_ID)(href)),
        "replayed",
      );
      expect(attempts()[2]).toEqual(attempts()[1]);
      expect(committed.size).toBe(1);
    },
  );

  test("a failed correction preview can be retried without losing the reason or issuing credit", async () => {
    mockParams = { id: DOC_ID, dialog: "correct" };
    await show(<DocumentDetailScreen />);
    const reason = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="credit-note-reason"]');
    await waitFor(() => reason() !== null);
    dropNext = `/api/v1/workspaces/${WS_ID}/documents/${DOC_ID}/credit-notes/preview`;
    await change("credit-note-reason", "Correct this invoice");
    const retry = () => root.container().querySelector<HTMLButtonElement>('[role="alert"] button');
    await waitFor(() => retry() !== null, "retry preview");
    await act(() => {
      reactEventHandler(retry(), "onClick")();
    });
    const previewReady = () =>
      root.container().querySelector('[data-testid="credit-note-preview-total"]') !== null;
    await waitFor(previewReady, "preview after reconnect");
    expect(reason()?.value).toBe("Correct this invoice");
    expect(Arr.some(calls, (c) => Str.endsWith("/credit-notes")(c.path))).toBe(false);
    offline = true;
    await click("credit-note-submit");
    await waitFor(() => overlay.toasts.length > 0, "offline correction error");
    expect(reason()?.value).toBe("Correct this invoice");
    expect(Arr.some(calls, (c) => Str.endsWith("/credit-notes")(c.path))).toBe(false);
  });

  test("partial credit keeps quantities across mode changes and submits positive lines in order", async () => {
    const doc = await Schema.decodeEffect(Schema.toCodecJson(DocumentView))(makeWireDoc()).pipe(
      Effect.runPromise,
    );
    const firstLine = Arr.head(doc.lines).pipe(Option.getOrThrow, parseLineView);
    const parsedLines = Arr.map(Arr.range(1, 6), (index) => ({
      ...firstLine,
      id: LineId.make(`01930000-0000-7000-8000-00000000040${index}`),
      description: `Item ${index}`,
    }));
    const onSubmit = mock((_values: CreditNoteFormValues) => undefined);
    const chooseMode = (label: string) =>
      act(() => {
        const buttons = Arr.fromIterable(root.container().querySelectorAll("button"));
        const button = Option.getOrThrow(
          Arr.findFirst(buttons, (node) => node.textContent === label),
        );
        reactEventHandler(button, "onClick")();
      });
    const quantityInputs = () =>
      root
        .container()
        .querySelectorAll<HTMLInputElement>("input:not([data-testid]):not([placeholder])");

    await show(
      <CreditNoteModal
        visible
        doc={doc}
        parsedLines={parsedLines}
        busy={false}
        workspaceId={WS_ID}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />,
    );
    await waitFor(
      () => root.container().querySelector('[data-testid="credit-note-reason"]') !== null,
      "credit note reason input",
    );
    await change("credit-note-reason", "  Correct quantities  ");
    await act(() => {
      const date = root.container().querySelector('input[placeholder="YYYY-MM-DD"]');
      reactEventHandler(date, "onChange")({ target: { value: "" } });
    });
    await chooseMode("Partial credit");
    const quantities = ["2.5", "0", "bad", "3", "-1", ""];
    await act(() => {
      const inputs = quantityInputs();
      expect(inputs).toHaveLength(quantities.length);
      for (const [index, value] of quantities.entries()) {
        reactEventHandler(inputs.item(index), "onChange")({ target: { value } });
      }
    });
    await chooseMode("Full credit");
    expect(quantityInputs()).toHaveLength(0);
    await chooseMode("Partial credit");
    expect(Arr.map(Arr.fromIterable(quantityInputs()), (input) => input.value)).toEqual(quantities);

    await click("credit-note-submit");
    expect(onSubmit).not.toHaveBeenCalled();
    await waitFor(
      () => root.container().querySelector('[data-testid="credit-note-preview-total"]') !== null,
      "credit note server preview",
    );
    const previewCall = Arr.findLast(calls, (c) => Str.endsWith("/credit-notes/preview")(c.path));
    expect(Option.getOrThrow(previewCall).body).toMatchObject({
      lines: [
        { line: "01930000-0000-7000-8000-000000000401", quantity: "2.5" },
        { line: "01930000-0000-7000-8000-000000000404", quantity: "3" },
      ],
    });
    await click("credit-note-submit");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // The preview request encodes the same values, which caches BigDecimal normalization.
    const submitted = Option.getOrThrow(Arr.head(onSubmit.mock.calls))[0];
    expect(submitted.reason).toBe("Correct quantities");
    expect(
      submitted.lines === "full"
        ? submitted.lines
        : Arr.map(submitted.lines, (l) => [
            l.line,
            l.quantity === undefined ? null : BigDecimal.format(l.quantity),
          ]),
    ).toEqual([
      ["01930000-0000-7000-8000-000000000401", "2.5"],
      ["01930000-0000-7000-8000-000000000404", "3"],
    ]);
  });

  test.each(["document", "reminder"] as const)(
    "send dialog shows the %s message before confirmation",
    async (purpose) => {
      await show(<DocumentDetailScreen />);
      await waitFor(
        () => root.container().querySelector('[data-testid="detail-action-send"]') !== null,
        "send action",
      );
      await click("detail-action-send");
      if (purpose === "reminder") {
        await act(() => {
          const button = Arr.findFirst(
            root.container().querySelectorAll("button"),
            (node) => node.textContent === "Reminder",
          ).pipe(Option.getOrThrow);
          reactEventHandler(button, "onClick")();
        });
      }
      await change("send-email-to", "ap@beta.example, cfo@beta.example");
      await click("send-email-submit");
      expect(Arr.some(calls, (c) => Str.endsWith("/deliveries")(c.path))).toBe(false);

      await waitFor(
        () => Str.includes(`Preview message for ${purpose}`)(root.container().textContent ?? ""),
        "send preview",
      );
      const text = root.container().textContent ?? "";
      expect(text).toContain("ap@beta.example, cfo@beta.example");
      expect(text).toContain("ZF-2026-001.pdf");
      const preview = Option.getOrThrow(
        Arr.findLast(calls, (c) => Str.endsWith("/deliveries/preview")(c.path)),
      );
      expect(preview.body).toEqual({
        to: ["ap@beta.example", "cfo@beta.example"],
        language: "en",
        purpose,
        reminders: purpose === "document" ? true : undefined,
      });
      await click("send-email-submit");
      await waitFor(() => overlay.toasts.length > 0, "queued delivery");
      expect(overlay.toasts).toEqual(["Email queued for delivery."]);
    },
  );

  test("a preview for an older input never enables confirmation", async () => {
    const slow = Effect.succeed({
      to: ["old@beta.example"],
      subject: "old",
      attachments: [{ filename: "old.pdf" }],
    }).pipe(Effect.delay("600 millis"));
    const fresh = (to: ReadonlyArray<string>) =>
      Effect.succeed({ to, subject: "new", attachments: [{ filename: "new.pdf" }] });
    const onSubmit = mock(() => undefined);
    await show(
      <SendEmailModal
        visible
        numberLabel="ZF-2026-001"
        defaultRecipients={["old@beta.example"]}
        defaultLanguage="en"
        busy={false}
        previewCall={(values) => () =>
          Arr.contains(values.to, "old@beta.example") ? slow : fresh(values.to)
        }
        onClose={() => undefined}
        onSubmit={onSubmit}
      />,
    );
    // Let the slow request start, then change the input before it answers.
    await act(() => Effect.runPromise(Effect.sleep("400 millis")));
    await change("send-email-to", "new@beta.example");
    await waitFor(
      () => Str.includes("new.pdf")(root.container().textContent ?? ""),
      "fresh preview",
    );
    await act(() => Effect.runPromise(Effect.sleep("400 millis")));
    expect(root.container().textContent ?? "").not.toContain("old.pdf");
    await click("send-email-submit");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("detail screen renders VAT/CZK breakdown, chain links, PDF transfer and final invoice", async () => {
    await show(<DocumentDetailScreen />);

    await waitFor(
      () => Str.includes("ZF-2026-001")(root.container().textContent ?? ""),
      "detail loaded",
    );

    const text = Str.replace(/\u00a0/g, " ")(root.container().textContent ?? "");
    expect(text).toContain("Development sprint");
    expect(text).toContain("DD-2026-001");
    expect(text).toContain("CZK 5,292.00");
    expect(text).toContain("1 EUR = 25.2 CZK");
    expect(text).not.toContain("Rounding");

    const pdfOpenBtn = root.container().querySelector('[data-testid="detail-pdf-download"]');
    const pdfShareBtn = root.container().querySelector('[data-testid="detail-pdf-share"]');
    await act(() => {
      reactEventHandler(pdfOpenBtn, "onClick")();
    });
    await waitFor(() => transferFake.opened.length === 1, "pdf opened");
    expect(transferFake.downloads[0]?.path).toBe(`/workspaces/${WS_ID}/documents/${DOC_ID}/pdf`);
    expect(transferFake.downloads[0]?.filename).toBe("ZF-2026-001.pdf");

    await act(() => {
      reactEventHandler(pdfShareBtn, "onClick")();
    });
    await waitFor(() => transferFake.shared.length === 1, "pdf shared");

    const finalBtn = root.container().querySelector('[data-testid="detail-action-final"]');
    await act(() => {
      reactEventHandler(finalBtn, "onClick")();
    });
    await waitFor(
      () =>
        Arr.some(calls, (c) => Str.endsWith(`/documents/${DOC_ID}/final-invoice`)(c.path)) &&
        Arr.some(pushed, (href) => Str.includes(FINAL_ID)(href)),
      "final invoice issued and navigated",
    );
    expect(Arr.some(pushed, (href) => Str.includes(FINAL_ID)(href))).toBe(true);
  });

  test("document payment removal keeps the local target out of the request body", async () => {
    mockParams = { id: DOC_ID, tab: "payments" };
    await show(<DocumentDetailScreen />);
    const button = `remove-payment-${paymentId}`;
    await waitFor(() => root.container().querySelector(`[data-testid="${button}"]`) !== null);
    await click(button);
    await change("remove-payment-reason", "Duplicate entry");
    await click("remove-payment-submit");
    await waitFor(() => overlay.toasts.includes("Deleted"), "payment removed");
    const removal = Arr.findLast(calls, (c) =>
      Str.endsWith(`/payments/${paymentId}/remove`)(c.path),
    );
    expect(Option.getOrThrow(removal).body).toEqual({ reason: "Duplicate entry" });
  });

  test("a stale final invoice requires a fresh preview and confirmation", async () => {
    await show(<DocumentDetailScreen />);
    await waitFor(
      () => root.container().querySelector('[data-testid="detail-action-final"]') !== null,
    );
    const path = `/api/v1/workspaces/${WS_ID}/documents/${DOC_ID}/final-invoice`;
    const attempts = () => Arr.filter(calls, (call) => call.path === path);
    const confirm = spyOn(overlay, "confirm");
    try {
      dropNext = path;
      await click("detail-action-final");
      await waitFor(() => overlay.toasts.length > 0, "stale preview rejected");
      expect(overlay.toasts[0]).toContain("Review the invoice preview again");
      expect(attempts()).toHaveLength(1);
      expect(attempts()[0]?.ifMatch).toBe('"7"');
      expect(attempts()[0]?.key).toBeTruthy();
      expect(pushed).toHaveLength(0);

      overlay.answer = false;
      await click("detail-action-final");
      await waitFor(() => confirm.mock.calls.length === 2, "fresh confirmation");
      expect(Arr.filter(calls, (call) => call.path === `${path}/preview`)).toHaveLength(2);
      expect(attempts()).toHaveLength(1);

      overlay.answer = true;
      await click("detail-action-final");
      await waitFor(
        () => Arr.some(pushed, (href) => Str.includes(FINAL_ID)(href)),
        "issued after review",
      );
      expect(attempts()).toHaveLength(2);
      expect(attempts()[1]?.ifMatch).toBe('"8"');
      expect(attempts()[1]?.key).toBeTruthy();
      expect(attempts()[1]?.key).not.toBe(attempts()[0]?.key);
    } finally {
      confirm.mockRestore();
    }
  });

  const openInvoiceActions = async (
    role: WorkspaceSummary["role"] = "member",
    overrides: WireDocOverrides = {},
  ) => {
    wireDoc = makeWireDoc({
      kind: "invoice",
      number: "2026-001",
      settlement: "partially_paid",
      ...overrides,
    });
    const refresh = mock(() => undefined);
    await show(
      <DocumentQuickActions
        documentId={DOC_ID}
        workspace={{ ...WORKSPACE, role }}
        invoiceNumber={wireDoc.number}
        canRecordPayment={role !== "accountant"}
        canCopyShareLink
        onActionComplete={refresh}
        testID="open-actions"
      />,
    );
    await waitFor(() => root.container().querySelector('[data-testid="open-actions"]') !== null);
    await click("open-actions");
    await waitFor(
      () =>
        root.container().querySelector('[data-testid="quick-action-copy-share-link"]') !== null ||
        Str.includes("No active share link yet.")(root.container().textContent ?? ""),
    );
    return refresh;
  };

  test("invoice shortcut copies the active link without issuing another one or navigating", async () => {
    await openInvoiceActions("accountant");
    expect(
      root.container().querySelector('[data-testid="quick-action-record-payment"]'),
    ).toBeNull();
    await click("quick-action-copy-share-link");
    await waitFor(() => copiedStrings.length === 1, "copied");
    expect(copiedStrings).toEqual(["https://kvitbit.com/i/tok123"]);
    expect(Arr.some(calls, (call) => call.method === "PUT")).toBe(false);
    expect(pushed).toEqual([]);
  });

  test("copy checks for a replacement link while the sheet is open", async () => {
    await openInvoiceActions("accountant");
    const url = "https://kvitbit.com/i/replacement";
    wireDoc = { ...wireDoc, share: { url, views: 0, lastViewedAt: null } };
    await click("quick-action-copy-share-link");
    await waitFor(() => copiedStrings.length === 1, "copied replacement");
    expect(copiedStrings).toEqual([url]);
    expect(Arr.some(calls, (call) => call.method === "PUT")).toBe(false);
  });

  test("a revoked link is neither copied nor recreated by a copy tap", async () => {
    await openInvoiceActions();
    wireDoc = { ...wireDoc, share: null };
    await click("quick-action-copy-share-link");
    await waitFor(() =>
      Str.includes("No active share link yet.")(root.container().textContent ?? ""),
    );
    expect(copiedStrings).toEqual([]);
    expect(Arr.some(calls, (call) => call.method === "PUT")).toBe(false);
  });

  test("accountants cannot create a missing share link", async () => {
    await openInvoiceActions("accountant", { share: null });
    expect(root.container().textContent).toContain("No active share link yet.");
    expect(
      root.container().querySelector('[data-testid="quick-action-copy-share-link"]'),
    ).toBeNull();
    expect(Arr.some(calls, (call) => call.method === "PUT")).toBe(false);
  });

  test("clipboard refusal leaves the sheet open and permits retry", async () => {
    clipboardAvailable = false;
    await openInvoiceActions();
    await click("quick-action-copy-share-link");
    await waitFor(
      () => Str.includes("Could not copy link.")(root.container().textContent ?? ""),
      "copy failure",
    );
    expect(overlay.toasts).not.toContain("Link copied");
    clipboardAvailable = true;
    await click("quick-action-copy-share-link");
    await waitFor(() => copiedStrings.length === 1, "copied on retry");
  });

  test("a lost partial payment response preserves edits and the request key", async () => {
    dropNext = `/api/v1/workspaces/${WS_ID}/payments`;
    const refresh = await openInvoiceActions();
    await click("quick-action-record-payment");
    const amount = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="payment-amount-input"]')
        ?.value;
    await waitFor(() => amount() === "100", "outstanding balance");
    await change("payment-amount-input", "25");
    await click("payment-modal-submit");
    await waitFor(
      () => Arr.some(overlay.toasts, (message) => Str.includes("Please try again")(message)),
      "lost response",
    );
    expect(amount()).toBe("25");
    await click("payment-modal-submit");
    await waitFor(() => refresh.mock.calls.length > 0, "list refreshed");
    const writes = Arr.filter(
      calls,
      (call) => call.method === "POST" && Str.endsWith("/payments")(call.path),
    );
    expect(writes).toHaveLength(2);
    expect(writes[0]?.key).toMatch(uuidV7Pattern);
    expect(writes[1]?.key).toBe(writes[0]?.key);
    expect(writes[0]?.body).toMatchObject({ amount: { amount: "25", currency: "EUR" } });
    expect(writes[1]?.body).toEqual(writes[0]?.body);
  });

  test("invoice shortcut records the outstanding amount once and refreshes the list", async () => {
    const refresh = await openInvoiceActions();
    await click("quick-action-record-payment");
    await waitFor(
      () =>
        root.container().querySelector<HTMLInputElement>('[data-testid="payment-amount-input"]')
          ?.value === "100",
      "payment form with current balance",
    );
    await click("payment-modal-submit");
    await waitFor(() => refresh.mock.calls.length > 0, "list refreshed");
    const writes = Arr.filter(
      calls,
      (call) => call.method === "POST" && Str.endsWith("/payments")(call.path),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.key).toMatch(uuidV7Pattern);
    expect(writes[0]?.body).toMatchObject({
      target: { document: DOC_ID },
      amount: { amount: "100", currency: "EUR" },
    });
    expect(pushed).toEqual([]);
  });

  test("detail share tab copies and revokes public share link", async () => {
    mockParams = { id: DOC_ID, tab: "share" };
    await show(<DocumentDetailScreen />);

    await waitFor(
      () => Str.includes("https://kvitbit.com/i/tok123")(root.container().textContent ?? ""),
      "share link shown",
    );

    const copyBtn = root.container().querySelector('[data-testid="share-link-copy"]');
    await act(() => {
      reactEventHandler(copyBtn, "onClick")();
    });
    await waitFor(() => copiedStrings.length === 1, "copied");
    expect(copiedStrings[0]).toBe("https://kvitbit.com/i/tok123");

    const revokeBtn = root.container().querySelector('[data-testid="share-link-revoke"]');
    await act(() => {
      reactEventHandler(revokeBtn, "onClick")();
    });
    await waitFor(
      () =>
        Arr.some(calls, (c) => c.method === "DELETE" && Str.endsWith("/share-link")(c.path)) &&
        Arr.filter(calls, (c) => c.method === "GET" && Str.endsWith(`/documents/${DOC_ID}`)(c.path))
          .length >= 2,
      "share link revoked and document reloaded",
    );
  });

  test("editor screen shows live VAT preview and saves draft", async () => {
    await show(<DocumentEditorScreen mode="new" kind="invoice" contactId={CON_ID} />);

    await waitFor(
      () => root.container().querySelector('[data-testid="editor-line-desc-0"]') !== null,
      "editor loaded",
    );

    const descInput = root.container().querySelector('[data-testid="editor-line-desc-0"]');
    const priceInput = root.container().querySelector('[data-testid="editor-line-price-0"]');
    await act(() => {
      reactEventHandler(
        descInput,
        "onChange",
      )({
        target: { value: "Audit work" },
      });
      reactEventHandler(
        priceInput,
        "onChange",
      )({
        target: { value: "1000" },
      });
    });

    await waitFor(
      () =>
        Str.includes("1,210.00")(
          root.container().querySelector('[data-testid="editor-preview-total"]')?.textContent ?? "",
        ),
      "live preview updated",
    );
    await waitFor(
      () => root.container().querySelector('[data-testid="editor-server-preview-total"]') !== null,
      "server preview shown",
    );
    const previewRequest = Option.getOrThrow(
      Arr.findLast(calls, (c) => Str.endsWith("/documents/preview")(c.path)),
    );
    expect(previewRequest.body).toMatchObject({ lines: [{ description: "Audit work" }] });

    expect(root.container().querySelector('[data-testid="editor-save-button"]')).toBeNull();
    await waitFor(
      () => Arr.some(calls, (c) => c.method === "POST" && Str.endsWith("/documents")(c.path)),
      "draft autosaved",
    );
  });

  test("a synchronized template prefills an editable draft offline without instantiating it", async () => {
    const { CaptureApi } = await import("../expenses/expenses-probe");
    const { TemplateDetailScreen } = await import("../templates/template-detail-screen");
    const clients: MountedApi = {};
    await show(
      <>
        <CaptureApi clients={clients} />
        <TemplateDetailScreen id={TEMPLATE_ID} />
      </>,
    );
    const button = () =>
      root
        .container()
        .querySelector('[data-testid="template-create-draft"], [testid="template-create-draft"]');
    await waitFor(() => button() !== null, "saved template visible");
    const api = clients.current;
    if (api === undefined) throw new Error("Missing API");
    await act(async () => {
      await api.session((session) => session.sync(WS_ID));
    });
    offline = true;
    await act(() => reactEventHandler(button(), "onClick")());
    const href = Arr.findFirst(pushed, Str.includes("template="));
    if (Option.isNone(href)) throw new Error("Missing template editor navigation");
    const url = new URL(href.value, "https://mobile.example");
    expect(url.pathname).toContain("/documents/new/invoice");
    expect(url.searchParams.get("template")).toBe(TEMPLATE_ID);
    mockParams = { kind: "invoice", template: TEMPLATE_ID };
    await show(<DocumentNewRoute />);
    const description = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="editor-line-desc-0"]')?.value;
    await waitFor(
      () =>
        description() === "Audit" &&
        root.container().querySelector('[data-testid="editor-issue-button"]') !== null,
      "cached template and editor references",
    );
    expect(noteValue()).toBe("Newer template note");
    await change("editor-line-desc-0", "Edited audit");
    expect(description()).toBe("Edited audit");
    const queued = () => Arr.findLast(replaced, (path) => Str.includes("pending=")(path));
    await waitFor(() => Option.isSome(queued()), "queued template draft");
    const pending = new URL(Option.getOrThrow(queued()), "https://mobile.example").searchParams.get(
      "pending",
    );
    if (pending === null) throw new Error("Missing queued template draft");
    expect(
      Arr.some(
        calls,
        (call) =>
          call.method === "POST" && Str.endsWith(`/templates/${TEMPLATE_ID}/documents`)(call.path),
      ),
    ).toBe(false);
    await show(<CaptureApi clients={clients} />);
    mockParams = { kind: "invoice", pending };
    await show(<DocumentNewRoute />);
    await waitFor(() => description() === "Edited audit", "edited template draft reopened");
    expect(noteValue()).toBe("Newer template note");
  });

  test.each([false, true])(
    "a trailing edit survives a delayed create (leave before reply: %p)",
    async (leave) => {
      queueDraftCreate = true;
      const wait = Promise.withResolvers<void>();
      holdCreate = wait.promise;
      const { CaptureApi } = await import("../expenses/expenses-probe");
      const clients: MountedApi = {};
      await show(
        <>
          <CaptureApi clients={clients} />
          <DocumentEditorScreen mode="new" kind="invoice" contactId={CON_ID} />
        </>,
      );
      await waitFor(
        () => root.container().querySelector('[data-testid="editor-issue-button"]') !== null,
      );
      await change("editor-line-desc-0", "Before");
      await change("editor-line-price-0", "1000");
      await waitFor(() =>
        Arr.some(calls, (c) => c.method === "POST" && Str.endsWith("/documents")(c.path)),
      );
      await change("editor-line-desc-0", "After");
      if (leave) await show(<CaptureApi clients={clients} />);
      wait.resolve();
      if (!leave) await waitFor(() => Arr.some(replaced, (h) => Str.includes("pending=")(h)));
      const api = clients.current;
      if (api === undefined) throw new Error("Missing API");
      const outbox = await api.store((store) =>
        store.outbox({ _tag: "Workspace", workspaceId: WS_ID }).pipe(
          Effect.repeat({
            until: (rows) => rows.length >= 2,
            schedule: Schedule.spaced("10 millis"),
            times: 150,
          }),
        ),
      );
      if (outbox._tag !== "Ok") throw new Error("Missing pending outbox");
      expect(Arr.map(outbox.value, (r) => r.kind)).toEqual([
        "documents.createDraft",
        "documents.editDraft",
      ]);
      expect(outbox.value[1]).toMatchObject({
        target: { _tag: "Pending", intentId: outbox.value[0]?.id },
        payload: { lines: [{ description: "After" }] },
      });
      const create = outbox.value[0];
      if (create === undefined) throw new Error("Missing create");
      mockParams = { kind: "invoice", pending: create.id };
      await show(<DocumentNewRoute />);
      await waitFor(
        () =>
          root.container().querySelector<HTMLInputElement>('[data-testid="editor-line-desc-0"]')
            ?.value === "After",
        "trailing edit reopened",
      );
    },
  );

  test("failed lookups can be retried alongside a new draft without losing edits", async () => {
    denyLookups = true;
    await show(<DocumentEditorScreen mode="new" kind="invoice" contactId={CON_ID} />);
    const warning = () =>
      Str.includes("Some saved invoice settings are unavailable")(
        root.container().textContent ?? "",
      );
    await waitFor(warning, "lookup failure");
    await change("editor-line-desc-0", "Keep this");
    await waitFor(
      () => root.container().querySelector('[role="alert"] button') !== null,
      "retry available",
    );
    denyLookups = false;
    const retry = root.container().querySelector('[role="alert"] button');
    await act(() => reactEventHandler(retry, "onClick")());
    await waitFor(
      () =>
        !warning() &&
        root.container().querySelector('[data-testid="editor-issue-button"]') !== null,
      "lookup recovery",
    );
    expect(
      root.container().querySelector<HTMLInputElement>('[data-testid="editor-line-desc-0"]')?.value,
    ).toBe("Keep this");
  });

  test("a queued draft reopens from Documents and chains edits to its pending create", async () => {
    queueDraftCreate = true;
    const { CaptureApi } = await import("../expenses/expenses-probe");
    await show(<DocumentEditorScreen mode="new" kind="invoice" contactId={CON_ID} />);
    await waitFor(
      () => root.container().querySelector('[data-testid="editor-line-desc-0"]') !== null,
      "new document editor",
    );
    await change("editor-line-desc-0", "Offline audit work");
    await change("editor-line-price-0", "1000");
    await waitFor(
      () => Arr.some(replaced, (href) => Str.includes("pending=")(href)),
      "queued create",
    );

    const pendingRoute = Option.getOrThrow(
      Arr.findLast(replaced, (href) => Str.includes("pending=")(href)),
    );
    const pendingIntentId = new URL(pendingRoute, "https://mobile.example").searchParams.get(
      "pending",
    );
    if (pendingIntentId === null) throw new Error("Missing pending intent id");

    await root.render(null);
    mockParams = { kind: "invoice", pending: pendingIntentId };
    const pendingClients: MountedApi = {};
    await show(
      <>
        <CaptureApi clients={pendingClients} />
        <DocumentNewRoute />
      </>,
    );
    const description = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="editor-line-desc-0"]');
    await waitFor(() => description()?.value === "Offline audit work", "pending draft reopened");
    await change("editor-line-desc-0", "Offline audit revision");
    await waitFor(
      () =>
        Str.includes("Waiting to sync")(
          root.container().querySelector('[testid="autosave-status"]')?.textContent ?? "",
        ),
      "pending edit autosaved",
    );

    const api = pendingClients.current;
    if (api === undefined) throw new Error("Missing re-opened API");
    const outbox = await api.store((store) =>
      store.outbox({ _tag: "Workspace", workspaceId: WS_ID }),
    );
    if (outbox._tag !== "Ok") throw new Error("Missing pending outbox");
    const edit = Arr.findFirst(outbox.value, (intent) => intent.kind === "documents.editDraft");
    expect(Option.getOrThrow(edit).target).toMatchObject({
      _tag: "Pending",
      intentId: pendingIntentId,
    });

    await root.render(null);
    mockParams = {};
    await show(<DocumentsListScreen />);
    await waitFor(
      () =>
        root.container().querySelector(`[data-testid="pending-document-${pendingIntentId}"]`) !==
        null,
      "pending draft in Documents",
    );
    const pendingRow = root
      .container()
      .querySelector(`[data-testid="pending-document-${pendingIntentId}"] button`);
    await act(() => reactEventHandler(pendingRow, "onClick")());
    expect(
      Arr.some(pushed, (href) =>
        Str.includes(`/documents/new/invoice?pending=${pendingIntentId}`)(href),
      ),
    ).toBe(true);

    await root.render(null);
    mockParams = { kind: "invoice", pending: pendingIntentId };
    await show(<DocumentNewRoute />);
    await waitFor(
      () => description()?.value === "Offline audit revision",
      "edited pending draft reopened",
    );
  });

  test("retries a committed issue-from-input with the same key after the response is lost", async () => {
    const path = `/api/v1/workspaces/${WS_ID}/documents/issue`;
    dropNext = path;
    await show(<DocumentEditorScreen mode="new" kind="invoice" contactId={CON_ID} />);
    await waitFor(
      () => root.container().querySelector('[data-testid="editor-line-desc-0"]') !== null,
    );
    await act(() => {
      for (const [testId, value] of [
        ["editor-line-desc-0", "Audit work"],
        ["editor-line-price-0", "1000"],
      ] as const) {
        const input = root.container().querySelector(`[data-testid="${testId}"]`);
        reactEventHandler(
          input,
          "onChange",
        )({
          target: { value },
        });
      }
    });
    await waitFor(
      () => root.container().querySelector('[data-testid="editor-issue-button"]') !== null,
      "editor hydrated before issue",
    );
    await click("editor-issue-button");
    await waitFor(
      () =>
        Arr.some(calls, (c) => c.path === path) &&
        Str.includes("Please try again")(root.container().textContent ?? ""),
      "failed issue response",
    );
    expect(replaced).toEqual([]);
    await click("editor-issue-button");
    await waitFor(
      () => Arr.some(replaced, (href) => Str.includes(FINAL_ID)(href)),
      "retried issue",
    );

    const attempts = Arr.filter(calls, (c) => c.path === path);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.key).toMatch(uuidV7Pattern);
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
    expect(committed.size).toBe(1);
  });

  test("gates new-draft submission until workspace references hydrate while keeping early edits", async () => {
    const workspaceResponse = Promise.withResolvers<void>();
    holdWorkspaceResponse = workspaceResponse.promise;
    try {
      await show(<DocumentEditorScreen mode="new" kind="invoice" contactId={CON_ID} />);
      await waitFor(
        () => root.container().querySelector('[data-testid="editor-line-desc-0"]') !== null,
        "new draft form rendered immediately",
      );
      expect(root.container().querySelector('[data-testid="editor-save-button"]')).toBeNull();
      expect(root.container().querySelector('[data-testid="editor-issue-button"]')).toBeNull();

      await act(() => {
        for (const [testId, value] of [
          ["editor-line-desc-0", "Early edit"],
          ["editor-line-price-0", "500"],
        ] as const) {
          const input = root.container().querySelector(`[data-testid="${testId}"]`);
          reactEventHandler(
            input,
            "onChange",
          )({
            target: { value },
          });
        }
      });

      workspaceResponse.resolve();
      await waitFor(
        () => root.container().querySelector('[data-testid="editor-issue-button"]') !== null,
        "issue button enabled after hydration",
      );
      expect(root.container().querySelector('[data-testid="editor-save-button"]')).toBeNull();
      await waitFor(
        () => Arr.some(calls, (c) => c.method === "POST" && Str.endsWith("/documents")(c.path)),
        "hydrated draft autosaved",
      );
      const saveCall = Option.getOrThrow(
        Arr.findLast(calls, (c) => c.method === "POST" && Str.endsWith("/documents")(c.path)),
      );
      expect(saveCall.body).toMatchObject({
        bankAccount: "01930000-0000-7000-8000-000000000302",
        series: "01930000-0000-7000-8000-000000000601",
        lines: [{ description: "Early edit" }],
      });
    } finally {
      workspaceResponse.resolve();
    }
  });

  test("keeps untouched new draft clean after workspace defaults hydrate", async () => {
    await show(<DocumentEditorScreen mode="new" kind="invoice" />);
    await waitFor(
      () => root.container().querySelector('[data-testid="editor-issue-button"]') !== null,
      "new draft hydrated",
    );
    await Bun.sleep(1350);
    expect(root.container().querySelector('[testid="autosave-status"]')?.textContent).toBe("");
    expect(root.container().textContent ?? "").not.toContain("Check fields");
    expect(Arr.some(calls, (c) => c.method === "POST" && Str.endsWith("/documents")(c.path))).toBe(
      false,
    );
  });

  test("a 412 opens review inline and only sends a manually combined line after preview", async () => {
    wireDoc = makeWireDoc({ kind: "invoice", status: "draft", number: null, settlement: "unpaid" });
    conflictRead = () => Promise.resolve(Response.json(wireDoc));
    await show(<DocumentEditorScreen mode="edit" documentId={DOC_ID} />);
    const field = (id: string) =>
      root.container().querySelector<HTMLInputElement>(`[data-testid="${id}"]`);
    await waitFor(() => field("editor-line-qty-0") !== null, "draft ready");
    await change("editor-line-qty-0", "3");
    wireDoc = {
      ...wireDoc,
      revision: 4,
      lines: Arr.map(wireDoc.lines, (line) => ({ ...line, unitPrice: "120" })),
    };
    await waitFor(() => field("review-lines-mine") !== null, "inline line review");
    expect(field("editor-line-qty-0")?.value).toBe("3");
    expect(field("review-submit")?.disabled).toBe(true);
    await change("editor-line-price-0", "120");
    await click("review-lines-manual");
    expect(field("review-submit")?.disabled).toBe(false);
    expect(root.container().textContent).toContain("435.60");
    const patches = () => Arr.filter(calls, (c) => c.method === "PATCH");
    expect(patches()).toHaveLength(1);
    await click("review-submit");
    await waitFor(() => patches().length === 2, "reviewed replacement");
    expect(patches()[1]?.ifMatch).toBe('"4"');
    expect(patches()[1]?.body).toMatchObject({
      lines: [expect.objectContaining({ quantity: "3", unitPrice: "120" })],
    });
  }, 10000);

  test("document conflict reload validates the revision and ignores superseded edits", async () => {
    wireDoc = makeWireDoc({ kind: "invoice", status: "draft", number: null, settlement: "unpaid" });
    const clients: MountedApi = {};
    const { CaptureApi } = await import("../expenses/expenses-probe");
    conflictRead = () => Promise.resolve(Response.json(wireDoc));
    await show(
      <>
        <CaptureApi clients={clients} />
        <DocumentEditorScreen mode="edit" documentId={DOC_ID} />
      </>,
    );
    const field = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="editor-line-desc-0"]');
    const reload = () => root.container().querySelector('[data-testid="review-retry"]');
    await waitFor(() => field() !== null, "document ready");
    const api = clients.current;
    if (api === undefined) throw new Error("Missing mounted API");
    await api.session((session) => session.sync(WS_ID));
    await api.store((store) =>
      store.get({ collection: "documents", id: DOC_ID, workspaceId: WS_ID, policy: "serverOnly" }),
    );
    await change("editor-line-desc-0", "Unsaved edits");
    wireDoc = {
      ...wireDoc,
      revision: 4,
      lines: Arr.map(wireDoc.lines, (line) => ({ ...line, description: "server edit" })),
    };
    let failed = 0;
    conflictRead = () => {
      failed += 1;
      return Promise.resolve(new Response(null, { status: 503 }));
    };
    await act(async () => {
      await Bun.sleep(1100);
    });
    await waitFor(() => reload() !== null, "stale draft");
    const before = failed;
    await click("review-retry");
    await waitFor(() => failed > before && reload() !== null, "failed server reload");
    expect(field()?.value).toBe("Unsaved edits");
    expect(reload()).not.toBeNull();
    const held = Promise.withResolvers<Response>();
    let pending = false;
    conflictRead = () => {
      pending = true;
      return held.promise.then((response) => response.clone());
    };
    await click("review-retry");
    await waitFor(() => pending, "reload started");
    await change("editor-line-desc-0", "Typed while reloading");
    await act(async () => {
      held.resolve(Response.json(wireDoc));
      await Bun.sleep(100);
    });
    expect(field()?.value).toBe("Typed while reloading");
    conflictRead = () => Promise.resolve(Response.json(wireDoc));
    await waitFor(
      () => root.container().querySelector('[data-testid="review-lines-latest"]') !== null,
      "restored review",
    );
    expect(field()?.value).toBe("Typed while reloading");
    await click("review-lines-latest");
    await click("review-submit");
    await waitFor(() => field()?.value === "server edit", "validated draft");
    expect(reload()).toBeNull();
  });

  test("a first autosave validates its saved ID before replacing the new-document route", async () => {
    wireDoc = makeWireDoc({
      id: FINAL_ID,
      kind: "invoice",
      status: "draft",
      number: null,
      settlement: "unpaid",
    });
    const clients: MountedApi = {};
    const { CaptureApi } = await import("../expenses/expenses-probe");
    conflictRead = () => Promise.resolve(Response.json(wireDoc));
    await show(
      <>
        <CaptureApi clients={clients} />
        <DocumentEditorScreen mode="new" kind="invoice" contactId={CON_ID} />
      </>,
    );
    const field = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="editor-line-desc-0"]');
    const reload = () => root.container().querySelector('[data-testid="autosave-reload"]');
    await waitFor(() => field() !== null, "new draft");
    const api = clients.current;
    if (api === undefined) throw new Error("Missing mounted API");
    await api.session((session) => session.sync(WS_ID));
    await change("editor-line-desc-0", "Audit work");
    await change("editor-line-price-0", "1000");
    await act(async () => {
      await Bun.sleep(1250);
    });
    await waitFor(
      () => Arr.some(calls, (c) => c.method === "POST" && Str.endsWith("/documents")(c.path)),
      "first autosave",
    );
    await api.session((session) => session.sync(WS_ID));
    const read = () =>
      api.store((store) =>
        store.get({ collection: "documents", workspaceId: WS_ID, id: FINAL_ID }),
      );
    await read();
    const warm = await read();
    if (warm._tag !== "Ok") throw new Error("Missing warm document");
    expect(warm.value.source).toBe("cache");
    expect(warm.value.value.revision).toBe(3);
    wireDoc = {
      ...wireDoc,
      revision: 4,
      lines: Arr.map(wireDoc.lines, (line) => ({ ...line, description: "server edit" })),
    };
    let failed = 0;
    conflictRead = () => {
      failed += 1;
      return Promise.resolve(new Response(null, { status: 503 }));
    };
    await change("editor-line-desc-0", "Unsaved edits");
    await act(async () => {
      await Bun.sleep(1250);
    });
    await waitFor(() => reload() !== null, "stale saved draft");
    const before = failed;
    await click("autosave-reload");
    await waitFor(() => failed > before, "failed reload");
    expect(replaced).toEqual([]);
    expect(field()?.value).toBe("Unsaved edits");
    expect(reload()).not.toBeNull();
    const setItem = AsyncStorage.setItem.bind(AsyncStorage);
    const refused: string[] = [];
    const storage = spyOn(AsyncStorage, "setItem").mockImplementation((key, value) => {
      if (
        refused.length === 0 &&
        Str.endsWith(":cache")(key) &&
        Str.includes("server edit")(value)
      ) {
        refused.push(key);
        return Promise.reject(new Error("storage full"));
      }
      return setItem(key, value);
    });
    try {
      conflictRead = () => Promise.resolve(Response.json(wireDoc));
      await click("autosave-reload");
      await waitFor(
        () => Arr.some(replaced, (href) => Str.includes(FINAL_ID)(href)),
        "validated edit route",
      );
      mockParams = { id: FINAL_ID };
      const settings = Promise.withResolvers<void>();
      const refetch = Promise.withResolvers<void>();
      holdWorkspaceResponse = settings.promise;
      const heldWorkspaceLookup = api.store((store) =>
        store.lookup({ kind: "workspace", workspaceId: WS_ID, policy: "networkFirst" }),
      );
      await show(<DocumentEditRoute />);
      await waitFor(() => holdWorkspaceResponse === null, "pending workspace settings");
      documentChanged = true;
      let refetching = false;
      conflictRead = async () => {
        refetching = true;
        await refetch.promise;
        return Response.json(wireDoc);
      };
      const sync = api.session((session) => session.sync(WS_ID));
      try {
        await waitFor(() => refetching, "document invalidation");
        await act(async () => {
          await Bun.sleep(100);
        });
        settings.resolve();
        await waitFor(() => field() !== null, "draft before sync completes");
        expect(field()?.value).toBe("server edit");
      } finally {
        settings.resolve();
        await heldWorkspaceLookup;
        refetch.resolve();
        await sync;
      }
    } finally {
      storage.mockRestore();
    }
    expect(refused).toHaveLength(1);
    await waitFor(() => field()?.value === "server edit", "validated draft on destination");
    expect(reload()).toBeNull();
  }, 10000);

  test("issue retry keeps the successful PATCH revision and skips the already applied edit", async () => {
    const path = `/api/v1/workspaces/${WS_ID}/documents/${DOC_ID}/issue`;
    wireDoc = makeWireDoc({ kind: "invoice", status: "draft", number: null, settlement: "unpaid" });
    dropNext = path;
    await show(<DocumentEditorScreen mode="edit" documentId={DOC_ID} />);
    await waitFor(
      () => root.container().querySelector('[data-testid="editor-issue-button"]') !== null,
    );

    await change("editor-note", "Saved before issue");
    await click("editor-issue-button");
    await waitFor(
      () =>
        Arr.some(calls, (c) => c.path === path) &&
        Str.includes("Please try again")(root.container().textContent ?? ""),
      "failed issue after PATCH",
    );
    await click("editor-issue-button");
    await waitFor(
      () => Arr.some(replaced, (href) => Str.includes(DOC_ID)(href)),
      "retried draft issue",
    );

    const edits = Arr.filter(calls, (c) => c.method === "PATCH");
    expect(edits).toHaveLength(1);
    expect(edits[0]?.ifMatch).toBe('"3"');
    const attempts = Arr.filter(calls, (c) => c.path === path);
    expect(Arr.map(attempts, (c) => c.ifMatch)).toEqual(['"4"', '"4"']);
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
    expect(committed.size).toBe(1);
  });

  test("reopening a patched draft retries issue at the saved revision and key", async () => {
    const path = `/api/v1/workspaces/${WS_ID}/documents/${DOC_ID}/issue`;
    wireDoc = makeWireDoc({ kind: "invoice", status: "draft", number: null, settlement: "unpaid" });
    dropNext = path;
    dropIssueBeforeCommit = true;
    await show(<DocumentEditorScreen mode="edit" documentId={DOC_ID} />);
    const editorReady = () =>
      root.container().querySelector('[data-testid="editor-issue-button"]') !== null;
    await waitFor(editorReady);
    await change("editor-note", "Saved before issue");
    await click("editor-issue-button");
    await waitFor(() => Str.includes("Please try again")(root.container().textContent ?? ""));

    await root.render(null);
    await show(<DocumentEditorScreen mode="edit" documentId={DOC_ID} />);
    await waitFor(editorReady);
    await click("editor-issue-button");
    await waitFor(
      () => Arr.some(replaced, (href) => Str.includes(DOC_ID)(href)),
      "retried after reopening",
    );

    expect(
      Arr.map(
        Arr.filter(calls, (c) => c.method === "PATCH"),
        (c) => c.ifMatch,
      ),
    ).toEqual(['"3"']);
    const attempts = Arr.filter(calls, (c) => c.path === path);
    expect(Arr.map(attempts, (c) => c.ifMatch)).toEqual(['"4"', '"4"']);
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
    expect(committed.size).toBe(1);
  });

  test("a refreshed balance with the same value preserves a partial payment", async () => {
    const doc = await Schema.decodeEffect(Schema.toCodecJson(DocumentView))(makeWireDoc()).pipe(
      Effect.runPromise,
    );
    const renderPayment = () =>
      show(
        <RecordPaymentModal
          visible
          doc={doc}
          workspaceId={WS_ID}
          defaultAmount={BigDecimal.fromBigInt(1210n)}
          showPtdNotice={false}
          onClose={() => undefined}
          onRecorded={() => undefined}
        />,
      );
    await renderPayment();
    await waitFor(
      () => root.container().querySelector('[data-testid="payment-amount-input"]') !== null,
    );
    await change("payment-amount-input", "100");
    await renderPayment();
    expect(
      root.container().querySelector<HTMLInputElement>('[data-testid="payment-amount-input"]')
        ?.value,
    ).toBe("100");
  });

  test("document payment retries keep the key after the response body is lost", async () => {
    dropNext = `/api/v1/workspaces/${WS_ID}/payments`;
    mockParams = { id: DOC_ID, dialog: "payment" };
    await show(<DocumentDetailScreen />);
    await waitFor(
      () => root.container().querySelector('[data-testid="payment-amount-input"]') !== null,
    );
    await act(() => {
      const amount = root.container().querySelector('[data-testid="payment-amount-input"]');
      reactEventHandler(
        amount,
        "onChange",
      )({
        target: { value: "100" },
      });
    });
    await click("payment-modal-submit");
    await waitFor(
      () => Arr.some(overlay.toasts, (message) => Str.includes("Please try again")(message)),
      "first payment response lost",
    );
    await click("payment-modal-submit");
    await waitFor(() => overlay.toasts.includes("Payment recorded"), "payment retry confirmed");

    const attempts = Arr.filter(
      calls,
      (c) => c.method === "POST" && Str.endsWith("/payments")(c.path),
    );
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.body).toMatchObject({ amount: { amount: "100" } });
    expect(attempts[0]?.key).toBeTruthy();
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
    expect(attempts[1]?.body).toEqual(attempts[0]?.body);
  });

  test("a new payment gets its own key when its details match an earlier ambiguous write", async () => {
    const path = `/api/v1/workspaces/${WS_ID}/payments`;
    dropNext = path;
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    const paymentReady = () =>
      root.container().querySelector('[data-testid="payment-amount-input"]') !== null &&
      Str.includes("Wire")(root.container().textContent ?? "");

    await show(<DocumentDetailScreen />);
    await waitFor(paymentReady);
    await change("payment-amount-input", "100");
    await click("payment-modal-submit");
    await waitFor(() =>
      Arr.some(overlay.toasts, (message) => Str.includes("Please try again")(message)),
    );

    await change("payment-amount-input", "200");
    await click("payment-modal-submit");
    await waitFor(() => overlay.toasts.includes("Payment recorded"));
    await waitFor(
      () => root.container().querySelector('[data-testid="payments-tab-record"]') !== null,
    );
    await settle();
    await click("payments-tab-record");
    await waitFor(paymentReady);
    dropNext = path;
    await change("payment-amount-input", "100");
    await click("payment-modal-submit");
    await waitFor(
      () =>
        Arr.filter(overlay.toasts, (message) => Str.includes("Please try again")(message))
          .length === 2,
    );

    await root.render(null);
    await show(<DocumentDetailScreen />);
    await waitFor(paymentReady);
    await change("payment-amount-input", "100");
    await click("payment-modal-submit");
    await waitFor(
      () => Arr.filter(overlay.toasts, (message) => message === "Payment recorded").length === 2,
    );

    const attempts = Arr.filter(
      calls,
      (c) => c.method === "POST" && Str.endsWith("/payments")(c.path),
    );
    expect(attempts).toHaveLength(4);
    expect(attempts[2]?.body).toEqual(attempts[0]?.body);
    expect(attempts[3]?.body).toEqual(attempts[2]?.body);
    expect(attempts[3]?.key).toBe(attempts[2]?.key);
    expect(new Set(Arr.map(attempts, ({ key }) => key)).size).toBe(3);
  });

  test("a replayed template import opens the created draft's effective fields", async () => {
    const path = `/api/v1/workspaces/${WS_ID}/templates/${TEMPLATE_ID}/documents`;
    dropNext = path;
    wireDoc = makeWireDoc({
      status: "draft",
      kind: "invoice",
      number: null,
      settlement: "unpaid",
    });
    mockParams = { kind: "invoice", template: TEMPLATE_ID };
    await show(<DocumentNewRoute />);
    await waitFor(
      () => root.container().querySelector('[data-testid="template-import-retry"]') !== null,
    );
    await root.render(null);
    await show(<DocumentNewRoute />);
    await waitFor(() => replaced.length === 1, "template draft opened");
    const attempts = Arr.filter(calls, (call) => call.path === path);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.body).toEqual({
      as: "draft",
      patch: {
        contact: CON_ID,
        language: "en",
        series: CONTACT_SERIES,
        note: "Imported template note",
        pricesIncludeVat: true,
      },
    });
    expect(attempts[0]?.key).toBeTruthy();
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
    expect(attempts[1]?.body).toEqual(attempts[0]?.body);
    expect(replaced[0]).toBe(`/w/${WS_SLUG}/documents/${DOC_ID}/edit`);

    mockParams = { id: DOC_ID };
    await show(<DocumentEditRoute />);
    await waitFor(
      () =>
        root.container().querySelector<HTMLInputElement>('[data-testid="editor-note"]')?.value ===
        "Imported template note",
      "template note loaded",
    );
    const line = root
      .container()
      .querySelector<HTMLInputElement>('[data-testid="editor-line-desc-0"]');
    expect(line?.value).toBe("Development sprint");
    expect(
      Arr.some(
        calls,
        (call) => call.method === "GET" && call.path === `/api/v1/workspaces/${WS_ID}/lookups`,
      ),
    ).toBe(true);
    await change("editor-line-desc-0", "Edited development sprint");
    await waitFor(() => Arr.some(calls, (call) => call.method === "PATCH"), "template draft saved");
    expect(
      Option.getOrUndefined(Arr.findFirst(calls, (call) => call.method === "PATCH"))?.body,
    ).toEqual({
      lines: [expect.objectContaining({ description: "Edited development sprint" })],
    });
    expect(templateTerms).toEqual({
      language: "en",
      series: CONTACT_SERIES,
      pricesIncludeVat: true,
    });
  });
  const paymentPath = `/api/v1/workspaces/${WS_ID}/payments`;
  const paymentAttempts = () =>
    Arr.filter(calls, (c) => c.method === "POST" && Str.endsWith("/payments")(c.path));
  const paymentReady = () =>
    root.container().querySelector('[data-testid="payment-amount-input"]') !== null &&
    Str.includes("Wire")(root.container().textContent ?? "");
  const lostToasts = () =>
    Arr.filter(overlay.toasts, (m) => Str.includes("Please try again")(m)).length;
  const recordedToasts = () => Arr.filter(overlay.toasts, (m) => m === "Payment recorded").length;
  // Let reloads started by the previous screen settle before it unmounts.
  const settle = () =>
    act(async () => {
      await Effect.runPromise(Effect.sleep(25));
    });
  const openPaymentForm = async () => {
    await settle();
    await root.render(null);
    await show(<DocumentDetailScreen />);
    await waitFor(paymentReady, "payment form open");
  };
  const submitPayment = async (amount: string) => {
    await change("payment-amount-input", amount);
    await click("payment-modal-submit");
  };

  const paymentInput = (field: string) =>
    root.container().querySelector<HTMLInputElement>(`[data-testid="payment-${field}-input"]`)
      ?.value;
  const draftSaved = () => Str.includes("Local draft saved")(root.container().textContent ?? "");

  test("a local payment draft reopens without notes and clears only after online confirmation", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    await openPaymentForm();
    await change("payment-amount-input", "42");
    await change("payment-date-input", "2026-11-24");
    await change("payment-note-input", "private note");
    await click("payment-draft-save");
    await waitFor(draftSaved, "saved draft");
    await openPaymentForm();
    expect(paymentInput("amount")).toBe("42");
    expect(paymentInput("date")).toBe("2026-11-24");
    expect(paymentInput("note")).toBe("");
    expect(paymentAttempts()).toHaveLength(0);
    expect(recordedToasts()).toBe(0);
    await click("payment-modal-submit");
    await waitFor(() => recordedToasts() === 1, "payment confirmed");
    expect(paymentAttempts()[0]?.ifMatch).toBe('"3"');
    await openPaymentForm();
    expect(draftSaved()).toBe(false);
    expect(paymentInput("amount")).not.toBe("42");
  });

  test("an offline confirmation leaves a draft and never submits it on reconnect", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    await openPaymentForm();
    offline = true;
    await submitPayment("63");
    await waitFor(draftSaved, "offline draft");
    expect(paymentInput("amount")).toBe("63");
    offline = false;
    await openPaymentForm();
    expect(paymentInput("amount")).toBe("63");
    expect(paymentAttempts()).toHaveLength(0);
    expect(recordedToasts()).toBe(0);
  });

  test("lost workspace access blocks a restored payment before posting", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    await openPaymentForm();
    await change("payment-amount-input", "84");
    await click("payment-draft-save");
    await waitFor(draftSaved);
    await openPaymentForm();
    membershipRevoked = true;
    await click("payment-modal-submit");
    await waitFor(() => overlay.toasts.length > 0, "membership error");
    expect(paymentAttempts()).toHaveLength(0);
    expect(recordedToasts()).toBe(0);
  });

  test("a payment draft for an older revision needs to be discarded before recording", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    await openPaymentForm();
    await change("payment-amount-input", "70");
    await click("payment-draft-save");
    await waitFor(draftSaved);
    await root.render(null);
    await openInvoiceActions("member", { revision: 4 });
    await click("quick-action-record-payment");
    await waitFor(
      () => Str.includes("The document changed.")(root.container().textContent ?? ""),
      "revision warning",
    );
    expect(paymentInput("amount")).toBe("70");
    expect(
      root.container().querySelector<HTMLButtonElement>('[data-testid="payment-modal-submit"]')
        ?.disabled,
    ).toBe(true);
    await click("payment-draft-discard");
    await waitFor(() => paymentInput("amount") === undefined);
    expect(paymentAttempts()).toHaveLength(0);
  });

  test("a reopened payment form retries an unresolved payment with its exact key", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    dropNext = paymentPath;
    await openPaymentForm();
    await submitPayment("100");
    await waitFor(() => lostToasts() === 1, "first response lost");

    await openPaymentForm();
    await submitPayment("100");
    await waitFor(() => recordedToasts() === 1, "retry after reopening confirmed");

    const attempts = paymentAttempts();
    expect(attempts).toHaveLength(2);
    expect(attempts[1]?.body).toEqual(attempts[0]?.body);
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
  });

  test("a payment form reopened after a confirmed payment does not reuse an older unresolved key", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    dropNext = paymentPath;
    await openPaymentForm();
    await submitPayment("100");
    await waitFor(() => lostToasts() === 1, "payment A response lost");
    await submitPayment("200");
    await waitFor(() => recordedToasts() === 1, "payment B confirmed");

    await openPaymentForm();
    await submitPayment("100");
    await waitFor(() => recordedToasts() === 2, "new payment confirmed");

    const attempts = paymentAttempts();
    expect(attempts).toHaveLength(3);
    expect(attempts[2]?.body).toEqual(attempts[0]?.body);
    expect(new Set(Arr.map(attempts, ({ key }) => key)).size).toBe(3);
  });

  test("a confirmed payment keeps its key when the next form scope cannot be stored", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    const setItem = AsyncStorage.setItem;
    let failScope = true;
    AsyncStorage.setItem = (slot: string, value: string) => {
      if (failScope && Str.startsWith("kvitbit.payment-form.v1.")(slot)) {
        failScope = false;
        return Promise.reject(new Error("storage full"));
      }
      return setItem(slot, value);
    };
    try {
      await openPaymentForm();
      await submitPayment("300");
      // The payment committed, but the client could not record that. It reports an unknown outcome.
      await waitFor(
        () => overlay.toasts.includes("Connect to the internet to continue."),
        "scope commit failure reported",
      );
      await openPaymentForm();
      await submitPayment("300");
      await waitFor(() => recordedToasts() === 1, "replayed payment confirmed");
      await openPaymentForm();
      await submitPayment("300");
      await waitFor(() => recordedToasts() === 2, "next payment confirmed");
    } finally {
      AsyncStorage.setItem = setItem;
    }

    const attempts = paymentAttempts();
    expect(attempts).toHaveLength(3);
    expect(attempts[1]?.key).toBe(attempts[0]?.key);
    expect(attempts[2]?.key).not.toBe(attempts[0]?.key);
  });

  test("an unresolved payment past the replay window asks for reconciliation instead of resending", async () => {
    mockParams = { id: DOC_ID, tab: "payments", dialog: "payment" };
    dropNext = paymentPath;
    await openPaymentForm();
    await submitPayment("400");
    await waitFor(() => lostToasts() === 1, "payment response lost");
    DateTime.now.pipe(
      Effect.map(DateTime.add({ hours: 25 })),
      Effect.map(DateTime.toDateUtc),
      Effect.runSync,
      setSystemTime,
    );
    try {
      await submitPayment("400");
      await waitFor(
        () => Arr.some(overlay.toasts, (m) => Str.includes("may already have been saved")(m)),
        "reconciliation shown",
      );
    } finally {
      setSystemTime();
    }
    expect(paymentAttempts()).toHaveLength(1);
  });

  const importTemplateDraft = async () => {
    wireDoc = makeWireDoc({ status: "draft", kind: "invoice", number: null, settlement: "unpaid" });
    mockParams = { kind: "invoice", template: TEMPLATE_ID };
    await show(<DocumentNewRoute />);
    await waitFor(() => replaced.length === 1, "template draft opened");
    mockParams = { id: DOC_ID };
  };
  const noteValue = () =>
    root.container().querySelector<HTMLInputElement>('[data-testid="editor-note"]')?.value;
  const openEditor = async () => {
    await settle();
    await root.render(null);
    await show(<DocumentEditRoute />);
    await waitFor(
      () =>
        root.container().querySelector('[data-testid="editor-issue-button"]') !== null ||
        root.container().querySelector('[data-testid="editor-save-button"]') !== null,
      "editor open",
    );
  };
  const saveEdit = async (description: string) => {
    const before = Arr.filter(calls, (call) => call.method === "PATCH").length;
    replaced.length = 0;
    await change("editor-line-desc-0", description);
    await waitFor(
      () => Arr.filter(calls, (call) => call.method === "PATCH").length === before + 1,
      "saved",
    );
    const writes = Arr.filter(calls, (call) => call.method === "PATCH");
    return writes.at(-1);
  };

  test("imported template fields survive saving and reopening the draft", async () => {
    await importTemplateDraft();
    await openEditor();
    await waitFor(() => noteValue() === "Newer template note", "imported note loaded");
    await change("editor-note", "Edited note");
    const first = await saveEdit("First edit");
    expect(first?.ifMatch).toBe('"3"');
    expect(first?.body).toMatchObject({ note: "Edited note" });

    await openEditor();
    await waitFor(() => noteValue() === "Edited note", "saved note reopened");
    const second = await saveEdit("Second edit");
    expect(second?.ifMatch).toBe('"4"');
    expect(second?.body).toEqual({
      lines: [expect.objectContaining({ description: "Second edit" })],
    });
    expect(templateTerms).toEqual({
      language: "en",
      series: CONTACT_SERIES,
      pricesIncludeVat: true,
    });
  });

  test("a revision this client did not write does not reuse the imported snapshot", async () => {
    await importTemplateDraft();
    wireDoc = { ...wireDoc, revision: wireDoc.revision + 1 };
    await show(<DocumentEditRoute />);
    await waitFor(() => Str.includes("Editing is paused")(root.container().textContent ?? ""));
    expect(noteValue()).toBeUndefined();
    expect(root.container().querySelector('[data-testid="editor-save-button"]')).toBeNull();
    expect(Arr.filter(calls, (call) => call.method === "PATCH")).toHaveLength(0);
  });

  test("an acknowledged template draft edit recovers after its snapshot write fails", async () => {
    await importTemplateDraft();
    await openEditor();
    await change("editor-note", "Recover this edited note");
    replaced.length = 0;
    const setItem = AsyncStorage.setItem.bind(AsyncStorage);
    const storage = spyOn(AsyncStorage, "setItem").mockImplementation(async (key, value) => {
      if (Str.startsWith("kvitbit.template-draft.v1.")(key))
        throw new Error("Test storage is full");
      await setItem(key, value);
    });
    try {
      await waitFor(
        () => Str.includes("The document was saved, but")(root.container().textContent ?? ""),
        "local checkpoint failure shown",
      );
      expect(wireDoc.revision).toBe(4);
      expect(replaced).toHaveLength(0);
      expect(root.container().querySelector('[data-testid="editor-save-button"]')).toBeNull();
      await click("editor-template-checkpoint-retry");
      expect(Arr.filter(calls, (call) => call.method === "PATCH")).toHaveLength(1);
    } finally {
      storage.mockRestore();
    }

    await openEditor();
    expect(noteValue()).toBe("Recover this edited note");
    const second = await saveEdit("Update just the description");
    expect(second?.ifMatch).toBe('"4"');
    expect(second?.body).toEqual({
      lines: [expect.objectContaining({ description: "Update just the description" })],
    });
    expect(templateTerms).toEqual({
      language: "en",
      series: CONTACT_SERIES,
      pricesIncludeVat: true,
    });
  });

  test("an editor refresh cannot submit a template draft against an unrelated newer revision", async () => {
    await importTemplateDraft();
    const fxResponse = Promise.withResolvers<void>();
    holdFxResponse = fxResponse.promise;
    try {
      await openEditor();
      await waitFor(() => holdFxResponse === null, "old session's FX request is in flight");
      await change("editor-line-desc-0", "Local edit before refresh");
      wireDoc = { ...wireDoc, revision: wireDoc.revision + 1 };
      const reads = () =>
        Arr.filter(
          calls,
          (call) => call.method === "GET" && Str.endsWith(`/documents/${DOC_ID}`)(call.path),
        ).length;
      const before = reads();
      await show(<DocumentEditRoute />, "refreshed");
      await waitFor(() => reads() > before, "document reloaded");
      await settle();
      await change("editor-line-desc-0", "Edit after refresh");
      await waitFor(() => Str.includes("Updated elsewhere")(root.container().textContent ?? ""));
      expect(Arr.filter(calls, (call) => call.method === "PATCH")).toHaveLength(0);
    } finally {
      fxResponse.resolve();
    }
  });

  test("issuing an imported draft from detail carries its known template settings forward", async () => {
    await importTemplateDraft();
    await openEditor();
    await show(<DocumentDetailScreen />);
    await waitFor(
      () => root.container().querySelector('[data-testid="detail-action-issue"]') !== null,
    );
    await click("detail-action-issue");
    await waitFor(() => Arr.some(overlay.toasts, (message) => Str.includes("2026-0099")(message)));
    await openEditor();
    expect(noteValue()).toBe("Newer template note");
  });

  test("an expired template import starts fresh only after explicit reconciliation confirmation", async () => {
    const path = `/api/v1/workspaces/${WS_ID}/templates/${TEMPLATE_ID}/documents`;
    const recoveredId = DocumentId.make("01930000-0000-7000-8000-000000000199");
    dropNext = path;
    wireDoc = makeWireDoc({
      id: recoveredId,
      status: "draft",
      kind: "invoice",
      number: null,
      settlement: "unpaid",
    });
    mockParams = { kind: "invoice", template: TEMPLATE_ID };
    await show(<DocumentNewRoute />);
    await waitFor(
      () => root.container().querySelector('[data-testid="template-import-retry"]') !== null,
    );
    DateTime.now.pipe(
      Effect.map(DateTime.add({ hours: 25 })),
      Effect.map(DateTime.toDateUtc),
      Effect.runSync,
      setSystemTime,
    );
    try {
      await root.render(null);
      await show(<DocumentNewRoute />);
      await waitFor(
        () => Str.includes("may already have been saved")(root.container().textContent ?? ""),
        "reconciliation shown",
      );
      expect(root.container().querySelector('[data-testid="template-import-retry"]')).toBeNull();
      expect(Arr.filter(calls, (call) => call.path === path)).toHaveLength(1);
      expect(replaced).toHaveLength(0);

      await click("template-import-review-documents");
      expect(replaced).toHaveLength(1);
      expect(templateTerms).toEqual({
        language: "en",
        series: CONTACT_SERIES,
        pricesIncludeVat: true,
      });
      mockParams = { id: recoveredId };
      await openEditor();
      expect(root.container().textContent).toContain("Some saved settings are unavailable");
      expect(root.container().querySelector('[data-testid="editor-preview-total"]')).toBeNull();
      const edit = await saveEdit("Change only the description");
      expect(edit?.ifMatch).toBe('"3"');
      expect(edit?.body).toEqual({
        lines: [expect.objectContaining({ description: "Change only the description" })],
      });
      expect(templateTerms).toEqual({
        language: "en",
        series: CONTACT_SERIES,
        pricesIncludeVat: true,
      });

      mockParams = { kind: "invoice", template: TEMPLATE_ID };
      replaced.length = 0;
      await root.render(null);
      await show(<DocumentNewRoute />);
      await waitFor(
        () => root.container().querySelector('[data-testid="template-import-start-new"]') !== null,
        "reconciliation remains available after viewing documents",
      );

      overlay.answer = false;
      await click("template-import-start-new");
      expect(Arr.filter(calls, (call) => call.path === path)).toHaveLength(1);

      wireDoc = { ...wireDoc, id: FINAL_ID, revision: 1 };
      overlay.answer = true;
      await click("template-import-start-new");
      await waitFor(() => replaced.length === 1, "new import opens its draft");
      const attempts = Arr.filter(calls, (call) => call.path === path);
      expect(attempts).toHaveLength(2);
      expect(attempts[1]?.key).not.toBe(attempts[0]?.key);
      expect(attempts[1]?.body).toMatchObject({ patch: { note: "Newer template note" } });
      expect(replaced[0]).toBe(`/w/${WS_SLUG}/documents/${FINAL_ID}/edit`);
    } finally {
      setSystemTime();
    }
  });

  test("mobile detail and editor show pricing-basis line totals and aligned summary labels", async () => {
    wireDoc = makeWireDoc({ kind: "invoice", number: "2026-001" });
    mockParams = { id: DOC_ID };
    await show(<DocumentDetailScreen />);
    await waitFor(
      () => Str.includes("Development sprint")(root.container().textContent ?? ""),
      "detail loaded",
    );
    const detailText = root.container().textContent ?? "";
    expect(detailText).toContain("Total excl. VAT");
    expect(detailText).toContain("Subtotal (excl. VAT)");
    expect(detailText).toContain("Total due");
    expect(detailText).toContain("Tax base:");

    await root.render(null);
    mockParams = { kind: "invoice" };
    await show(<DocumentNewRoute />);
    await waitFor(
      () => root.container().querySelector('[data-testid="editor-line-price-0"]') !== null,
      "editor loaded",
    );
    const priceInput = root.container().querySelector('[data-testid="editor-line-price-0"]');
    if (priceInput === null) throw new Error("Missing editor-line-price-0");
    await act(() => {
      reactEventHandler(priceInput, "onChange")({ target: { value: "1000" } });
    });
    await waitFor(
      () => Str.includes("Total excl. VAT")(root.container().textContent ?? ""),
      "ex-VAT line total rendered",
    );
    const editorExVatText = root.container().textContent ?? "";
    expect(editorExVatText).toContain("Total excl. VAT: CZK\u00A01,000.00");
    expect(editorExVatText).toContain("Subtotal (excl. VAT)");
    expect(editorExVatText).toContain("Total due");
    expect(editorExVatText).toContain("Tax base");
  });
});
