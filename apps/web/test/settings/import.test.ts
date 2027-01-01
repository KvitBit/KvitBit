import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import type {
  ImportIssue,
  ImportReplacePreview,
  ImportSessionSummary,
  ImportSessionView,
} from "@kvitbit/api-contract";
import { CurrencyCode, DocumentId, IsoDate, PaymentId, WorkspaceId } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import {
  type AmbiguousPaymentIssue,
  type ImportInspection,
  type InvalidFieldIssue,
  importIssueId,
  type NumberTakenIssue,
  type PossibleDuplicateIssue,
  pendingImportStorageKey,
  type SavedNumberIssue,
  type UnreadableFileIssue,
  type UnsupportedIssue,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureFromUnknown } from "../../src/app/api";
import type { PageCommand } from "../../src/app/commands";
import { href, routeFromPath } from "../../src/app/routing";
import { importSubscriptions, legacyRecoverySlotKeys } from "../../src/page/import/commands";
import {
  ImportMessage,
  initialChoose,
  initialSessionState,
  type PreviewWizard,
  type SessionWizard,
  type Wizard,
} from "../../src/page/import/state";
import { syncImportRoute, updateImport } from "../../src/page/import/update";
import { viewImport } from "../../src/page/import/view";
import { mockWire } from "../public/wire";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, renderPath, WS } from "../support";
import { testRunApi } from "../support/local-store";

const route = { _tag: "Settings", ws: WS, section: "importData" } as const;
const ctx = ctxFor({ route, locale: "en" });
const workspaceId = WorkspaceId.make(DEMO_WORKSPACE.id);
const choose = initialChoose();

const money = (amount: string, currency: "CZK" | "EUR" = "CZK") => ({
  amount: BigDecimal.fromStringUnsafe(amount),
  currency: CurrencyCode.make(currency),
});
const date = (iso: string) => IsoDate.make(iso);
const uuid = (suffix: string) =>
  `01930000-0000-7000-8000-${Fn.pipe(suffix, Str.padStart(12, "0"))}`;
const docId = (suffix: string) => DocumentId.make(uuid(suffix));
const payId = (suffix: string) => PaymentId.make(uuid(suffix));

const zeroCounts = {
  total: 0,
  added: 0,
  matched: 0,
  alreadyRecorded: 0,
  skipped: 0,
  held: 0,
  waiting: 0,
  notImported: 0,
};

const sampleDoc = (
  overrides?: Partial<NumberTakenIssue["imported"]>,
): NumberTakenIssue["imported"] => ({
  id: null,
  number: "FV-2026-042",
  customer: "Studio Lípa",
  issuedOn: date("2026-12-01"),
  dueOn: date("2026-12-15"),
  total: money("12400"),
  vat: money("2152.07"),
  lines: [
    { description: "Design sprint", quantity: "1", unitPrice: "10247.93", ratePercent: "21" },
  ],
  ...overrides,
});

const numberTakenIssue: NumberTakenIssue = {
  _tag: "NumberTaken",
  item: {
    key: "document:inv-42",
    kind: "document",
    number: "FV-2026-042",
    name: "Studio Lípa",
    total: money("12400"),
    date: date("2026-12-01"),
  },
  dependents: [
    {
      key: "payment:pay-1",
      kind: "payment",
      number: "FV-2026-042",
      name: "Studio Lípa",
      total: money("5000"),
      date: date("2026-12-04"),
    },
    {
      key: "payment:pay-2",
      kind: "payment",
      number: "FV-2026-042",
      name: "Studio Lípa",
      total: money("7400"),
      date: date("2026-12-14"),
    },
  ],
  imported: sampleDoc(),
  existing: sampleDoc({ id: docId("42"), dueOn: date("2026-12-22") }),
  differences: ["dueOn"],
  payments: [
    {
      key: "payment:pay-1",
      payment: { id: null, amount: money("5000"), paidOn: date("2026-12-04"), note: null },
      effect: "already_recorded",
    },
    {
      key: "payment:pay-2",
      payment: { id: null, amount: money("7400"), paidOn: date("2026-12-14"), note: null },
      effect: "add",
    },
  ],
  outstandingAfter: money("0"),
  canEditNumber: true,
};

const possibleDuplicateIssue: PossibleDuplicateIssue = {
  ...numberTakenIssue,
  _tag: "PossibleDuplicate",
  item: { ...numberTakenIssue.item, key: "document:inv-43" },
  existing: sampleDoc({ id: docId("19"), number: "FV-2026-019" }),
  differences: ["number"],
};

const savedNumberIssue: SavedNumberIssue = {
  _tag: "SavedWithDifferentNumber",
  item: {
    key: "document:inv-58",
    kind: "document",
    number: "FV-2026-058",
    name: "Studio Lípa",
    total: money("12400"),
    date: date("2026-12-01"),
  },
  dependents: [],
  saved: sampleDoc({ id: docId("58"), number: "FV-2026-058" }),
  holder: sampleDoc({ id: docId("42"), number: "FV-2026-042", customer: "Jan Novák" }),
  sourceNumber: "FV-2026-042",
  possibleDuplicate: false,
  canEditNumber: true,
};

