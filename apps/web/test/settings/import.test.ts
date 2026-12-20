import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { WorkspaceId } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { LocalCoordination, LocalMemory, type LocalStoreService } from "@kvitbit/ui-port/local";
import {
  decodePendingImport,
  encodePendingImport,
  type ImportInspection,
  type ImportStatusView,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureFromUnknown, RecoveryLocks } from "../../src/app/api";
import type { PageCommand } from "../../src/app/commands";
import { importRecoveryKey, restorePendingImportCommand } from "../../src/page/import/recovery";
import { ImportMessage, type Wizard } from "../../src/page/import/state";
import { updateImport } from "../../src/page/import/update";
import { viewImport } from "../../src/page/import/view.etsx";
import { mockWire } from "../public/wire";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, renderPath, WS } from "../support";
import { testRunApi } from "../support/local-store";

const route = { _tag: "Settings", ws: WS, section: "importData" } as const;
const ctx = ctxFor({ route, locale: "en" });
const choose = { _tag: "Choose" } as const;
const workspaceId = WorkspaceId.make(DEMO_WORKSPACE.id);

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

const warning = {
  entity: "document",
  externalId: "inv-42",
  documentNumber: "FV-042",
  code: "document.unsupported_type",
  message: "Unsupported document type.",
} as const;

const inspection: ImportInspection = {
  detectedFiles: [
    { name: "export.csv", format: "fakturoid_invoices_csv", category: "invoices", lossy: true },
    { name: "export.csv", format: "contacts_csv", category: "contacts", lossy: false },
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
    warnings: [warning],
  },
};

const step = (state: Wizard, message: ImportMessage) =>
  updateImport(state, message, ctx, workspaceId);

describe("workspace import", () => {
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

  test("gates execution behind the preview, preserves files on back, and locks while inspecting", () => {
    const upload = step(choose, ImportMessage.Choose({ provider: "other" }));
    const file = new File(["<contacts />"], "contacts.xml");
    const selected = step(upload.model, ImportMessage.AddFiles({ files: [file] }));
    expect(step(selected.model, ImportMessage.Execute()).commands).toBeUndefined();
    const inspecting = step(selected.model, ImportMessage.Inspect());
    expect(inspecting.commands).toHaveLength(1);
    expect(step(inspecting.model, ImportMessage.Back()).model).toBe(inspecting.model);
    expect(step(inspecting.model, ImportMessage.Inspect()).commands).toBeUndefined();

    const reviewed = step(
      inspecting.model,
      ImportMessage.Inspected({
        inspection: {
          detectedFiles: [],
          lossyWarnings: [],
          preview: {
            provider: "other",
            contactsTotal: 1,
            contactsNew: 0,
            contactsMatchedByIco: 1,
            invoicesCount: 1,
            proformasCount: 0,
            paymentsCount: 1,
            expensesCount: 0,
            warnings: [],
          },
        },
      }),
    );
    expect(reviewed.model).toMatchObject({
      _tag: "Preview",
      include: { contacts: true, documents: true, payments: true },
    });
    const toggled = step(reviewed.model, ImportMessage.Include({ category: "contacts" }));
    expect(toggled.model).toMatchObject({
      _tag: "Preview",
      include: { contacts: false, documents: false, payments: false },
    });
    expect(step(toggled.model, ImportMessage.Execute()).commands).toBeUndefined();
    expect(step(toggled.model, ImportMessage.Back()).model).toMatchObject({
      _tag: "Upload",
      files: [file],
    });
  });
});

const importStatus = /<p[^>]+role="status"[^>]*>Importing data…<\/p>/;
const disabledCopyButton = /<button[^>]*\sdisabled(?:="")?(?:[\s>])[^>]*>Copy reference/;

test("renders file errors, replacement guidance, preview details and completion", async () => {
  const upload = step(choose, ImportMessage.Choose({ provider: "fakturoid" }));
  const metadata = { lastModified: 1 };
  const contactFile = new File(["name,email\nAl,a@a.test"], "export.csv", metadata);
  const summary = new File(["invoice,total\n0001,100"], "export.csv", metadata);
  const files = [summary, contactFile];
  expect(summary.size).toBe(contactFile.size);
  const first = step(upload.model, ImportMessage.AddFiles({ files: [summary] }));
  const selected = step(first.model, ImportMessage.AddFiles({ files: [contactFile] }));
  if (selected.model._tag !== "Upload") throw new Error("Expected the upload step");
  expect(selected.model.files[0]).toBe(summary);
  expect(selected.model.files[1]).toBe(contactFile);
  const inspecting = step(selected.model, ImportMessage.Inspect());
  const failed = step(
    inspecting.model,
    ImportMessage.InspectFailed({
      failure: failureFromUnknown(new Error("network failure")),
    }),
  );
  expect((await renderWizard(failed.model)).html).toContain("Couldn’t check the files");
  expect((await renderWizard(inspecting.model)).html).toContain("Checking files");
  const lossy = step(inspecting.model, ImportMessage.Inspected({ inspection }));
  const lossNotice = (await renderWizard(lossy.model)).html;
  expect(lossNotice).toContain("export.csv");
  expect(lossNotice).toContain("Choose XML instead");
  const lossyOnly = step(
    inspecting.model,
    ImportMessage.Inspected({
      inspection: {
        ...inspection,
        preview: {
          ...inspection.preview,
          contactsTotal: 0,
          contactsNew: 0,
          contactsMatchedByIco: 0,
          invoicesCount: 0,
          paymentsCount: 0,
        },
      },
    }),
  );
  expect((await renderWizard(lossyOnly.model)).html).not.toContain("Continue with other files");
  expect(step(lossyOnly.model, ImportMessage.AcceptLossy()).model).toEqual(lossyOnly.model);
  const replacement = step(lossy.model, ImportMessage.ReplaceLossy());
  if (replacement.model._tag !== "Upload") throw new Error("Expected the upload step");
  expect(replacement.model.files).toHaveLength(1);
  expect(replacement.model.files[0]).toBe(contactFile);
  expect(step(lossy.model, ImportMessage.Back()).model).toMatchObject({ _tag: "Upload", files });

  const reviewed = step(lossy.model, ImportMessage.AcceptLossy());
  const details = step(reviewed.model, ImportMessage.SetDetails({ details: "inline" }));
  const detailMarkup = (await renderWizard(details.model)).html;
  expect(detailMarkup).toContain("Matched by IČO: 1");
  expect(detailMarkup).toContain("FV-042");
  expect(detailMarkup).toContain("Unsupported document type");
  const sheet = step(reviewed.model, ImportMessage.SetDetails({ details: "sheet" }));
  const sheetMarkup = (await renderWizard(sheet.model)).html;
  expect(sheetMarkup).toContain('id="kb-import-details"');
  // On small screens the sheet is full-bleed at the bottom edge, so its content pads by the insets.
  for (const token of [
    "max-sm:pr-[calc(1.25rem+var(--kb-inset-right))]",
    "max-sm:pb-[calc(1.25rem+var(--kb-inset-bottom))]",
    "max-sm:pl-[calc(1.25rem+var(--kb-inset-left))]",
    "max-sm:max-h-[min(85dvh,calc(100dvh-16px-var(--kb-inset-top)))]",
  ]) {
    expect(sheetMarkup).toContain(token);
  }

  const running = step(reviewed.model, ImportMessage.Execute());
  const progress = (await renderWizard(running.model)).html;
  expect(progress).toContain("<progress");
  expect(progress).toMatch(importStatus);
  expect(progress).toContain("Issued documents");
  expect(progress).not.toContain("Expenses");
  const done = step(
    running.model,
    ImportMessage.Executed({
      result: {
        provider: "fakturoid",
        contactsImported: 2,
        documentsImported: 1,
        paymentsImported: 1,
        expensesImported: 0,
        warnings: [warning],
      },
    }),
  );
  const completeMarkup = (await renderWizard(done.model)).html;
  expect(completeMarkup).toContain("Skipped items: 1. Add these documents manually.");
  expect(completeMarkup).toContain("Download report");
  expect(step(done.model, ImportMessage.Restart()).model).toEqual(choose);
});

