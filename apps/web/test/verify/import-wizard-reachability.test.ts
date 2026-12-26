/**
 * Exhaustive state reachability & actionability check for the durable import session wizard
 * (ADR 0019): every Wizard state, every ImportSessionState, and every ImportIssue tag is
 * reachable, renders in en and cs, and exposes at least one working transition with no dead ends.
 */
import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import {
  type ImportIssue,
  ImportSessionState,
  type ImportSessionView,
} from "@kvitbit/api-contract";
import { CurrencyCode, DocumentId, IsoDate, PaymentId, WorkspaceId } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import {
  buildAmbiguousPaymentResolution,
  buildKeepSavedNumberResolution,
  buildSkipResolution,
  buildUseExistingResolution,
  importIssueId,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  ImportMessage,
  initialChoose,
  initialSessionState,
  type Wizard,
} from "../../src/page/import/state";
import { updateImport } from "../../src/page/import/update";
import { viewImport } from "../../src/page/import/view";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";

const route = { _tag: "Settings", ws: WS, section: "importData" } as const;
const ctxEn = ctxFor({ route, locale: "en" });
const workspaceId = WorkspaceId.make(DEMO_WORKSPACE.id);

const money = (amount: string) => ({
  amount: BigDecimal.fromStringUnsafe(amount),
  currency: CurrencyCode.make("CZK"),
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

const baseDoc = {
  id: null,
  number: "FV-2026-042",
  customer: "Studio Lípa",
  issuedOn: date("2026-12-01"),
  dueOn: date("2026-12-15"),
  total: money("12400"),
  vat: money("2152.07"),
  lines: [{ description: "Work", quantity: "1", unitPrice: "10247.93", ratePercent: "21" }],
};

const ALL_ISSUES: ReadonlyArray<ImportIssue> = [
  {
    _tag: "NumberTaken",
    item: {
      key: "document:1",
      kind: "document",
      number: "FV-2026-042",
      name: "Studio Lípa",
      total: money("12400"),
      date: date("2026-12-01"),
    },
    dependents: [],
    imported: baseDoc,
    existing: { ...baseDoc, id: docId("1"), dueOn: date("2026-12-22") },
    differences: ["dueOn"],
    payments: [],
    outstandingAfter: money("0"),
    canEditNumber: true,
  },
  {
    _tag: "PossibleDuplicate",
    item: {
      key: "document:2",
      kind: "document",
      number: "FV-2026-043",
      name: "Studio Lípa",
      total: money("12400"),
      date: date("2026-12-01"),
    },
    dependents: [],
    imported: { ...baseDoc, number: "FV-2026-043" },
    existing: { ...baseDoc, id: docId("2"), number: "FV-2026-019" },
    differences: ["number"],
    payments: [],
    outstandingAfter: money("0"),
    canEditNumber: false,
  },
  {
    _tag: "SavedWithDifferentNumber",
    item: {
      key: "document:3",
      kind: "document",
      number: "FV-2026-058",
      name: "Studio Lípa",
      total: money("12400"),
      date: date("2026-12-01"),
    },
    dependents: [],
    saved: { ...baseDoc, id: docId("3"), number: "FV-2026-058" },
    holder: { ...baseDoc, id: docId("4"), number: "FV-2026-042" },
    sourceNumber: "FV-2026-042",
    possibleDuplicate: true,
    canEditNumber: true,
  },
  {
    _tag: "AmbiguousPayment",
    item: {
      key: "payment:1",
      kind: "payment",
      number: "FV-2026-019",
      name: "Studio Lípa",
      total: money("5000"),
      date: date("2026-12-04"),
    },
    dependents: [],
    document: {
      id: docId("2"),
      number: "FV-2026-019",
      customer: "Studio Lípa",
      total: money("12400"),
      outstanding: money("7400"),
    },
    imported: { id: null, amount: money("5000"), paidOn: date("2026-12-04"), note: null },
    existing: { id: payId("1"), amount: money("5000"), paidOn: date("2026-12-05"), note: null },
    outstandingIfSeparate: money("2400"),
    overpaysBy: null,
  },
  {
    _tag: "InvalidField",
    item: {
      key: "document:5",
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
    sameProblem: [],
  },
  {
    _tag: "Unsupported",
    item: {
      key: "document:6",
      kind: "document",
      number: "CN-2026-001",
      name: "Eva Malá",
      total: money("1000"),
      date: date("2026-12-01"),
    },
    dependents: [],
    reason: "document.unsupported_type",
    fileId: "file-1",
  },
  {
    _tag: "UnreadableFile",
    fileId: "file-1",
    fileName: "invoices.xml",
    reason: "incomplete",
    contents: "invoices",
  },
];

const sessionFor = (
  state: typeof ImportSessionState.Type,
  open: ReadonlyArray<ImportIssue> = [],
): ImportSessionView => ({
  id: "sess-verify",
  provider: "fakturoid",
  state,
  revision: 1,
  startedAt: "2026-12-20T10:00:00Z",
  lastActiveAt: "2026-12-20T14:30:00Z",
  openUntil:
    state === "completed" || state === "abandoned" || state === "expired"
      ? null
      : "2027-01-19T14:30:00Z",
  closedAt:
    state === "completed" || state === "abandoned" || state === "expired"
      ? "2026-12-21T10:00:00Z"
      : null,
  total: 10,
  settled: state === "completed" ? 10 : 8,
  issues: open.length,
  counts: {
    contact: { ...zeroCounts, total: 4, added: 4 },
    document: { ...zeroCounts, total: 4, added: 3, held: open.length > 0 ? 1 : 0 },
    expense: { ...zeroCounts, total: 1, added: 1 },
    payment: { ...zeroCounts, total: 1, added: 0, held: open.length > 0 ? 1 : 0 },
  },
  open,
  checking:
    state === "checking"
      ? {
          item: {
            key: "payment:1",
            kind: "payment",
            number: "FV-2026-019",
            name: "Studio Lípa",
            total: money("5000"),
            date: date("2026-12-04"),
          },
          document: docId("2"),
          checkedAt: "2026-12-20T14:36:00Z",
        }
      : null,
  files: [
    {
      id: "file-1",
      name: "invoices.xml",
      status: "needs_replacement",
      contents: "invoices",
      items: 0,
    },
  ],
  notAdded: [],
  reference: "IMP-VERIFY-1",
});

const renderState = (state: Wizard, locale: "en" | "cs") => {
  const pageCtx = ctxFor({ route, locale });
  const fixture = Html.component({
    name: "ImportReachabilityFixture",
    model: Schema.Null,
    message: ImportMessage,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const content = viewImport({ state, ctx: pageCtx, send: createSend(Symbol("reach")) });
      if (content === null) throw new Error("Expected wizard markup");
      return renderActions(h, content);
    },
  });
  return Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
};

const step = (state: Wizard, message: ImportMessage) =>
  updateImport(state, message, ctxEn, workspaceId);

const resolutionForIssue = (issue: ImportIssue) => {
  switch (issue._tag) {
    case "NumberTaken":
    case "PossibleDuplicate":
      return buildUseExistingResolution(issue);
    case "SavedWithDifferentNumber":
      return buildKeepSavedNumberResolution(issue);
    case "AmbiguousPayment":
      return buildAmbiguousPaymentResolution({ issue, choice: "same" });
    case "InvalidField":
    case "Unsupported":
      return buildSkipResolution(issue.item.key);
    case "UnreadableFile":
      return null;
  }
};

const actionCommandCount = (openedModel: Wizard, issue: ImportIssue): number => {
  if (issue._tag === "UnreadableFile") {
    const chosen = step(
      openedModel,
      ImportMessage.ChooseReplacementFile({ file: new File(["<xml/>"], "new.xml") }),
    );
    const confirmed = step(chosen.model, ImportMessage.ConfirmReplaceFile());
    return (chosen.commands?.length ?? 0) + (confirmed.commands?.length ?? 0);
  }
  const resolution = resolutionForIssue(issue);
  if (resolution === null) return 0;
  const submitted = step(
    openedModel,
    ImportMessage.SubmitResolutions({ action: "resolve", resolutions: [resolution] }),
  );
  return submitted.commands?.length ?? 0;
};

describe("import wizard reachability & actionability", () => {
  test("every ImportSessionState is reachable, renders in en/cs, and has a non-dead-end exit", async () => {
    const firstIssue = ALL_ISSUES[0];
    if (firstIssue === undefined) throw new Error("expected at least one issue fixture");
    const checks = await Promise.all(
      Arr.map(ImportSessionState.literals, async (sessionState) => {
        const open = sessionState === "review" ? [firstIssue] : [];
        const model = initialSessionState({
          sessionId: "sess-verify",
          session: sessionFor(sessionState, open),
        });
        const renders = await Promise.all(
          Arr.map(["en", "cs"] as const, (locale) => renderState(model, locale)),
        );
        const exit = step(model, ImportMessage.BackToImports());
        return { renders, exit };
      }),
    );
    for (const { renders, exit } of checks) {
      for (const { html } of renders) {
        expect(html.length).toBeGreaterThan(0);
        expect(html).toContain("<h2");
      }
      expect(exit.model._tag).toBe("Choose");
      expect(exit.outMessage?._tag).toBe("Navigate");
    }
  });

  test("every ImportIssue tag is reachable from overview, renders in en/cs, and has working actions", async () => {
    const overview = initialSessionState({
      sessionId: "sess-verify",
      session: sessionFor("review", ALL_ISSUES),
    });

    const checks = await Promise.all(
      Arr.map(ALL_ISSUES, async (issue) => {
        const id = importIssueId(issue);
        const opened = step(overview, ImportMessage.OpenIssue({ issueId: id }));
        const renders = await Promise.all(
          Arr.map(["en", "cs"] as const, (locale) => renderState(opened.model, locale)),
        );
        const closed = step(opened.model, ImportMessage.CloseIssue());
        const commandsIssued = actionCommandCount(opened.model, issue);
        return { id, opened, renders, closed, commandsIssued };
      }),
    );

    for (const { id, opened, renders, closed, commandsIssued } of checks) {
      expect(opened.model).toMatchObject({ _tag: "Session", activeIssueId: id });
      for (const { html } of renders) {
        expect(html.length).toBeGreaterThan(0);
        expect(html).toContain('tabindex="-1"');
      }
      expect(closed.model).toMatchObject({ _tag: "Session", activeIssueId: null });
      expect(commandsIssued).toBeGreaterThanOrEqual(1);
    }
  });

  test("wizard reaches every top-level Wizard tag from initialChoose", () => {
    const visited = new Set<Wizard["_tag"]>();
    const w0: Wizard = initialChoose();
    visited.add(w0._tag);
    const w1 = step(w0, ImportMessage.Choose({ provider: "fakturoid" })).model;
    visited.add(w1._tag);
    const w1b = step(w1, ImportMessage.AddFiles({ files: [new File(["x"], "a.csv")] })).model;
    const w1c = step(w1b, ImportMessage.Inspect()).model;
    const w2 = step(
      w1c,
      ImportMessage.Inspected({
        inspection: {
          detectedFiles: [
            { name: "a.csv", format: "fakturoid_invoices_csv", category: "invoices", lossy: true },
          ],
          lossyWarnings: [
            {
              fileName: "a.csv",
              format: "fakturoid_invoices_csv",
              title: "Lossy",
              summary: "Lossy",
              missing: ["Lines"],
              recommendation: "XML",
            },
          ],
          preview: {
            provider: "fakturoid",
            contactsTotal: 1,
            contactsNew: 1,
            contactsMatchedByIco: 0,
            invoicesCount: 0,
            proformasCount: 0,
            paymentsCount: 0,
            expensesCount: 0,
            warnings: [],
          },
        },
      }),
    ).model;
    visited.add(w2._tag);
    const w3 = step(w2, ImportMessage.AcceptLossy()).model;
    visited.add(w3._tag);
    const w3b = step(w3, ImportMessage.StartSession()).model;
    const w4 = step(w3b, ImportMessage.SessionStarted({ session: sessionFor("running") })).model;
    visited.add(w4._tag);
    expect(Arr.sort([...visited], Order.String)).toEqual([
      "Choose",
      "Lossy",
      "Preview",
      "Session",
      "Upload",
    ]);
  });
});