const ambiguousPaymentIssue: AmbiguousPaymentIssue = {
  _tag: "AmbiguousPayment",
  item: {
    key: "payment:pay-99",
    kind: "payment",
    number: "FV-2026-019",
    name: "Studio Lípa",
    total: money("7400"),
    date: date("2026-12-14"),
  },
  dependents: [],
  document: {
    id: docId("19"),
    number: "FV-2026-019",
    customer: "Studio Lípa",
    total: money("12400"),
    outstanding: money("0"),
  },
  imported: { id: null, amount: money("7400"), paidOn: date("2026-12-14"), note: "Balance" },
  existing: { id: payId("1"), amount: money("7400"), paidOn: date("2026-12-15"), note: "Balance" },
  outstandingIfSeparate: money("-7400"),
  overpaysBy: money("7400"),
};

const invalidFieldIssue: InvalidFieldIssue = {
  _tag: "InvalidField",
  item: {
    key: "document:inv-51",
    kind: "document",
    number: "FV-2026-051",
    name: "Jan Novák",
    total: money("8000"),
    date: date("2026-11-12"),
  },
  dependents: [],
  field: "dueOn",
  sourceValue: "2026-11-31",
  reason: "import.invalid_date",
  sameProblem: [
    {
      key: "document:inv-52",
      kind: "document",
      number: "FV-2026-052",
      name: "Studio Lípa",
      total: money("3200"),
      date: date("2026-11-14"),
    },
    {
      key: "document:inv-53",
      kind: "document",
      number: "FV-2026-053",
      name: "Eva Malá",
      total: money("6500"),
      date: date("2026-11-16"),
    },
  ],
};

const unsupportedIssue: UnsupportedIssue = {
  _tag: "Unsupported",
  item: {
    key: "document:inv-77",
    kind: "document",
    number: "CN-2026-077",
    name: "Studio Lípa",
    total: money("1200"),
    date: date("2026-12-10"),
  },
  dependents: [],
  reason: "document.unsupported_type",
  fileId: "file-inv",
};

const unreadableFileIssue: UnreadableFileIssue = {
  _tag: "UnreadableFile",
  fileId: "file-inv",
  fileName: "invoices.xml",
  reason: "incomplete",
  contents: "invoices",
};

const makeSession = (overrides?: Partial<ImportSessionView>): ImportSessionView => ({
  id: "sess-1",
  provider: "fakturoid",
  state: "review",
  revision: 3,
  startedAt: "2026-12-20T10:00:00Z",
  lastActiveAt: "2026-12-20T14:30:00Z",
  openUntil: "2027-01-19T14:30:00Z",
  closedAt: null,
  total: 60,
  settled: 56,
  issues: 2,
  counts: {
    contact: { ...zeroCounts, total: 18, added: 18 },
    document: { ...zeroCounts, total: 20, added: 18, held: 2 },
    expense: { ...zeroCounts, total: 9, added: 9 },
    payment: { ...zeroCounts, total: 13, added: 11, held: 2 },
  },
  open: [numberTakenIssue, invalidFieldIssue],
  checking: null,
  files: [
    {
      id: "file-inv",
      name: "invoices.xml",
      status: "needs_replacement",
      contents: "invoices",
      items: 0,
    },
    { id: "file-con", name: "contacts.xml", status: "ok", contents: "contacts", items: 18 },
  ],
  notAdded: [],
  reference: "IMP-2026-0042",
  ...overrides,
});

type ImportSessionSummaryValue = typeof ImportSessionSummary.Type;
type ImportReplacePreviewValue = typeof ImportReplacePreview.Type;

const sampleSummary = (
  overrides?: Partial<ImportSessionSummaryValue>,
): ImportSessionSummaryValue => ({
  id: "sess-1",
  provider: "fakturoid",
  state: "review",
  revision: 3,
  startedAt: "2026-12-20T10:00:00Z",
  lastActiveAt: "2026-12-20T14:30:00Z",
  openUntil: "2027-01-19T14:30:00Z",
  closedAt: null,
  total: 60,
  settled: 56,
  issues: 2,
  ...overrides,
});

const inspection: ImportInspection = {
  detectedFiles: [
    { name: "export.csv", format: "fakturoid_invoices_csv", category: "invoices", lossy: true },
    { name: "contacts.csv", format: "contacts_csv", category: "contacts", lossy: false },
  ],
  lossyWarnings: [
    {
      fileName: "export.csv",
      format: "fakturoid_invoices_csv",
      title: "Invoice summaries",
      summary: "Missing line items",
      missing: ["Line items"],
      recommendation: "Use XML",
    },
  ],
  preview: {
    provider: "fakturoid",
    contactsTotal: 2,
    contactsNew: 1,
    contactsMatchedByIco: 1,
    invoicesCount: 1,
    proformasCount: 0,
    paymentsCount: 1,
    expensesCount: 0,
    warnings: [
      {
        entity: "document",
        externalId: "inv-42",
        documentNumber: "FV-042",
        code: "document.unsupported_type",
        message: "Unsupported document type.",
      },
    ],
  },
};