const emptyCounts = {
  selected: 0,
  fulfilled: 0,
  skipped: 0,
  blocked: 0,
  stopped: 0,
  pending: 0,
  inProgress: 0,
};

const makeStatus = (overrides: Partial<ImportStatusView> = {}): ImportStatusView => ({
  selected: 2,
  fulfilled: 2,
  skipped: 0,
  blocked: 0,
  stopped: 0,
  pending: 0,
  inProgress: 0,
  state: "completed",
  reference: "req-done-1",
  attemptId: "att-done-1",
  action: "done",
  committed: 2,
  created: 2,
  skipReasons: [],
  unknown: 0,
  replayed: 0,
  matched: 0,
  byKind: {
    contact: { ...emptyCounts, selected: 1, fulfilled: 1 },
    document: { ...emptyCounts, selected: 1, fulfilled: 1 },
    expense: emptyCounts,
    payment: emptyCounts,
  },
  updatedAt: "2026-12-20T12:00:00.000Z",
  ...overrides,
});

const makeMemoryKv = () => {
  const store = new Map<string, string>();
  const keyValue: LocalStoreService["keyValue"] = {
    localPresence: (key) => Effect.sync(() => Option.some(store.has(`local:${key}`))),
    get: (area, key) => Effect.sync(() => Option.fromNullishOr(store.get(`${area}:${key}`))),
    set: (area, key, value) =>
      Effect.sync(() => {
        store.set(`${area}:${key}`, value);
      }),
    remove: (area, key) =>
      Effect.sync(() => {
        store.delete(`${area}:${key}`);
      }),
  };
  return { store, keyValue };
};

const runCmd = <M>(
  command: PageCommand<M> | undefined | null,
  keyValue: LocalStoreService["keyValue"],
): Promise<M> => {
  if (command?._tag !== "Effect") throw new Error("Expected an Effect page command");
  return Effect.runPromise(
    command.effect.pipe(
      Effect.provideService(RecoveryLocks, { withLock: (_name, work) => work }),
      Effect.provide(testRunApi({ store: { keyValue } })),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    ),
  );
};

const previewState = (
  files: ReadonlyArray<File> = [new File(["<invoices/>"], "export.xml")],
): Extract<Wizard, { _tag: "Preview" }> => ({
  _tag: "Preview",
  provider: "fakturoid",
  files,
  picker: 1,
  inspection: {
    detectedFiles: [],
    lossyWarnings: [],
    preview: {
      provider: "fakturoid",
      contactsTotal: 1,
      contactsNew: 1,
      contactsMatchedByIco: 0,
      invoicesCount: 1,
      proformasCount: 0,
      paymentsCount: 0,
      expensesCount: 0,
      warnings: [warning],
    },
  },
  include: { contacts: true, documents: true, payments: false, expenses: false },
  details: "closed",
  failure: null,
});

