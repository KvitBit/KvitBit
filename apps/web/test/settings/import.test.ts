import { describe, expect, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { ImportMessage } from "../../src/page/import/state";
import { updateImport } from "../../src/page/import/update";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, renderPath, WS } from "../support";

const route = { _tag: "Settings", ws: WS, section: "importData" } as const;
const ctx = ctxFor({ route, locale: "en" });
const choose = { _tag: "Choose" } as const;
const workspaceId = WorkspaceId.make(DEMO_WORKSPACE.id);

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
    const step = (state: Parameters<typeof updateImport>[0], message: ImportMessage) =>
      updateImport(state, message, ctx, workspaceId);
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