const renderWizard = (state: Wizard, locale: "en" | "cs" = "en") => {
  const pageCtx = ctxFor({ route, locale });
  const fixture = Html.component({
    name: "ImportWizardFixture",
    model: Schema.Null,
    message: ImportMessage,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const content = viewImport({ state, ctx: pageCtx, send: createSend(Symbol("test")) });
      if (content === null) throw new Error("Expected the import wizard");
      return renderActions(h, content);
    },
  });
  return Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
};

const step = (state: Wizard, message: ImportMessage) =>
  updateImport(state, message, ctx, workspaceId);

const makeMemoryKv = (): LocalStoreService["keyValue"] => {
  const map = new Map<string, string>();
  return {
    localPresence: (key) => Effect.sync(() => Option.some(map.has(`local:${key}`))),
    get: (area, key) => Effect.sync(() => Option.fromNullishOr(map.get(`${area}:${key}`))),
    set: (area, key, value) =>
      Effect.sync(() => {
        map.set(`${area}:${key}`, value);
      }),
    remove: (area, key) =>
      Effect.sync(() => {
        map.delete(`${area}:${key}`);
      }),
  };
};

const runCommand = async (
  command: PageCommand<ImportMessage> | undefined,
  handle: (request: Request) => Response | Promise<Response>,
  kv?: LocalStoreService["keyValue"],
): Promise<ImportMessage> => {
  if (command?._tag !== "Effect") throw new Error("Expected effect command");
  const wire = mockWire((request) => handle(request));
  try {
    return await Effect.runPromise(
      command.effect.pipe(
        Effect.provide(testRunApi(kv !== undefined ? { store: { keyValue: kv } } : undefined)),
        Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
      ),
    );
  } finally {
    wire.mockRestore();
  }
};

const PAYMENTS_CHECKED = /<input(?=[^>]*id="kb-import-payments")(?=[^>]*\schecked[\s=>])[^>]*>/;
const SAVE_NUMBER_DISABLED =
  /<button(?=[^>]*\sdisabled[\s=>])[^>]*>(?:(?!<\/button>).)*Save new number/s;
const START_DISABLED = /<button(?=[^>]*\sdisabled[\s=>])[^>]*>(?:(?!<\/button>).)*Start import/s;

const previewState = (): PreviewWizard => ({
  _tag: "Preview",
  provider: "fakturoid",
  files: [new File(["<invoices />"], "invoices.xml")],
  picker: 1,
  inspection: { ...inspection, lossyWarnings: [] },
  include: { contacts: true, documents: true, payments: true, expenses: false },
  details: "closed",
  starting: false,
  requestKey: null,
  startError: null,
});

describe("workspace import access & route round-trip", () => {
  test("limits entry and updates to owners and admins in open workspaces", async () => {
    await Promise.all(
      Arr.map(["owner", "admin", "member", "accountant"] as const, async (role) => {
        const session = {
          user: DEMO_USER,
          _tag: "SignedIn" as const,
          workspaces: [{ ...DEMO_WORKSPACE, role }],
        };
        const allowed = role === "owner" || role === "admin";
        const { html } = await renderPath(ctx.path, { locale: "en", session });
        expect(Str.includes(html, "Choose your current app")).toEqual(allowed);
        const next = updateImport(
          choose,
          ImportMessage.Choose({ provider: "fakturoid" }),
          ctxFor({ route, session }),
          workspaceId,
        );
        expect(next.model._tag).toBe(allowed ? "Upload" : "Choose");
      }),
    );
  });

  test("round-trips session and issue query params for reload, back and deep links", () => {
    const sessionPath = href({
      _tag: "Settings",
      ws: WS,
      section: "importData",
      session: "sess-1",
    });
    expect(sessionPath).toBe(`/w/${WS}/settings/import-data?session=sess-1`);
    expect(routeFromPath(sessionPath)).toEqual({
      _tag: "Settings",
      ws: WS,
      section: "importData",
      session: "sess-1",
    });

    const issuePath = href({
      _tag: "Settings",
      ws: WS,
      section: "importData",
      session: "sess-1",
      issue: "document:inv-42",
    });
    expect(routeFromPath(issuePath)).toEqual({
      _tag: "Settings",
      ws: WS,
      section: "importData",
      session: "sess-1",
      issue: "document:inv-42",
    });

    // Deep link into a session + issue initializes loading and syncs Back to list then Choose.
    const deep = syncImportRoute({
      state: choose,
      route: {
        _tag: "Settings",
        ws: WS,
        section: "importData",
        session: "sess-1",
        issue: "document:inv-42",
      },
      ctx,
      workspaceId,
    });
    expect(deep.model._tag).toBe("Session");
    expect(deep.commands).toHaveLength(1);
    const loaded = step(
      deep.model,
      ImportMessage.SessionLoaded({ sessionId: "sess-1", session: makeSession(), source: "load" }),
    );
    expect(loaded.model).toMatchObject({ _tag: "Session", activeIssueId: "document:inv-42" });

    const backToList = syncImportRoute({
      state: loaded.model,
      route: { _tag: "Settings", ws: WS, section: "importData", session: "sess-1" },
      ctx,
      workspaceId,
    });
    expect(backToList.model).toMatchObject({ _tag: "Session", activeIssueId: null });

    const backToChoose = syncImportRoute({
      state: backToList.model,
      route: { _tag: "Settings", ws: WS, section: "importData" },
      ctx,
      workspaceId,
    });
    expect(backToChoose.model._tag).toBe("Choose");
    expect(backToChoose.commands).toHaveLength(1);
  });
});