describe("import preparation, delivery observations, and restart recovery (R4/R6)", () => {
  test("prepares and persists handle before execute, sends handle, and clears storage on confirmed completion", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    const calls: string[] = [];
    let storedDuringExecute: string | undefined;
    let executeHandle: string | undefined;

    const wire = mockWire(async (req) => {
      const url = new URL(req.url);
      calls.push(url.pathname);
      if (Str.endsWith("/imports/prepare")(url.pathname)) {
        return Response.json({ handle: "handle-abc" });
      }
      if (Str.endsWith("/imports/execute")(url.pathname)) {
        storedDuringExecute = kv.store.get(`local:${key}`);
        const decoded = Schema.decodeUnknownOption(
          Schema.Struct({ handle: Schema.optionalKey(Schema.String) }),
        )(await req.json());
        executeHandle = Option.getOrUndefined(decoded)?.handle;
        return Response.json({
          outcome: makeStatus({ reference: "req-ok-1", attemptId: "att-ok-1" }),
          provider: "fakturoid",
          contactsImported: 1,
          documentsImported: 1,
          paymentsImported: 0,
          expensesImported: 0,
          warnings: [],
        });
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const running = step(previewState(), ImportMessage.Execute());
      const reply = await runCmd(running.commands?.[0], kv.keyValue);
      expect(calls).toEqual([
        `/api/v1/workspaces/${workspaceId}/imports/prepare`,
        `/api/v1/workspaces/${workspaceId}/imports/execute`,
      ]);
      expect(executeHandle).toBe("handle-abc");
      expect(storedDuringExecute).toBeDefined();
      const persisted = decodePendingImport(storedDuringExecute ?? "");
      expect(Option.isSome(persisted) && persisted.value.handle).toBe("handle-abc");
      expect(kv.store.has(`local:${key}`)).toBe(false);

      const done = step(running.model, reply);
      expect(done.model._tag).toBe("Done");
      const html = (await renderWizard(done.model, "en")).html;
      expect(html).toContain("req-ok-1");
      expect(html).toContain("Copy reference");
    } finally {
      wire.mockRestore();
    }
  });

  test("does not auto-retry execute on lost response, queries status once, and renders delivery observation", async () => {
    const kv = makeMemoryKv();
    let executeCount = 0;
    let statusRef: string | undefined;

    const wire = mockWire(async (req) => {
      const url = new URL(req.url);
      if (Str.endsWith("/imports/prepare")(url.pathname)) {
        return Response.json({ handle: "handle-lost" });
      }
      if (Str.endsWith("/imports/execute")(url.pathname)) {
        executeCount += 1;
        throw new TypeError("Failed to fetch");
      }
      if (Str.endsWith("/imports/status")(url.pathname)) {
        const decoded = Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(
          await req.json(),
        );
        statusRef = Option.getOrUndefined(decoded)?.reference;
        return Response.json(
          makeStatus({ state: "completed", reference: "req-recovered-1", attemptId: "att-1" }),
        );
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const running = step(previewState(), ImportMessage.Execute());
      const reply = await runCmd(running.commands?.[0], kv.keyValue);
      expect(executeCount).toBe(1);
      expect(statusRef).toBe("handle-lost");
      const outcome = step(running.model, reply);
      expect(outcome.model._tag).toBe("Outcome");
      const enHtml = (await renderWizard(outcome.model, "en")).html;
      expect(enHtml).toContain("Import complete");
      expect(enHtml).toContain("Disconnecting does not cancel work on the server");
      expect(enHtml).toContain("req-recovered-1");
      const csHtml = (await renderWizard(outcome.model, "cs")).html;
      expect(csHtml).toContain("Import dokončen");
      expect(csHtml).toContain("Odpojení nezruší práci na serveru");
    } finally {
      wire.mockRestore();
    }
  });

  test("distinguishes duplicate-number stop from database outage, preserves reference and copy feedback", async () => {
    const kv = makeMemoryKv();
    const conflictStatus = makeStatus({
      state: "stopped",
      action: "support",
      reference: "req-conflict-409",
      attemptId: "att-conflict-1",
      committed: 1,
      created: 1,
      fulfilled: 1,
      stopped: 1,
      skipped: 0,
      operation: "document.edit",
      lastConfirmed: "document.issue",
      reason: "duplicate_number",
      failureClass: "Conflict",
    });

    const wire = mockWire((req) => {
      const url = new URL(req.url);
      if (Str.endsWith("/imports/prepare")(url.pathname)) {
        return Response.json({ handle: "handle-conflict" });
      }
      if (Str.endsWith("/imports/execute")(url.pathname)) {
        return Response.json(
          { _tag: "Conflict", reason: "duplicate_number" },
          { status: 409, headers: { "x-request-id": "req-conflict-409" } },
        );
      }
      if (Str.endsWith("/imports/status")(url.pathname)) {
        return Response.json(conflictStatus);
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const running = step(previewState(), ImportMessage.Execute());
      const reply = await runCmd(running.commands?.[0], kv.keyValue);
      const stopped = step(running.model, reply);
      expect(stopped.model._tag).toBe("Outcome");
      const enHtml = (await renderWizard(stopped.model, "en")).html;
      expect(enHtml).toContain("Import stopped");
      expect(enHtml).toContain("Duplicate document number in workspace");
      expect(enHtml).toContain("Update document number");
      expect(enHtml).toContain("Issue document");
      expect(enHtml).toContain("Do not upload or email your export file");
      expect(enHtml).toContain("req-conflict-409");
      expect(enHtml).toContain("Download report");

      const csHtml = (await renderWizard(stopped.model, "cs")).html;
      expect(csHtml).toContain("Import zastaven");
      expect(csHtml).toContain("Duplicitní číslo dokladu");
      expect(csHtml).toContain("Neposílejte ani nenahrávejte svůj exportní soubor");

      const copied = step(stopped.model, ImportMessage.CopiedReference({ copied: true }));
      const copiedHtml = (await renderWizard(copied.model, "en")).html;
      expect(copiedHtml).toContain('<span role="status"');
      expect(copiedHtml).toContain("Copied");
      expect(copiedHtml).not.toMatch(disabledCopyButton);
    } finally {
      wire.mockRestore();
    }
  });

  test("recovers persisted handle after restart, supports manual status check and dismiss", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    const encoded = encodePendingImport({
      handle: "handle-restart-1",
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
      delivery: "transport_failure",
    });
    if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
    kv.store.set(`local:${key}`, encoded.value);

    let statusChecks = 0;
    const wire = mockWire((req) => {
      const url = new URL(req.url);
      if (Str.endsWith("/imports/status")(url.pathname)) {
        statusChecks += 1;
        return Response.json(
          statusChecks === 1
            ? makeStatus({
                state: "unresolved",
                action: "reconcile",
                reference: "req-unres-1",
                committed: 1,
                unknown: 1,
                fulfilled: 1,
                inProgress: 1,
                reason: "database",
              })
            : makeStatus({
                state: "completed",
                action: "done",
                reference: "req-unres-1",
                committed: 2,
                unknown: 0,
                fulfilled: 2,
              }),
        );
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const restoreCmd = restorePendingImportCommand({ ctx, workspaceId });
      const restoredMsg = await runCmd(restoreCmd, kv.keyValue);
      const recovered = step(choose, restoredMsg);
      expect(recovered.model._tag).toBe("Outcome");
      const html = (await renderWizard(recovered.model, "en")).html;
      expect(html).toContain("Recovered your previous import after restart");
      expect(html).toContain("Database temporarily unavailable");
      expect(html).toContain("1 confirmed writes so far, and 1 unconfirmed operations");
      expect(html).toContain("Check status");
      expect(kv.store.has(`local:${key}`)).toBe(true);

      const checking = step(recovered.model, ImportMessage.CheckStatus());
      const checkedMsg = await runCmd(checking.commands?.[0], kv.keyValue);
      const settled = step(checking.model, checkedMsg);
      expect(settled.model._tag).toBe("Outcome");
      expect((await renderWizard(settled.model, "en")).html).toContain("Import complete");
      expect(kv.store.has(`local:${key}`)).toBe(false);

      const dismissed = step(settled.model, ImportMessage.DismissOutcome());
      await runCmd(dismissed.commands?.[0], kv.keyValue);
      expect(dismissed.model).toEqual(choose);
    } finally {
      wire.mockRestore();
    }
  });

  test("keeps selection on pre-admission prepare failure without persisting a handle or calling execute", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    let executeCalled = false;

    const wire = mockWire((req) => {
      const url = new URL(req.url);
      if (Str.endsWith("/imports/prepare")(url.pathname)) {
        return Response.json(
          { _tag: "Forbidden", action: "document.edit" },
          { status: 403, headers: { "x-request-id": "req-pre-403" } },
        );
      }
      if (Str.endsWith("/imports/execute")(url.pathname)) {
        executeCalled = true;
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const running = step(previewState(), ImportMessage.Execute());
      const reply = await runCmd(running.commands?.[0], kv.keyValue);
      expect(executeCalled).toBe(false);
      expect(kv.store.has(`local:${key}`)).toBe(false);
      const back = step(running.model, reply);
      expect(back.model._tag).toBe("Preview");
      const html = (await renderWizard(back.model, "en")).html;
      expect(html).toContain("Import did not start");
      expect(html).toContain("No changes were saved");
      expect(html).toContain("req-pre-403");
    } finally {
      wire.mockRestore();
    }
  });

  test("scopes web recovery by user and workspace across account and workspace switches", async () => {
    const kv = makeMemoryKv();
    const userAKey = importRecoveryKey({ ctx, workspaceId });
    if (userAKey === null) throw new Error("Expected scoped recovery key");
    const encoded = encodePendingImport({
      handle: "handle-user-a",
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
    });
    if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
    kv.store.set(`local:${userAKey}`, encoded.value);

    const userBSession = {
      _tag: "SignedIn" as const,
      user: { ...DEMO_USER, id: "user-b-other" },
      workspaces: [DEMO_WORKSPACE],
    };
    const userBCtx = ctxFor({ route, locale: "en", session: userBSession });
    const otherWorkspaceId = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-999999999999");

    let statusCalls = 0;
    const wire = mockWire(() => {
      statusCalls += 1;
      return Response.json(makeStatus());
    });
    try {
      const userBReply = await runCmd(
        restorePendingImportCommand({ ctx: userBCtx, workspaceId }),
        kv.keyValue,
      );
      expect(userBReply._tag).toBe("NoPending");
      const otherWsReply = await runCmd(
        restorePendingImportCommand({ ctx, workspaceId: otherWorkspaceId }),
        kv.keyValue,
      );
      expect(otherWsReply._tag).toBe("NoPending");
      expect(statusCalls).toBe(0);
    } finally {
      wire.mockRestore();
    }
  });

  test("clears storage and suppresses cached status, references, and warnings when access is revoked", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    if (key === null) throw new Error("Expected scoped recovery key");
    const encoded = encodePendingImport({
      handle: "handle-revoked-1",
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
      reference: "req-cached-secret",
      status: makeStatus({
        state: "stopped",
        action: "support",
        reference: "req-cached-secret",
        attemptId: "att-cached-secret",
        committed: 3,
      }),
    });
    if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
    kv.store.set(`local:${key}`, encoded.value);

    let statusStep = 0;
    const wire = mockWire(() => {
      statusStep += 1;
      if (statusStep === 1) {
        return Response.json(
          { _tag: "Forbidden", action: "document.edit" },
          { status: 403, headers: { "x-request-id": "req-403-deny" } },
        );
      }
      if (statusStep === 2) {
        return Response.json(
          makeStatus({
            state: "stopped",
            action: "support",
            reference: "req-live-before-revoke",
            attemptId: "att-live-1",
            committed: 2,
            warnings: [warning],
          }),
        );
      }
      return Response.json(
        { _tag: "Unauthorized", reason: "expired" },
        { status: 401, headers: { "x-request-id": "req-401-deny" } },
      );
    });

    try {
      // Case 1: Revoked during restart recovery.
      const restored = await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue);
      const outcome = step(choose, restored);
      expect(kv.store.has(`local:${key}`)).toBe(false);
      const deniedHtml = (await renderWizard(outcome.model, "en")).html;
      expect(deniedHtml).toContain("no longer have permission");
      expect(deniedHtml).not.toContain("req-cached-secret");
      expect(deniedHtml).not.toContain("att-cached-secret");
      expect(deniedHtml).not.toContain("handle-revoked-1");
      expect(deniedHtml).not.toContain("req-403-deny");
      expect(deniedHtml).not.toContain("Check status");
      expect(deniedHtml).not.toContain("Copy reference");
      expect(deniedHtml).not.toContain("Download report");

      // Case 2: Authorized first, then revoked on manual CheckStatus.
      kv.store.set(`local:${key}`, encoded.value);
      const restoredOk = await runCmd(
        restorePendingImportCommand({ ctx, workspaceId }),
        kv.keyValue,
      );
      const active = step(choose, restoredOk);
      const activeHtml = (await renderWizard(active.model, "en")).html;
      expect(activeHtml).toContain("req-live-before-revoke");
      expect(activeHtml).toContain("Download report");

      const checking = step(active.model, ImportMessage.CheckStatus());
      const revokedCheck = await runCmd(checking.commands?.[0], kv.keyValue);
      const afterRevoke = step(checking.model, revokedCheck);
      expect(kv.store.has(`local:${key}`)).toBe(false);
      const afterHtml = (await renderWizard(afterRevoke.model, "en")).html;
      expect(afterHtml).toContain("no longer have permission");
      expect(afterHtml).not.toContain("req-live-before-revoke");
      expect(afterHtml).not.toContain("att-live-1");
      expect(afterHtml).not.toContain("handle-revoked-1");
      expect(afterHtml).not.toContain("Download report");
      expect(afterHtml).not.toContain("Check status");
    } finally {
      wire.mockRestore();
    }
  });

  test("blocks execution before admission when local recovery storage fails to persist", async () => {
    let wroteToUnreadableSlot = false;
    const failingKv: LocalStoreService["keyValue"] = {
      localPresence: () => Effect.succeedNone,
      get: () => Effect.succeedNone,
      set: () =>
        Effect.sync(() => {
          wroteToUnreadableSlot = true;
        }),
      remove: () => Effect.void,
    };
    let executeCalled = false;
    const wire = mockWire((req) => {
      const url = new URL(req.url);
      if (Str.endsWith("/imports/prepare")(url.pathname)) {
        return Response.json({ handle: "handle-unpersisted" });
      }
      if (Str.endsWith("/imports/execute")(url.pathname)) {
        executeCalled = true;
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const running = step(previewState(), ImportMessage.Execute());
      const reply = await runCmd(running.commands?.[0], failingKv);
      expect(wroteToUnreadableSlot).toBe(false);
      // A quota failure can also leave a confirmed empty slot unchanged.
      const quota = await runCmd(running.commands?.[0], {
        ...failingKv,
        localPresence: () => Effect.succeedSome(false),
        set: () => Effect.void,
      });
      expect(step(running.model, quota).model._tag).toBe("Preview");
      expect(executeCalled).toBe(false);
      const back = step(running.model, reply);
      expect(back.model._tag).toBe("Preview");
      const html = (await renderWizard(back.model, "en")).html;
      expect(html).toContain("Import did not start");
      expect(html).toContain("local storage");
      expect(html).toContain("No changes were saved");
      expect(html).not.toContain("handle-unpersisted");
      expect(html).not.toContain("Copy reference");
    } finally {
      wire.mockRestore();
    }
  });

  test("never shows or copies handle as reference when missing, while still allowing status check", async () => {
    const kv = makeMemoryKv();
    let statusCalls = 0;
    let lastStatusRef: string | undefined;

    const wire = mockWire(async (req) => {
      const url = new URL(req.url);
      if (Str.endsWith("/imports/prepare")(url.pathname)) {
        return Response.json({ handle: "private-lookup-handle-99" });
      }
      if (Str.endsWith("/imports/execute")(url.pathname)) {
        throw new TypeError("Failed to fetch");
      }
      if (Str.endsWith("/imports/status")(url.pathname)) {
        statusCalls += 1;
        const decoded = Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(
          await req.json(),
        );
        lastStatusRef = Option.getOrUndefined(decoded)?.reference;
        if (statusCalls === 1) {
          return Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 });
        }
        return Response.json(
          makeStatus({
            state: "completed",
            action: "done",
            reference: "req-confirmed-after-recheck",
            attemptId: "att-recheck-1",
          }),
        );
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const running = step(previewState(), ImportMessage.Execute());
      const reply = await runCmd(running.commands?.[0], kv.keyValue);
      const outcome = step(running.model, reply);
      const html = (await renderWizard(outcome.model, "en")).html;
      expect(html).not.toContain("private-lookup-handle-99");
      expect(html).not.toContain("Copy reference");
      expect(html).toContain("Check status");

      const checking = step(outcome.model, ImportMessage.CheckStatus());
      const rechecked = await runCmd(checking.commands?.[0], kv.keyValue);
      expect(lastStatusRef).toBe("private-lookup-handle-99");
      const settled = step(checking.model, rechecked);
      const settledHtml = (await renderWizard(settled.model, "en")).html;
      expect(settledHtml).toContain("req-confirmed-after-recheck");
      expect(settledHtml).toContain("Copy reference");
      expect(settledHtml).not.toContain("private-lookup-handle-99");
    } finally {
      wire.mockRestore();
    }
  });

  test("restores authorized warnings after restart without caching private report rows in storage", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    if (key === null) throw new Error("Expected scoped recovery key");
    const privateWarning = {
      entity: "document" as const,
      externalId: "inv-77",
      documentNumber: "FV-SECRET-077",
      contactName: "Confidential Customer s.r.o.",
      date: "2026-12-10",
      total: "12345 CZK",
      code: "document.unsupported_type",
      message: "Unsupported document type.",
    };
    const encoded = encodePendingImport({
      handle: "handle-restart-warn",
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
    });
    if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
    kv.store.set(`local:${key}`, encoded.value);

    const wire = mockWire(() =>
      Response.json(
        makeStatus({
          state: "stopped",
          action: "review",
          reference: "req-warn-1",
          attemptId: "att-warn-1",
          committed: 1,
          stopped: 1,
          fulfilled: 1,
          warnings: [privateWarning],
        }),
      ),
    );

    try {
      const restored = await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue);
      const recovered = step(choose, restored);
      const persisted = kv.store.get(`local:${key}`) ?? "";
      expect(persisted).not.toBe("");
      expect(persisted).not.toContain("warnings");
      expect(persisted).not.toContain("FV-SECRET-077");
      expect(persisted).not.toContain("Confidential Customer");

      const html = (await renderWizard(recovered.model, "en")).html;
      expect(html).toContain("Skipped items: 1");
      expect(html).toContain("Download report");
      expect(html).toContain(encodeURIComponent("FV-SECRET-077"));
    } finally {
      wire.mockRestore();
    }
  });

  test("wires explicit correction predecessor on prepare and execute after reviewing outcome without auto-retry", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    if (key === null) throw new Error("Expected scoped recovery key");
    const encoded = encodePendingImport({
      handle: "handle-prior-stopped",
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
    });
    if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
    kv.store.set(`local:${key}`, encoded.value);

    const seenPayloads: Array<{
      readonly endpoint: string;
      readonly predecessor: string | undefined;
      readonly handle: string | undefined;
    }> = [];
    const wire = mockWire(async (req) => {
      const url = new URL(req.url);
      if (Str.endsWith("/imports/status")(url.pathname)) {
        return Response.json(
          makeStatus({
            state: "stopped",
            action: "review",
            reference: "req-prior-stop",
            attemptId: "att-prior-stop-1",
            committed: 1,
            stopped: 1,
            fulfilled: 1,
            reason: "duplicate_number",
          }),
        );
      }
      if (Str.endsWith("/imports/prepare")(url.pathname)) {
        const body = Option.getOrUndefined(
          Schema.decodeUnknownOption(
            Schema.Struct({ predecessor: Schema.optionalKey(Schema.String) }),
          )(await req.json()),
        );
        seenPayloads.push({
          endpoint: "prepare",
          predecessor: body?.predecessor,
          handle: undefined,
        });
        return Response.json({ handle: "handle-correction-2" });
      }
      if (Str.endsWith("/imports/execute")(url.pathname)) {
        const body = Option.getOrUndefined(
          Schema.decodeUnknownOption(
            Schema.Struct({
              predecessor: Schema.optionalKey(Schema.String),
              handle: Schema.optionalKey(Schema.String),
            }),
          )(await req.json()),
        );
        seenPayloads.push({
          endpoint: "execute",
          predecessor: body?.predecessor,
          handle: body?.handle,
        });
        return Response.json({
          outcome: makeStatus({
            state: "completed",
            action: "done",
            reference: "req-corr-2",
            attemptId: "att-corr-2",
            predecessor: "att-prior-stop-1",
          }),
          provider: "fakturoid",
          contactsImported: 1,
          documentsImported: 1,
          paymentsImported: 0,
          expensesImported: 0,
          warnings: [],
        });
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const restored = await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue);
      const outcome = step(choose, restored);
      const outcomeHtml = (await renderWizard(outcome.model, "en")).html;
      expect(outcomeHtml).toContain("Import corrected files");

      const correcting = step(outcome.model, ImportMessage.StartCorrection());
      await runCmd(correcting.commands?.[0], kv.keyValue);
      expect(kv.store.has(`local:${key}`)).toBe(false);
      expect(correcting.model).toMatchObject({
        _tag: "Upload",
        provider: "fakturoid",
        predecessor: "att-prior-stop-1",
      });

      const added = step(
        correcting.model,
        ImportMessage.AddFiles({ files: [new File(["<fixed/>"], "fixed.xml")] }),
      );
      const inspecting = step(added.model, ImportMessage.Inspect());
      const reviewed = step(
        inspecting.model,
        ImportMessage.Inspected({
          inspection: {
            detectedFiles: [],
            lossyWarnings: [],
            preview: {
              provider: "fakturoid",
              contactsTotal: 1,
              contactsNew: 1,
              contactsMatchedByIco: 0,
              invoicesCount: 1,
              proformasCount: 0,
              paymentsCount: 0,
              expensesCount: 0,
              warnings: [],
            },
          },
        }),
      );
      expect((await renderWizard(reviewed.model, "en")).html).toContain("linked as a correction");

      // Navigating back to Choose drops the predecessor for fresh imports.
      const backUpload = step(reviewed.model, ImportMessage.Back());
      expect(backUpload.model).toMatchObject({ _tag: "Upload", predecessor: "att-prior-stop-1" });
      expect(step(backUpload.model, ImportMessage.Back()).model).toEqual(choose);

      // Executing the corrected preview sends the same predecessor on prepare and execute once.
      const running = step(reviewed.model, ImportMessage.Execute());
      const reply = await runCmd(running.commands?.[0], kv.keyValue);
      const done = step(running.model, reply);
      expect(done.model._tag).toBe("Done");
      expect(seenPayloads).toEqual([
        { endpoint: "prepare", predecessor: "att-prior-stop-1", handle: undefined },
        { endpoint: "execute", predecessor: "att-prior-stop-1", handle: "handle-correction-2" },
      ]);
    } finally {
      wire.mockRestore();
    }
  });

  test("withholds historic counts, reasons, delivery, and references on restart 503 and transport failures while preserving private handle for recheck", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    if (key === null) throw new Error("Expected scoped recovery key");
    const seeded = encodePendingImport({
      handle: "private-restart-handle-503",
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
      delivery: "transport_failure",
      reference: "previous-private-request",
      attemptId: "previous-private-attempt",
      status: makeStatus({
        state: "stopped",
        action: "support",
        reference: "previous-private-request",
        attemptId: "previous-private-attempt",
        committed: 3,
        created: 2,
        stopped: 1,
        reason: "duplicate_number",
        operation: "document.edit",
        lastConfirmed: "document.issue",
      }),
    });
    if (Option.isNone(seeded)) throw new Error("Expected encoded pending record");
    kv.store.set(`local:${key}`, seeded.value);

    let call = 0;
    let lastCheckedRef: string | undefined;
    const wire = mockWire(async (req) => {
      call += 1;
      const body = Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(await req.json()),
      );
      lastCheckedRef = body?.reference;
      if (call === 1) {
        return Response.json(
          { _tag: "Unavailable", dependency: "database" },
          { status: 503, headers: { "x-request-id": "current-503-request" } },
        );
      }
      if (call === 2) {
        throw new TypeError("Failed to fetch");
      }
      return Response.json(
        makeStatus({
          state: "completed",
          action: "done",
          reference: "fresh-authorized-request",
          attemptId: "fresh-authorized-attempt",
          committed: 2,
          created: 2,
        }),
      );
    });

    try {
      // 1. Restart encounters 503: withhold all historic details, scrub legacy cache, preserve handle.
      const restored503 = await runCmd(
        restorePendingImportCommand({ ctx, workspaceId }),
        kv.keyValue,
      );
      const outcome503 = step(choose, restored503);
      const html503 = (await renderWizard(outcome503.model, "en")).html;
      expect(html503).not.toContain("previous-private-request");
      expect(html503).not.toContain("previous-private-attempt");
      expect(html503).not.toContain("private-restart-handle-503");
      expect(html503).not.toContain("Duplicate document number");
      expect(html503).not.toContain("Update document number");
      expect(html503).not.toContain("Issue document");
      expect(html503).not.toContain("Confirmed writes");
      expect(html503).not.toContain("Disconnecting does not cancel");
      expect(html503).toContain("current-503-request");
      expect(html503).toContain("Check status");
      const scrubbed = kv.store.get(`local:${key}`) ?? "";
      expect(scrubbed).toContain("private-restart-handle-503");
      expect(scrubbed).not.toContain("previous-private-request");
      expect(scrubbed).not.toContain("previous-private-attempt");

      // 2. Restart encounters transport failure: withhold everything including Copy reference.
      kv.store.set(`local:${key}`, seeded.value);
      const restoredTransport = await runCmd(
        restorePendingImportCommand({ ctx, workspaceId }),
        kv.keyValue,
      );
      const outcomeTransport = step(choose, restoredTransport);
      const htmlTransport = (await renderWizard(outcomeTransport.model, "en")).html;
      expect(htmlTransport).not.toContain("previous-private-request");
      expect(htmlTransport).not.toContain("previous-private-attempt");
      expect(htmlTransport).not.toContain("private-restart-handle-503");
      expect(htmlTransport).not.toContain("Confirmed writes");
      expect(htmlTransport).not.toContain("Copy reference");
      expect(htmlTransport).toContain("Check status");

      // 3. Manual recheck still uses the private handle and restores authorized status.
      const checking = step(outcomeTransport.model, ImportMessage.CheckStatus());
      const rechecked = await runCmd(checking.commands?.[0], kv.keyValue);
      expect(lastCheckedRef).toBe("private-restart-handle-503");
      const settled = step(checking.model, rechecked);
      const settledHtml = (await renderWizard(settled.model, "en")).html;
      expect(settledHtml).toContain("fresh-authorized-request");
      expect(settledHtml).toContain("Import complete");
      expect(kv.store.has(`local:${key}`)).toBe(false);
    } finally {
      wire.mockRestore();
    }
  });

  test("withholds previous counts, reasons, references, and warnings in an open outcome after a failed refresh while preserving private handle", async () => {
    const kv = makeMemoryKv();
    const key = importRecoveryKey({ ctx, workspaceId });
    if (key === null) throw new Error("Expected scoped recovery key");
    const encoded = encodePendingImport({
      handle: "open-outcome-private-handle",
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
    });
    if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
    kv.store.set(`local:${key}`, encoded.value);

    let call = 0;
    let lastRef: string | undefined;
    const wire = mockWire(async (req) => {
      call += 1;
      const body = Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(await req.json()),
      );
      lastRef = body?.reference;
      if (call === 1) {
        return Response.json(
          makeStatus({
            state: "stopped",
            action: "support",
            reference: "req-open-authorized",
            attemptId: "att-open-authorized",
            committed: 2,
            created: 2,
            stopped: 1,
            reason: "duplicate_number",
            operation: "document.edit",
            lastConfirmed: "document.issue",
            warnings: [warning],
          }),
        );
      }
      if (call === 2) {
        return Response.json(
          { _tag: "Unavailable", dependency: "database" },
          { status: 503, headers: { "x-request-id": "req-refresh-503" } },
        );
      }
      return Response.json(
        makeStatus({
          state: "completed",
          action: "done",
          reference: "req-open-recovered",
          attemptId: "att-open-recovered",
          committed: 3,
          created: 3,
        }),
      );
    });

    try {
      const restored = await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue);
      const open = step(choose, restored);
      const openHtml = (await renderWizard(open.model, "en")).html;
      expect(openHtml).toContain("req-open-authorized");
      expect(openHtml).toContain("Duplicate document number");
      expect(openHtml).toContain("Download report");

      // Refresh fails with 503: previous counts, reason, references, and warnings must be withheld.
      const checking = step(open.model, ImportMessage.CheckStatus());
      const failedRefresh = await runCmd(checking.commands?.[0], kv.keyValue);
      const withheld = step(checking.model, failedRefresh);
      const withheldHtml = (await renderWizard(withheld.model, "en")).html;
      expect(withheldHtml).not.toContain("req-open-authorized");
      expect(withheldHtml).not.toContain("att-open-authorized");
      expect(withheldHtml).not.toContain("open-outcome-private-handle");
      expect(withheldHtml).not.toContain("Duplicate document number");
      expect(withheldHtml).not.toContain("Update document number");
      expect(withheldHtml).not.toContain("Issue document");
      expect(withheldHtml).not.toContain("Confirmed writes");
      expect(withheldHtml).not.toContain("Download report");
      expect(withheldHtml).not.toContain("Import corrected files");
      expect(withheldHtml).toContain("req-refresh-503");
      expect(withheldHtml).toContain("Check status");

      // Subsequent recheck still uses the preserved private handle and succeeds.
      const rechecking = step(withheld.model, ImportMessage.CheckStatus());
      const rechecked = await runCmd(rechecking.commands?.[0], kv.keyValue);
      expect(lastRef).toBe("open-outcome-private-handle");
      const settled = step(rechecking.model, rechecked);
      expect((await renderWizard(settled.model, "en")).html).toContain("req-open-recovered");
      expect(kv.store.has(`local:${key}`)).toBe(false);
    } finally {
      wire.mockRestore();
    }
  });

  test("retains live recovery slots across held execution, second submission completion, and restart discovery", async () => {
    const kv = makeMemoryKv();
    const commandA = step(previewState(), ImportMessage.Execute()).commands?.[0];
    const previewB = previewState([new File(["<other-export/>"], "another.xml")]);
    const commandB = step(previewB, ImportMessage.Execute()).commands?.[0];

    const firstInFlight = Deferred.makeUnsafe<void>();
    const firstResponse = Deferred.makeUnsafe<Response>();
    let preparations = 0;
    let executions = 0;
    const statusRefs: Array<string> = [];

    const wire = mockWire(async (request) => {
      const path = new URL(request.url).pathname;
      if (Str.endsWith("/imports/prepare")(path)) {
        preparations += 1;
        return Response.json({ handle: `verified-handle-${preparations}` });
      }
      if (Str.endsWith("/imports/execute")(path)) {
        executions += 1;
        if (executions === 1) {
          Deferred.doneUnsafe(firstInFlight, Exit.void);
          return await firstResponse.pipe(Deferred.await, Effect.runPromise);
        }
        return Response.json({
          provider: "fakturoid",
          contactsImported: 1,
          documentsImported: 1,
          expensesImported: 0,
          paymentsImported: 0,
          warnings: [],
          outcome: makeStatus({ reference: "req-b-ok", attemptId: "att-b-ok" }),
        });
      }
      if (Str.endsWith("/imports/status")(path)) {
        const body = Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(
            await request.json(),
          ),
        );
        if (body !== undefined) statusRefs.push(body.reference);
        if (statusRefs.length === 1) {
          return Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 });
        }
        return Response.json(
          makeStatus({
            state: "stopped",
            action: "review",
            reference: "req-a-recovered",
            attemptId: "att-a-recovered",
            committed: 1,
            created: 1,
            stopped: 1,
          }),
        );
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const first = runCmd(commandA, kv.keyValue);
      await firstInFlight.pipe(Deferred.await, Effect.runPromise);
      // Second submission prepares, persists to its own slot, completes, and clears only its own slot.
      await runCmd(commandB, kv.keyValue);
      const valuesWhileFirstHeld = Array.from(kv.store.values());
      expect(Arr.some(valuesWhileFirstHeld, Str.includes("verified-handle-1"))).toBe(true);
      expect(Arr.some(valuesWhileFirstHeld, Str.includes("verified-handle-2"))).toBe(false);

      // First execution fails with 503 and status check also fails: handle-1 stays recoverable.
      Deferred.doneUnsafe(
        firstResponse,
        Exit.succeed(
          Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 }),
        ),
      );
      await first;
      expect(Arr.some(Array.from(kv.store.values()), Str.includes("verified-handle-1"))).toBe(true);

      // Restart discovers handle-1 and recovers its authoritative status.
      const restored = await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue);
      const recovered = step(choose, restored);
      expect(statusRefs).toEqual(["verified-handle-1", "verified-handle-1"]);
      expect((await renderWizard(recovered.model, "en")).html).toContain("req-a-recovered");
    } finally {
      wire.mockRestore();
    }
  });

  test("serializes simultaneous preparation and completion across tabs via Web Locks and discovers secondary slots on restart and dismiss", async () => {
    const kv = makeMemoryKv();
    // Yield on every storage read/write so unsynchronized concurrent tabs would collide on slot 0.
    const asyncKv: LocalStoreService["keyValue"] = {
      localPresence: (k) => Effect.andThen(Effect.yieldNow, kv.keyValue.localPresence(k)),
      get: (area, k) => Effect.andThen(Effect.yieldNow, kv.keyValue.get(area, k)),
      set: (area, k, v) => Effect.andThen(Effect.yieldNow, kv.keyValue.set(area, k, v)),
      remove: (area, k) => Effect.andThen(Effect.yieldNow, kv.keyValue.remove(area, k)),
    };
    const origin = await Effect.runPromise(LocalMemory.makeOrigin);
    const [tabA, tabB] = await Effect.runPromise(
      Effect.all(
        [
          LocalMemory.tab(origin, { locksAvailable: true }),
          LocalMemory.tab(origin, { locksAvailable: true }),
        ],
        { concurrency: 1 },
      ),
    );
    let lockAcquisitions = 0;
    const runInTab = <M>(
      command: PageCommand<M> | undefined | null,
      tabLayer: typeof tabA,
    ): Promise<M> => {
      if (command?._tag !== "Effect") throw new Error("Expected an Effect page command");
      const withCoord = Effect.gen(function* () {
        const coordination = yield* LocalCoordination;
        return yield* Effect.provideService(command.effect, RecoveryLocks, {
          withLock: (name, effect) =>
            coordination.withLock(name, { wait: true }, effect).pipe(
              Effect.flatMap((outcome) => {
                lockAcquisitions += 1;
                return outcome._tag === "Acquired" ? Effect.succeed(outcome.value) : effect;
              }),
            ),
        });
      });
      return Effect.runPromise(
        withCoord.pipe(
          Effect.provide([
            tabLayer,
            testRunApi({ store: { keyValue: asyncKv } }),
            Layer.succeed(FetchHttpClient.Fetch, globalThis.fetch),
          ]),
        ),
      );
    };

    let prepSeq = 0;
    const wire = mockWire(async (request) => {
      const path = new URL(request.url).pathname;
      if (Str.endsWith("/imports/prepare")(path)) {
        prepSeq += 1;
        return Response.json({ handle: `race-handle-${prepSeq}` });
      }
      if (Str.endsWith("/imports/execute")(path)) {
        // Both executions lose their response simultaneously.
        throw new TypeError("Failed to fetch");
      }
      if (Str.endsWith("/imports/status")(path)) {
        const body = Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(
            await request.json(),
          ),
        );
        const ref = body?.reference ?? "";
        return Response.json(
          makeStatus({
            state: "stopped",
            action: "review",
            reference: `req-for-${ref}`,
            attemptId: `att-for-${ref}`,
            committed: 1,
            created: 1,
            stopped: 1,
          }),
        );
      }
      return new Response("unexpected", { status: 404 });
    });

    try {
      const cmdA = step(previewState(), ImportMessage.Execute()).commands?.[0];
      const cmdB = step(previewState(), ImportMessage.Execute()).commands?.[0];
      await Promise.all([runInTab(cmdA, tabA), runInTab(cmdB, tabB)]);

      const storedValues = Array.from(kv.store.values());
      expect(lockAcquisitions).toBeGreaterThanOrEqual(4);
      expect(Arr.some(storedValues, Str.includes("race-handle-1"))).toBe(true);
      expect(Arr.some(storedValues, Str.includes("race-handle-2"))).toBe(true);

      // Restart restores the first handle; dismissing it clears only its slot and surfaces the second.
      const restored1 = await runInTab(restorePendingImportCommand({ ctx, workspaceId }), tabA);
      const outcome1 = step(choose, restored1);
      expect((await renderWizard(outcome1.model, "en")).html).toContain("req-for-race-handle-1");
      const advance = step(outcome1.model, ImportMessage.NextPending());
      const other = step(advance.model, await runInTab(advance.commands?.[0], tabA));
      expect(other.model).toMatchObject({ handle: "race-handle-2" });
      expect(kv.store.size).toBe(2);

      const dismissed1 = step(outcome1.model, ImportMessage.DismissOutcome());
      const restored2 = await runInTab(dismissed1.commands?.[0], tabA);
      const outcome2 = step(dismissed1.model, restored2);
      expect((await renderWizard(outcome2.model, "en")).html).toContain("req-for-race-handle-2");

      const dismissed2 = step(outcome2.model, ImportMessage.DismissOutcome());
      const noneLeft = await runInTab(dismissed2.commands?.[0], tabA);
      expect(noneLeft._tag).toBe("NoPending");
      expect(kv.store.size).toBe(0);
    } finally {
      wire.mockRestore();
    }
  });

  test("renders canonical outcome counts, guidance, warning report, and correction action on successful execute while hiding private handle", async () => {
    const running = step(previewState(), ImportMessage.Execute());
    const done = step(
      running.model,
      ImportMessage.Executed({
        handle: "private-done-handle",
        result: {
          provider: "fakturoid",
          contactsImported: 1,
          documentsImported: 1,
          paymentsImported: 0,
          expensesImported: 0,
          warnings: [warning],
          outcome: makeStatus({
            reference: "req-replay-done-1",
            attemptId: "att-replay-done-1",
            committed: 0,
            created: 0,
            selected: 2,
            fulfilled: 2,
            matched: 1,
            replayed: 1,
            skipped: 1,
            warnings: [warning],
          }),
        },
      }),
    );
    expect(done.model._tag).toBe("Done");
    const html = (await renderWizard(done.model, "en")).html;
    expect(html).toContain("Import complete");
    expect(html).toContain("Confirmed writes");
    expect(html).toContain("New records");
    expect(html).toContain("Already imported");
    expect(html).toContain("Matched existing");
    expect(html).toContain("Recommended next step");
    expect(html).toContain("All selected items finished.");
    expect(html).toContain("req-replay-done-1");
    expect(html).toContain("att-replay-done-1");
    expect(html).not.toContain("private-done-handle");
    expect(html).toContain("Skipped items: 1. Add these documents manually.");
    expect(html).toContain("Download report");
    expect(html).toContain("Import corrected files");

    const correcting = step(done.model, ImportMessage.StartCorrection());
    expect(correcting.model).toMatchObject({
      _tag: "Upload",
      provider: "fakturoid",
      predecessor: "att-replay-done-1",
    });
  });
});

