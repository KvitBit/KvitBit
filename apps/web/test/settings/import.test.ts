import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { WorkspaceId } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import type { ImportInspection } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureFromUnknown } from "../../src/app/api";
import { ImportMessage, type Wizard } from "../../src/page/import/state";
import { updateImport } from "../../src/page/import/update";
import { viewImport } from "../../src/page/import/view.etsx";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, renderPath, WS } from "../support";

const route = { _tag: "Settings", ws: WS, section: "importData" } as const;
const ctx = ctxFor({ route, locale: "en" });
const choose = { _tag: "Choose" } as const;
const workspaceId = WorkspaceId.make(DEMO_WORKSPACE.id);

const renderWizard = (state: Wizard) => {
  const fixture = Html.component({
    name: "ImportWizardFixture",
    model: Schema.Null,
    message: ImportMessage,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const content = viewImport({ state, ctx, send: createSend(Symbol("test")) });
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