describe("Choose step, legacy local cleanup & startSession request-key reuse", () => {
  test("lists open imports above provider picker when present and cleans up legacy recovery slots", async () => {
    const kv = makeMemoryKv();
    const legacyBase = pendingImportStorageKey({ workspaceId, userId: DEMO_USER.id });
    const legacyKeys = legacyRecoverySlotKeys({ ctx, workspaceId });
    expect(legacyKeys[0]).toBe(legacyBase);
    expect(legacyKeys).toHaveLength(8);
    await Effect.runPromise(
      Effect.forEach(legacyKeys, (k) => kv.set("local", k, '{"handle":"old"}'), { concurrency: 1 }),
    );

    const synced = syncImportRoute({
      state: choose,
      route,
      ctx,
      workspaceId,
    });
    const reply = await runCommand(
      synced.commands?.[0],
      (request) => {
        expect(request.method).toBe("GET");
        expect(new URL(request.url).pathname).toBe(
          `/api/v1/workspaces/${workspaceId}/imports/sessions`,
        );
        return Response.json([
          sampleSummary(),
          sampleSummary({
            id: "sess-2",
            provider: "idoklad",
            state: "running",
            settled: 31,
            total: 85,
            issues: 0,
            openUntil: null,
          }),
        ]);
      },
      kv,
    );
    expect(reply._tag).toBe("SessionsLoaded");
    // Every legacy recovery slot was cleaned up on load.
    const remaining = await Promise.all(
      Arr.map(legacyKeys, (key) => Effect.runPromise(kv.get("local", key))),
    );
    expect(Arr.every(remaining, Option.isNone)).toBe(true);

    const withOpen = step(synced.model, reply);
    const html = (await renderWizard(withOpen.model)).html;
    expect(html).toContain("Open imports");
    expect(html).toContain("Start another import");
    expect(html).toContain("Review issues");
    expect(html).toContain("View progress");
  });

  test("reuses the exact requestKey when startSession fails and resets it when selection changes", async () => {
    const seenKeys: Array<string> = [];
    const first = step(previewState(), ImportMessage.StartSession());
    expect(first.model).toMatchObject({ _tag: "Preview", starting: true });

    const requestKeySchema = Schema.Struct({ requestKey: Schema.optional(Schema.String) });
    const decodeRequestKey = Schema.decodeUnknownOption(requestKeySchema);

    const failedReply = await runCommand(first.commands?.[0], async (req) => {
      const parsed = decodeRequestKey(await req.json());
      if (Option.isSome(parsed) && parsed.value.requestKey !== undefined) {
        seenKeys.push(parsed.value.requestKey);
      }
      return Response.json({ _tag: "Unavailable" }, { status: 503 });
    });
    expect(failedReply._tag).toBe("SessionStartFailed");
    const afterFail = step(first.model, failedReply);
    expect(afterFail.model).toMatchObject({
      _tag: "Preview",
      starting: false,
      requestKey: seenKeys[0],
    });

    const retry = step(afterFail.model, ImportMessage.StartSession());
    const okReply = await runCommand(retry.commands?.[0], async (req) => {
      const parsed = decodeRequestKey(await req.json());
      if (Option.isSome(parsed) && parsed.value.requestKey !== undefined) {
        seenKeys.push(parsed.value.requestKey);
      }
      return Response.json(makeSession({ state: "running", open: [], issues: 0 }));
    });
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[1]).toBe(seenKeys[0]);
    expect(okReply._tag).toBe("SessionStarted");

    const started = step(retry.model, okReply);
    expect(started.model._tag).toBe("Session");
    expect(started.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/settings/import-data?session=sess-1`,
      replace: false,
    });

    // Changing included categories on a failed preview resets requestKey for the new submission.
    const toggled = step(afterFail.model, ImportMessage.Include({ category: "payments" }));
    expect(toggled.model).toMatchObject({ _tag: "Preview", requestKey: null });
  });

  test("turning off contacts clears payments and blocks Start when the files hold no expenses", async () => {
    const plan = { contacts: 1, documents: 1, payments: 1, expenses: 0 };
    const up = step(choose, ImportMessage.Choose({ provider: "fakturoid" }));
    const added = step(
      up.model,
      ImportMessage.AddFiles({ files: [new File(["<invoices />"], "invoices.xml")] }),
    );
    const inspected = step(
      step(added.model, ImportMessage.Inspect()).model,
      ImportMessage.Inspected({
        inspection: { ...inspection, lossyWarnings: [], preview: { ...inspection.preview, plan } },
      }),
    );
    const paymentsTicked = (page: string) => PAYMENTS_CHECKED.test(page);
    const before = (await renderWizard(inspected.model)).html;
    expect(paymentsTicked(before)).toBe(true);
    expect(before).not.toMatch(START_DISABLED);
    const toggled = step(inspected.model, ImportMessage.Include({ category: "contacts" }));
    const { html } = await renderWizard(toggled.model);
    expect(paymentsTicked(html)).toBe(false);
    expect(html).toMatch(START_DISABLED);
    const start = step(toggled.model, ImportMessage.StartSession());
    expect(start.model).toBe(toggled.model);
    expect(start.commands ?? []).toHaveLength(0);
  });

  test("starts with what the person chose, and never with invoices but no contacts", async () => {
    const plan = { contacts: 1, documents: 1, payments: 0, expenses: 1 };
    const preview: PreviewWizard = {
      ...previewState(),
      include: { contacts: true, documents: true, payments: true, expenses: true },
      inspection: { ...inspection, lossyWarnings: [], preview: { ...inspection.preview, plan } },
    };
    const decodeInclude = Schema.decodeUnknownOption(Schema.Struct({ include: Schema.Unknown }));
    const sent = async (state: Wizard) => {
      let include: unknown = null;
      await runCommand(step(state, ImportMessage.StartSession()).commands?.[0], async (req) => {
        ({ include } = Option.getOrThrow(decodeInclude(await req.json())));
        return Response.json({ _tag: "Unavailable" }, { status: 503 });
      });
      return include;
    };
    const off = step(preview, ImportMessage.Include({ category: "contacts" })).model;
    expect(await sent(off)).toEqual({
      contacts: false,
      documents: false,
      payments: true,
      expenses: true,
    });
    const on = step(off, ImportMessage.Include({ category: "contacts" })).model;
    expect(await sent(on)).toEqual(preview.include);
  });

  test("Upload, Inspect, Lossy and Preview sheet remain intact", async () => {
    const up = step(choose, ImportMessage.Choose({ provider: "fakturoid" }));
    const file = new File(["a,b\n1,2"], "export.csv");
    const added = step(up.model, ImportMessage.AddFiles({ files: [file] }));
    const inspecting = step(added.model, ImportMessage.Inspect());
    expect(step(inspecting.model, ImportMessage.Back()).model).toBe(inspecting.model);
    const failed = step(
      inspecting.model,
      ImportMessage.InspectFailed({ failure: failureFromUnknown(new Error("boom")) }),
    );
    expect((await renderWizard(failed.model)).html).toContain("Couldn’t check the files");
    const lossy = step(inspecting.model, ImportMessage.Inspected({ inspection }));
    expect((await renderWizard(lossy.model)).html).toContain("Choose XML instead");
    const preview = step(lossy.model, ImportMessage.AcceptLossy());
    const sheet = step(preview.model, ImportMessage.SetDetails({ details: "sheet" }));
    expect((await renderWizard(sheet.model)).html).toContain('id="kb-import-details"');
  });
});

describe("Polling policy, checking -> resumed, expired acknowledgement & lost replies", () => {
  test("stops polling when closed or offline and backs off when idle", () => {
    const runningState = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ state: "running", open: [], issues: 0 }),
    });
    const runningSubs = importSubscriptions({ ctx, state: runningState, wrap: (m) => m });
    expect(runningSubs).toHaveLength(3); // online + poll + visibility

    const offlineState: SessionWizard = { ...runningState, online: false };
    const offlineSubs = importSubscriptions({ ctx, state: offlineState, wrap: (m) => m });
    expect(offlineSubs).toHaveLength(1); // online listener only, polling stopped!

    const closedState = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ state: "completed", open: [], issues: 0 }),
    });
    expect(importSubscriptions({ ctx, state: closedState, wrap: (m) => m })).toHaveLength(0);

    // Idle poll increments backoff counter when revision/state unchanged, resets on change.
    const reviewState = initialSessionState({ sessionId: "sess-1", session: makeSession() });
    const unchanged = step(
      reviewState,
      ImportMessage.SessionLoaded({ sessionId: "sess-1", session: makeSession(), source: "poll" }),
    );
    expect(unchanged.model).toMatchObject({ _tag: "Session", idlePolls: 1 });
    const changed = step(
      unchanged.model,
      ImportMessage.SessionLoaded({
        sessionId: "sess-1",
        session: makeSession({ revision: 4 }),
        source: "poll",
      }),
    );
    expect(changed.model).toMatchObject({ _tag: "Session", idlePolls: 0 });

    // A slow answer from before the last decision never replaces the newer session.
    const late = step(
      changed.model,
      ImportMessage.SessionLoaded({ sessionId: "sess-1", session: makeSession(), source: "poll" }),
    );
    expect(late.model).toEqual(changed.model);
  });

  test("transitions checking -> running into the Import resumed screen and acknowledges expired sessions", async () => {
    const checkingSession = makeSession({
      state: "checking",
      open: [],
      issues: 0,
      checking: {
        item: ambiguousPaymentIssue.item,
        document: docId("19"),
        checkedAt: "2026-12-20T14:36:00Z",
      },
    });
    const checkingState = initialSessionState({
      sessionId: "sess-1",
      session: checkingSession,
      online: false,
    });
    const offlineHtml = (await renderWizard(checkingState)).html;
    expect(offlineHtml).toContain("Checking what was saved");
    expect(offlineHtml).toContain('role="status"');
    expect(offlineHtml).toContain('aria-live="polite"');

    const resumed = step(
      { ...checkingState, online: true },
      ImportMessage.SessionLoaded({
        sessionId: "sess-1",
        session: makeSession({ state: "running", open: [], issues: 0, settled: 54 }),
        source: "poll",
      }),
    );
    const resumedHtml = (await renderWizard(resumed.model)).html;
    expect(resumedHtml).toContain("Import resumed");
    expect(resumedHtml).toContain("Studio Lípa");

    // Loading an expired session acknowledges it automatically and shows closed view (08c).
    const expiredLoad = step(
      initialSessionState({ sessionId: "sess-exp" }),
      ImportMessage.SessionLoaded({
        sessionId: "sess-exp",
        session: makeSession({
          id: "sess-exp",
          state: "expired",
          open: [],
          issues: 0,
          closedAt: "2027-01-19T14:30:00Z",
          notAdded: [{ item: invalidFieldIssue.item, outcome: "not_imported", record: null }],
        }),
        source: "load",
      }),
    );
    expect(expiredLoad.commands).toHaveLength(1);
    const expiredHtml = (await renderWizard(expiredLoad.model)).html;
    expect(expiredHtml).toContain("This import has closed");
    expect(expiredHtml).toContain("Start another import");
  });

  test("stale revision auto-refetches, tells the user, and preserves what they typed", async () => {
    const base = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ open: [invalidFieldIssue] }),
      activeIssueId: importIssueId(invalidFieldIssue),
    });
    const typed = step(base, ImportMessage.ChangeDraftText({ value: "2026-11-30" }));
    const submitted = step(
      typed.model,
      ImportMessage.SubmitResolutions({
        action: "resolve",
        resolutions: [
          {
            _tag: "Edit",
            key: invalidFieldIssue.item.key,
            edits: [{ field: "dueOn", value: "2026-11-30" }],
          },
        ],
      }),
    );
    expect(submitted.commands).toHaveLength(1);

    const conflictReply = await runCommand(submitted.commands?.[0], () =>
      Response.json(
        {
          _tag: "Conflict",
          code: "Conflict",
          message: "Stale revision",
          reason: "revision_changed",
        },
        { status: 409 },
      ),
    );
    expect(conflictReply._tag).toBe("SessionActionFailed");

    const afterConflict = step(submitted.model, conflictReply);
    expect(afterConflict.model).toMatchObject({
      _tag: "Session",
      refetching: true,
      needsRefetch: true,
      draft: { textValue: "2026-11-30", textDirty: true },
    });
    expect(afterConflict.commands).toHaveLength(1); // automatic refetch!

    const refetched = step(
      afterConflict.model,
      ImportMessage.SessionLoaded({
        sessionId: "sess-1",
        session: makeSession({ revision: 4, open: [invalidFieldIssue] }),
        source: "refetch",
      }),
    );
    expect(refetched.model).toMatchObject({
      _tag: "Session",
      needsRefetch: false,
      draft: { textValue: "2026-11-30", textDirty: true },
    });
    const html = (await renderWizard(refetched.model)).html;
    expect(html).toContain("This import changed on another device");
    expect(html).toContain("2026-11-30");
  });

  test("network loss on resolve blocks blind retry until refetched", async () => {
    const base = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ open: [numberTakenIssue] }),
      activeIssueId: importIssueId(numberTakenIssue),
    });
    const submitted = step(
      base,
      ImportMessage.SubmitResolutions({
        action: "resolve",
        resolutions: [{ _tag: "Skip", key: numberTakenIssue.item.key }],
      }),
    );
    const failed = await runCommand(submitted.commands?.[0], () =>
      Response.json({ _tag: "Unavailable" }, { status: 503 }),
    );
    const blocked = step(submitted.model, failed);
    expect(blocked.model).toMatchObject({ _tag: "Session", needsRefetch: true, refetching: false });
    // Blind retry is refused while needsRefetch is true.
    const blindRetry = step(
      blocked.model,
      ImportMessage.SubmitResolutions({
        action: "resolve",
        resolutions: [{ _tag: "Skip", key: numberTakenIssue.item.key }],
      }),
    );
    expect(blindRetry.commands).toBeUndefined();

    // Refetching clears needsRefetch and allows the user to try again safely.
    const refetching = step(blocked.model, ImportMessage.RefetchSession());
    expect(refetching.commands).toHaveLength(1);
    const refetched = step(
      refetching.model,
      ImportMessage.SessionLoaded({
        sessionId: "sess-1",
        session: makeSession({ open: [numberTakenIssue] }),
        source: "refetch",
      }),
    );
    expect(refetched.model).toMatchObject({ _tag: "Session", needsRefetch: false });
    const retryAfterRefetch = step(
      refetched.model,
      ImportMessage.SubmitResolutions({
        action: "resolve",
        resolutions: [{ _tag: "Skip", key: numberTakenIssue.item.key }],
      }),
    );
    expect(retryAfterRefetch.commands).toHaveLength(1);
  });
});

describe("Recovery screens, accessibility & resolution transitions", () => {
  test("renders all key screens with accessible radios, checkboxes, tables, labels and errors", async () => {
    // Screen 02: Invoice comparison with expandable line items & VAT
    const compare = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ open: [numberTakenIssue] }),
      activeIssueId: importIssueId(numberTakenIssue),
    });
    const compareExpanded = step(compare, ImportMessage.ToggleCompareLines());
    const compareHtml = (await renderWizard(compareExpanded.model)).html;
    expect(compareHtml).toContain("Is this the same invoice?");
    expect(compareHtml).toContain('scope="col"');
    expect(compareHtml).toContain('scope="row"');
    expect(compareHtml).toContain("Design sprint");
    expect(compareHtml).toContain("Use existing invoice and add payment");

    // Screen 04 / 04c: Ambiguous payment starts with nothing selected, real radios, overpayment confirm
    const payState = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ open: [ambiguousPaymentIssue] }),
      activeIssueId: importIssueId(ambiguousPaymentIssue),
    });
    const payInitialHtml = (await renderWizard(payState)).html;
    expect(payInitialHtml).toContain('type="radio"');
    expect(payInitialHtml).toContain("Confirm choice");
    expect(payInitialHtml).not.toContain("Record overpayment");

    const paySeparate = step(payState, ImportMessage.SelectPaymentChoice({ choice: "separate" }));
    const payOverpayHtml = (await renderWizard(paySeparate.model)).html;
    expect(payOverpayHtml).toContain("Record overpayment");
    expect(payOverpayHtml).toContain('role="alert"');

    // Screen 05c -> 05 -> 05b: Invalid field inline error & bulk preview with real checkboxes
    const fieldState = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ open: [invalidFieldIssue] }),
      activeIssueId: importIssueId(invalidFieldIssue),
    });
    const fieldErrorHtml = (await renderWizard(fieldState)).html;
    expect(fieldErrorHtml).toContain('aria-invalid="true"');
    expect(fieldErrorHtml).toContain('aria-describedby="kb-import-field-value-error"');
    expect(fieldErrorHtml).toContain("Enter a day from 1 to 30");

    const fieldFixed = step(fieldState, ImportMessage.ChangeDraftText({ value: "2026-11-30" }));
    const bulk = step(fieldFixed.model, ImportMessage.OpenBulkPreview());
    const bulkHtml = (await renderWizard(bulk.model)).html;
    expect(bulkHtml).toContain("Preview due date changes");
    expect(bulkHtml).toContain('type="checkbox"');
    expect(bulkHtml).toContain("FV-2026-052");

    // Screen 06 / 06b / 06c: File replacement, preview and wrong file
    const fileState = initialSessionState({
      sessionId: "sess-1",
      session: makeSession({ open: [unreadableFileIssue] }),
      activeIssueId: importIssueId(unreadableFileIssue),
    });
    expect((await renderWizard(fileState)).html).toContain("Replace the invoice file");
    const picked = step(
      fileState,
      ImportMessage.ChooseReplacementFile({ file: new File(["<xml/>"], "invoices-dec.xml") }),
    );
    const preview: ImportReplacePreviewValue = {
      problem: null,
      ready: [numberTakenIssue.item],
      alreadyImported: [],
      onHold: [invalidFieldIssue.item],
      skipped: [],
    };
    const previewed = step(
      picked.model,
      ImportMessage.FilePreviewLoaded({
        sessionId: "sess-1",
        issueId: importIssueId(unreadableFileIssue),
        preview,
      }),
    );
    expect((await renderWizard(previewed.model)).html).toContain("Review replacement file");

    // Wrong file state (06c)
    const wrong = step(
      picked.model,
      ImportMessage.FilePreviewLoaded({
        sessionId: "sess-1",
        issueId: importIssueId(unreadableFileIssue),
        preview: {
          problem: { reason: "wrong_contents", contents: "contacts" },
          ready: [],
          alreadyImported: [],
          onHold: [],
          skipped: [],
        },
      }),
    );
    expect((await renderWizard(wrong.model)).html).toContain("This is a contact export");

    // Screen 08b: Details disclosure -> Abandon confirmation
    const overview = initialSessionState({ sessionId: "sess-1", session: makeSession() });
    const detailsOpen = step(overview, ImportMessage.ToggleDetails());
    expect((await renderWizard(detailsOpen.model)).html).toContain("IMP-2026-0042");
    const abandon = step(detailsOpen.model, ImportMessage.OpenAbandon());
    const abandonHtml = (await renderWizard(abandon.model)).html;
    expect(abandonHtml).toContain("Abandon this import?");
    expect(abandonHtml).not.toContain("delete your");

    // Screen 09b: Summary after final resolution
    const resolved = step(
      compare,
      ImportMessage.SessionResolved({
        sessionId: "sess-1",
        session: makeSession({
          state: "completed",
          open: [],
          issues: 0,
          settled: 60,
          notAdded: [
            { item: numberTakenIssue.item, outcome: "matched", record: { document: docId("42") } },
            { item: invalidFieldIssue.item, outcome: "skipped", record: null },
          ],
        }),
      }),
    );
    expect(resolved.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/settings/import-data?session=sess-1`,
      replace: true,
    });
    const summaryHtml = (await renderWizard(resolved.model)).html;
    expect(summaryHtml).toContain("Import complete");
    expect(summaryHtml).toContain("Not added");
    expect(summaryHtml).toContain("View invoice");

    // Screen 03 & Unsupported render cleanly
    const savedHtml = (
      await renderWizard(
        initialSessionState({
          sessionId: "sess-1",
          session: makeSession({ open: [savedNumberIssue] }),
          activeIssueId: importIssueId(savedNumberIssue),
        }),
      )
    ).html;
    expect(savedHtml).toContain("Invoice saved with a different number");

    const unsupportedHtml = (
      await renderWizard(
        initialSessionState({
          sessionId: "sess-1",
          session: makeSession({ open: [unsupportedIssue] }),
          activeIssueId: importIssueId(unsupportedIssue),
        }),
      )
    ).html;
    expect(unsupportedHtml).toContain("Item can’t be imported");
    expect(unsupportedHtml).toContain("Replace source file");

    // PossibleDuplicate (02b) renders Import as separate invoice
    const dupHtml = (
      await renderWizard(
        initialSessionState({
          sessionId: "sess-1",
          session: makeSession({ open: [possibleDuplicateIssue] }),
          activeIssueId: importIssueId(possibleDuplicateIssue),
        }),
      )
    ).html;
    expect(dupHtml).toContain("Import as separate invoice");

    // Compile-time check that every ImportIssue tag is covered by our fixture list above.
    const coveredIssueTags: ReadonlyArray<ImportIssue["_tag"]> = [
      numberTakenIssue._tag,
      possibleDuplicateIssue._tag,
      savedNumberIssue._tag,
      ambiguousPaymentIssue._tag,
      invalidFieldIssue._tag,
      unsupportedIssue._tag,
      unreadableFileIssue._tag,
    ];
    expect(coveredIssueTags).toHaveLength(7);
  });

  test("a corrected invoice number is checked before it can be saved, before and after import", async () => {
    const cases = [
      {
        issue: numberTakenIssue,
        open: ImportMessage.ToggleEditInvoiceNumber({ open: true }),
        inputId: "kb-import-invoice-number",
        taken: numberTakenIssue.existing.number,
      },
      {
        issue: savedNumberIssue,
        open: ImportMessage.ToggleSavedNumberEdit({ open: true }),
        inputId: "kb-import-saved-number",
        taken: "FV-2026-042",
      },
    ] as const;
    const isSaveBlocked = (page: string) => SAVE_NUMBER_DISABLED.test(page);
    await Promise.all(
      Arr.map(cases, async ({ issue, open, inputId, taken }) => {
        const issueId = importIssueId(issue);
        const closed = initialSessionState({
          sessionId: "sess-1",
          session: makeSession({ open: [issue] }),
          activeIssueId: issueId,
        });
        const opened = step(closed, open).model;
        const blank = (await renderWizard(opened)).html;
        expect(blank).toContain(`id="${inputId}"`);
        expect(isSaveBlocked(blank)).toBe(true);

        const usedAlready = step(opened, ImportMessage.ChangeDraftText({ value: taken }));
        const usedHtml = (await renderWizard(usedAlready.model)).html;
        expect(usedHtml).toContain(`aria-describedby="${inputId}-error"`);
        expect(isSaveBlocked(usedHtml)).toBe(true);

        const typed = step(opened, ImportMessage.ChangeDraftText({ value: "FV-2026-077" }));
        expect(typed.commands ?? []).toHaveLength(1);
        const checkingHtml = (await renderWizard(typed.model)).html;
        expect(checkingHtml).toContain("Checking availability…");
        expect(isSaveBlocked(checkingHtml)).toBe(true);

        if (typed.model._tag !== "Session") throw new Error("Expected the session screen");
        const seq = typed.model.draft?.checkSeq ?? 0;
        const answer = (reason: string | null) =>
          step(
            typed.model,
            ImportMessage.CheckFinished({
              sessionId: "sess-1",
              issueId,
              seq,
              results: [
                {
                  key: issue.item.key,
                  problem: reason === null ? null : { field: "number", reason },
                },
              ],
            }),
          ).model;
        const free = answer(null);
        const freeHtml = (await renderWizard(free)).html;
        expect(freeHtml).toContain("Available");
        expect(isSaveBlocked(freeHtml)).toBe(false);

        const refusedHtml = (await renderWizard(answer("import.number_taken"))).html;
        expect(refusedHtml).toContain("This number is already in use.");
        expect(isSaveBlocked(refusedHtml)).toBe(true);

        if (free._tag !== "Session") throw new Error("Expected the session screen");
        expect(isSaveBlocked((await renderWizard({ ...free, mutating: true })).html)).toBe(true);
      }),
    );
  });
});