test("uncertain stop cannot submit a changed selection from back to preview", async () => {
  const preview = previewState();
  const running = step(
    {
      ...preview,
      inspection: {
        ...preview.inspection,
        preview: { ...preview.inspection.preview, expensesCount: 1 },
      },
    },
    ImportMessage.Execute(),
  );
  const outcome = step(
    running.model,
    ImportMessage.ExecuteUnconfirmed({
      handle: "opaque-handle",
      status: makeStatus({ state: "stopped", unknown: 1, action: "reconcile" }),
      requestId: null,
      delivery: "response_received",
      statusLookupError: null,
      fallbackReason: null,
    }),
  );
  const html = (await renderWizard(outcome.model)).html;
  const back = step(outcome.model, ImportMessage.ReturnToPreview());
  const changed = step(back.model, ImportMessage.Include({ category: "expenses" }));
  const command = step(changed.model, ImportMessage.Execute());
  expect({
    backButton: Str.includes("Back to preview")(html),
    submission: command.model._tag,
    commands: command.commands?.length ?? 0,
  }).toEqual({ backButton: false, submission: "Outcome", commands: 0 });
});

test("expired recovery handle does not clear unrelated live attempt on restart", async () => {
  const kv = makeMemoryKv();
  const key = importRecoveryKey({ ctx, workspaceId });
  for (const [suffix, handle] of [
    ["", "expired-handle"],
    [":slot:1", "live-handle"],
  ] as const) {
    const encoded = encodePendingImport({
      handle,
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
    });
    if (Option.isNone(encoded)) throw new Error("could not encode fixture");
    kv.store.set(`local:${key}${suffix}`, encoded.value);
  }
  const lookup: string[] = [];
  const wire = mockWire(async (req) => {
    const body = Option.getOrThrow(
      Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(await req.json()),
    );
    lookup.push(body.reference);
    if (body.reference === "expired-handle") {
      return Response.json({ _tag: "Forbidden", action: "document.edit" }, { status: 403 });
    }
    return Response.json(makeStatus({ state: "running", action: "wait" }));
  });
  try {
    await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue);
    expect({ lookup, liveHandleRetained: kv.store.has(`local:${key}:slot:1`) }).toEqual({
      lookup: ["expired-handle", "live-handle"],
      liveHandleRetained: true,
    });
  } finally {
    wire.mockRestore();
  }
});

test("simultaneous tabs without Web Locks cannot submit or overwrite a handle", async () => {
  const kv = makeMemoryKv();
  let preparations = 0;
  let executions = 0;
  const wire = mockWire((req) => {
    if (Str.endsWith("/imports/prepare")(new URL(req.url).pathname)) {
      preparations++;
      return Response.json({ handle: `prepared-${preparations}` });
    }
    executions++;
    return new Response("unexpected", { status: 500 });
  });
  const submit = () => {
    const command = step(previewState(), ImportMessage.Execute()).commands?.[0];
    if (command?._tag !== "Effect") throw new Error("Missing execution");
    return command.effect.pipe(
      Effect.provideService(RecoveryLocks, {
        withLock: (_name, _work, unavailable) => unavailable,
      }),
      Effect.provide(testRunApi({ store: { keyValue: kv.keyValue } })),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    );
  };
  try {
    await Effect.all([submit(), submit()], { concurrency: 2 }).pipe(Effect.runPromise);
    expect(preparations).toBe(2);
    expect(executions).toBe(0);
    expect(kv.store.size).toBe(0);
  } finally {
    wire.mockRestore();
  }
});

test("dismissal advances between saved outcomes with browser locks unavailable", async () => {
  const kv = makeMemoryKv();
  const key = importRecoveryKey({ ctx, workspaceId });
  for (const [suffix, handle] of [
    ["", "finished-handle"],
    [":slot:1", "live-handle"],
  ] as const) {
    const record = encodePendingImport({
      handle,
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
    });
    kv.store.set(`local:${key}${suffix}`, Option.getOrThrow(record));
  }
  const lookup: string[] = [];
  const wire = mockWire(async (req) => {
    const { reference } = Option.getOrThrow(
      Schema.decodeUnknownOption(
        Schema.Struct({
          reference: Schema.String,
        }),
      )(await req.json()),
    );
    lookup.push(reference);
    if (reference === "finished-handle") {
      return Response.json(makeStatus({ state: "completed", action: "done" }));
    }
    return Response.json(makeStatus({ state: "running", action: "wait" }));
  });
  const run = (command: PageCommand<ImportMessage> | undefined | null) => {
    if (command?._tag !== "Effect") throw new Error("Missing command");
    return command.effect.pipe(
      Effect.provideService(RecoveryLocks, {
        withLock: (_name, _work, unavailable) => unavailable,
      }),
      Effect.provide(testRunApi({ store: { keyValue: kv.keyValue } })),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
      Effect.runPromise,
    );
  };
  try {
    const restored = await run(restorePendingImportCommand({ ctx, workspaceId }));
    const first = step(choose, restored);
    expect(first.model).toMatchObject({ _tag: "Outcome", handle: "finished-handle" });
    const checking = step(first.model, ImportMessage.CheckStatus());
    const dismissed = step(checking.model, ImportMessage.DismissOutcome());
    const next = step(dismissed.model, await run(dismissed.commands?.[0]));
    const active = step(next.model, ImportMessage.CheckStatus());
    const stale = await run(checking.commands?.[0]);
    expect(step(active.model, stale).model).toEqual(active.model);
    expect(
      step(
        active.model,
        ImportMessage.StatusCheckFailed({
          reference: "finished-handle",
          error: "forbidden",
          requestId: null,
        }),
      ).model,
    ).toEqual(active.model);
    const last = step(next.model, ImportMessage.DismissOutcome());
    expect(last.model).toBe(next.model);
    expect(last.commands).toBeUndefined();
    expect({
      handle: next.model._tag === "Outcome" ? next.model.handle : null,
      lookup,
    }).toEqual({
      handle: "live-handle",
      lookup: ["finished-handle", "live-handle", "finished-handle"],
    });
  } finally {
    wire.mockRestore();
  }
});

test("a recheck retains a confirmed rejection when status recovers", async () => {
  const kv = makeMemoryKv();
  let statusChecks = 0;
  const wire = mockWire((req) => {
    const path = new URL(req.url).pathname;
    if (Str.endsWith("/prepare")(path)) return Response.json({ handle: "prepared-only" });
    if (Str.endsWith("/execute")(path)) {
      return Response.json({ _tag: "PayloadTooLarge", limitBytes: 1048576 }, { status: 413 });
    }
    if (Str.endsWith("/status")(path)) {
      statusChecks++;
      if (statusChecks === 2) {
        return Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 });
      }
      const noItems = {
        selected: 0,
        fulfilled: 0,
        skipped: 0,
        blocked: 0,
        stopped: 0,
        pending: 0,
        inProgress: 0,
      };
      return Response.json(
        makeStatus({
          state: "prepared",
          action: "wait",
          committed: 0,
          created: 0,
          selected: 0,
          fulfilled: 0,
          byKind: { contact: noItems, document: noItems, expense: noItems, payment: noItems },
        }),
      );
    }
    return new Response("unexpected", { status: 404 });
  });
  try {
    const preview = previewState();
    const running = step(preview, ImportMessage.Execute());
    const reply = await runCmd(running.commands?.[0], kv.keyValue);
    const outcome = step(running.model, reply);
    expect(outcome.model).toMatchObject({
      _tag: "Outcome",
      fallbackReason: "payload_too_large",
      delivery: "response_received",
      statusLookupError: null,
      status: { state: "prepared", committed: 0, unknown: 0 },
    });
    expect(step(outcome.model, ImportMessage.ReturnToPreview()).model._tag).toBe("Preview");
    const checking = step(outcome.model, ImportMessage.CheckStatus());
    const unavailable = step(checking.model, await runCmd(checking.commands?.[0], kv.keyValue));
    expect(unavailable.model).toMatchObject({ statusLookupError: "unavailable" });
    const recheck = step(unavailable.model, ImportMessage.CheckStatus());
    const recovered = step(recheck.model, await runCmd(recheck.commands?.[0], kv.keyValue));
    expect(recovered.model).toMatchObject({
      statusLookupError: null,
      status: { state: "prepared", committed: 0, unknown: 0 },
    });
    const html = (await renderWizard(recovered.model)).html;
    const back = step(recovered.model, ImportMessage.ReturnToPreview());
    expect({
      guidance: Str.includes("check status again or return to preview")(html),
      button: Str.includes(">Back to preview<")(html),
      page: back.model._tag,
      include: back.model._tag === "Preview" ? back.model.include : undefined,
    }).toEqual({ guidance: true, button: true, page: "Preview", include: preview.include });
    const restart = step(
      choose,
      await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue),
    );
    expect((await renderWizard(restart.model)).html).toContain("Start a new import");
    expect(step(restart.model, ImportMessage.DismissOutcome()).model._tag).toBe("Choose");
  } finally {
    wire.mockRestore();
  }
});

test.each([503, 504])("an uncertain %i response cannot reopen execution", async (code) => {
  const kv = makeMemoryKv();
  const wire = mockWire((req) => {
    const path = new URL(req.url).pathname;
    if (Str.endsWith("/prepare")(path)) return Response.json({ handle: "prepared-only" });
    if (Str.endsWith("/execute")(path)) {
      return code === 503
        ? Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 })
        : new Response("upstream timeout", { status: 504 });
    }
    if (Str.endsWith("/status")(path)) {
      const noItems = {
        selected: 0,
        fulfilled: 0,
        skipped: 0,
        blocked: 0,
        stopped: 0,
        pending: 0,
        inProgress: 0,
      };
      return Response.json(
        makeStatus({
          state: "prepared",
          action: "wait",
          committed: 0,
          created: 0,
          selected: 0,
          fulfilled: 0,
          byKind: { contact: noItems, document: noItems, expense: noItems, payment: noItems },
        }),
      );
    }
    return new Response("unexpected", { status: 404 });
  });
  try {
    const preview = previewState();
    const running = step(preview, ImportMessage.Execute());
    const reply = await runCmd(running.commands?.[0], kv.keyValue);
    const outcome = step(running.model, reply);
    expect(outcome.model).toMatchObject({
      _tag: "Outcome",

      statusLookupError: null,
      status: { state: "prepared", committed: 0, unknown: 0 },
    });
    const html = (await renderWizard(outcome.model)).html;
    expect(html).toContain("Contact support and share the reference below");
    expect(html).not.toContain("or return to preview");
    expect(html).not.toContain("Start a new import");
    const dismiss = step(outcome.model, ImportMessage.DismissOutcome());
    expect(dismiss.model).toBe(outcome.model);
    expect(dismiss.commands).toBeUndefined();
    const back = step(outcome.model, ImportMessage.ReturnToPreview());
    if (back.commands?.[0] !== undefined) await runCmd(back.commands[0], kv.keyValue);
    const onRestart = await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue);
    const restored = step(choose, onRestart);
    expect(step(restored.model, ImportMessage.DismissOutcome()).model).toBe(restored.model);
    expect((await renderWizard(restored.model)).html).not.toContain("Start a new import");
    expect((await renderWizard(restored.model)).html).toContain(
      "Contact support and share the reference below",
    );
    expect({
      recoveryAfterRestart: onRestart._tag,
      button: Str.includes(">Back to preview<")(html),
      page: back.model._tag,
    }).toEqual({ recoveryAfterRestart: "RestoredPending", button: false, page: "Outcome" });
  } finally {
    wire.mockRestore();
  }
});

test("Next saved import discards displayed details when reauthorization denies every saved candidate", async () => {
  const kv = makeMemoryKv();
  const key = importRecoveryKey({ ctx, workspaceId });
  for (const [suffix, handle] of [
    ["", "earlier-handle"],
    [":slot:1", "later-handle"],
  ] as const) {
    const record = encodePendingImport({
      handle,
      provider: "fakturoid",
      include: { contacts: true, documents: true, payments: false, expenses: false },
      phase: "submitted",
      updatedAt: "2026-12-20T12:00:00.000Z",
    });
    kv.store.set(`local:${key}${suffix}`, Option.getOrThrow(record));
  }
  let revoked = false;
  const lookedUp: string[] = [];
  const wire = mockWire(async (req) => {
    const { reference } = Option.getOrThrow(
      Schema.decodeUnknownOption(Schema.Struct({ reference: Schema.String }))(await req.json()),
    );
    lookedUp.push(reference);
    if (revoked) {
      return Response.json({ _tag: "Forbidden", action: "document.edit" }, { status: 403 });
    }
    return Response.json(
      makeStatus({
        state: "stopped",
        action: "review",
        reference: "ref-before-revocation",
        committed: 1,
      }),
    );
  });
  try {
    const first = step(
      choose,
      await runCmd(restorePendingImportCommand({ ctx, workspaceId }), kv.keyValue),
    );
    const firstHtml = (await renderWizard(first.model, "en")).html;
    expect(firstHtml).toContain("ref-before-revocation");
    expect(firstHtml).toContain("Next saved import");
    revoked = true;
    const advance = step(first.model, ImportMessage.NextPending());
    const reply = await runCmd(advance.commands?.[0], kv.keyValue);
    expect(lookedUp).toEqual(["earlier-handle", "later-handle", "earlier-handle"]);
    expect(reply).toMatchObject({ _tag: "RestoredPending", statusLookupError: "forbidden" });
    expect(kv.store.size).toBe(0);
    const shown = step(advance.model, reply);
    const shownHtml = (await renderWizard(shown.model, "en")).html;
    expect({
      priorReferenceVisible: Str.includes("ref-before-revocation")(shownHtml),
      deniedStatusVisible: Str.includes("This account cannot view the import status")(shownHtml),
    }).toEqual({ priorReferenceVisible: false, deniedStatusVisible: true });
  } finally {
    wire.mockRestore();
  }
});
