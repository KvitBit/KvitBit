import { afterEach, describe, expect, test } from "bun:test";
import { ALL_SCOPES } from "@kvitbit/api-contract";
import { Contacts, Documents, type Scope } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { type ImportLeaseWake, ImportLeaseWakeups } from "../../src/imports/reconciliation";
import { ISDOC_XML } from "../import-fixture";
import { makeMcpHarness, type TestMcpGrant } from "./harness";

/** Contacts and an issued invoice: the import spans the contacts and documents areas. */
const mixedPayload = {
  provider: "other",
  files: [
    { name: "contacts.csv", content: "name;ico;email\nNovák s.r.o.;27082440;info@novak.cz" },
    { name: "inv.isdoc", content: ISDOC_XML },
  ],
};
const CONTACTS_ONLY: ReadonlyArray<Scope> = ["contacts:write"];

const decodePreview = Schema.decodeUnknownPromise(
  Schema.TaggedStruct("ConfirmationRequired", { confirmationToken: Schema.String }),
);
const decodeExecuted = Schema.decodeUnknownPromise(
  Schema.TaggedStruct("Confirmed", {
    result: Schema.Struct({ contactsImported: Schema.Int, documentsImported: Schema.Int }),
  }),
);
const decodeTools = Schema.decodeUnknownPromise(
  Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
);
const decodeForbidden = Schema.decodeUnknownPromise(
  Schema.Struct({ error: Schema.TaggedStruct("Forbidden", { action: Schema.String }) }),
);

describe("MCP bulk import authorizes every scope area the files touch", () => {
  const harnesses: Array<ReturnType<typeof makeMcpHarness>> = [];
  const setup = async (logger?: Layer.Layer<never>) => {
    const h = makeMcpHarness(logger === undefined ? {} : { logger });
    harnesses.push(h);
    const owner = h.addUser("Owner");
    const caller = await h.createWorkspace(owner);
    const grant = (scopes: ReadonlyArray<Scope>, token?: string): TestMcpGrant =>
      h.addGrant({
        user: owner,
        workspaceId: caller.workspaceId,
        grantId: `grant-${token ?? scopes.length}`,
        clientId: "client-import",
        clientName: "Import Agent",
        scopes,
        ...(token !== undefined && { token }),
      });
    const stored = () =>
      h.run(
        Effect.gen(function* () {
          const contacts = yield* (yield* Contacts).search(caller, { limit: 50 });
          const documents = yield* (yield* Documents).list(caller, { limit: 50 });
          return { contacts: contacts.items.length, documents: documents.items.length };
        }),
      );
    return { h, caller, grant, stored };
  };
  const execute = (h: ReturnType<typeof makeMcpHarness>, token: string, confirm?: string) =>
    h.callTool(token, "imports_execute", {
      payload: mixedPayload,
      ...(confirm !== undefined && { confirm: true, confirmationToken: confirm }),
    });

  afterEach(async () => {
    await Promise.all(Arr.map(harnesses.splice(0), (h) => h.dispose()));
  });

  test("a grant covering every area inspects and imports the mixed files", async () => {
    const wakes: Array<ImportLeaseWake> = [];
    const { h, caller, grant, stored } = await setup(
      Layer.succeed(ImportLeaseWakeups, {
        schedule: (wake) =>
          Effect.sync(() => {
            wakes.push(wake);
          }),
      }),
    );
    const full = grant(ALL_SCOPES);
    const inspected = await h.callTool(full.token, "imports_inspect", { payload: mixedPayload });
    expect(inspected.result?.isError).toBe(false);

    const preview = await decodePreview((await execute(h, full.token)).result?.structuredContent);
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
    expect(wakes).toEqual([]);
    const done = await execute(h, full.token, preview.confirmationToken);
    const { result } = await decodeExecuted(done.result?.structuredContent);
    expect(result.documentsImported).toBe(1);
    expect(await stored()).toEqual({ contacts: 2, documents: 1 });
    expect(wakes).toContainEqual(
      expect.objectContaining({ workspaceId: caller.workspaceId, attemptId: expect.any(String) }),
    );

    const replay = await execute(h, full.token, preview.confirmationToken);
    expect(replay.result?.isError).toBe(false);
    expect(await stored()).toEqual({ contacts: 2, documents: 1 });
  });

  test("a handle survives lost delivery and status rechecks the grant", async () => {
    const { h, grant, stored } = await setup();
    const full = grant(ALL_SCOPES);
    const prepared = await h.callTool(full.token, "imports_prepare", { payload: mixedPayload });
    const {
      result: { handle },
    } = await Schema.decodeUnknownPromise(
      Schema.Struct({ result: Schema.Struct({ handle: Schema.String }) }),
    )(prepared.result?.structuredContent);
    const payload = { ...mixedPayload, handle };
    const preview = await decodePreview(
      (await h.callTool(full.token, "imports_execute", { payload })).result?.structuredContent,
    );
    const status = (token: string) =>
      h.callTool(token, "imports_status", { payload: { reference: handle } });
    expect((await status(full.token)).result?.structuredContent).toMatchObject({
      result: { state: "prepared" },
    });
    await h.callTool(full.token, "imports_execute", {
      payload,
      confirm: true,
      confirmationToken: preview.confirmationToken,
    });
    expect(await stored()).toEqual({ contacts: 2, documents: 1 });
    expect((await status(full.token)).result?.structuredContent).toMatchObject({
      result: { state: "completed", created: 3 },
    });
    expect(
      (await status(h.addGrant({ ...full, scopes: CONTACTS_ONLY }).token)).result?.isError,
    ).toBe(true);
  });

  test("a grant missing one area is denied before disclosure or any write", async () => {
    const { h, grant, stored } = await setup();
    const narrow = grant(CONTACTS_ONLY);
    const listed = await decodeTools((await h.rpc(narrow.token, "tools/list")).json["result"]);
    const names = Arr.map(listed.tools, (tool) => tool.name);
    expect(names).toContain("imports_execute");

    const inspected = await h.callTool(narrow.token, "imports_inspect", { payload: mixedPayload });
    expect(inspected.result?.isError).toBe(true);
    expect((await decodeForbidden(inspected.result?.structuredContent)).error.action).toBe(
      "document.read",
    );

    const preview = await decodePreview((await execute(h, narrow.token)).result?.structuredContent);
    const denied = await execute(h, narrow.token, preview.confirmationToken);
    expect(denied.result?.isError).toBe(true);
    expect((await decodeForbidden(denied.result?.structuredContent)).error.action).toBe(
      "import.run",
    );
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
  });

  test("a grant narrowed after the preview cannot confirm the import", async () => {
    const { h, grant, stored } = await setup();
    const full = grant(ALL_SCOPES, "import-token");
    const preview = await decodePreview((await execute(h, full.token)).result?.structuredContent);
    const narrowed = h.addGrant({ ...full, scopes: CONTACTS_ONLY });
    const denied = await execute(h, narrowed.token, preview.confirmationToken);
    expect(denied.result?.isError === true || denied.error !== undefined).toBe(true);
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
  });

  test("a confirmation stays bound to its payload", async () => {
    const { h, grant, stored } = await setup();
    const full = grant(ALL_SCOPES);
    const preview = await decodePreview((await execute(h, full.token)).result?.structuredContent);
    const swapped = await h.callTool(full.token, "imports_execute", {
      payload: { ...mixedPayload, files: [mixedPayload.files[0]] },
      confirm: true,
      confirmationToken: preview.confirmationToken,
    });
    expect(swapped.result?.isError === true || swapped.error !== undefined).toBe(true);
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
  });

  test("a workspace:write-only grant lists, prepares, executes, and recovers a document-only historical import", async () => {
    const { h, grant } = await setup();
    const workspaceOnly = grant(["workspace:write"], "workspace-only");
    const listed = await decodeTools(
      (await h.rpc(workspaceOnly.token, "tools/list")).json["result"],
    );
    const names = Arr.map(listed.tools, (tool) => tool.name);
    expect(names).toContain("imports_prepare");
    expect(names).toContain("imports_status");
    expect(names).toContain("imports_execute");

    const docOnlyPayload = {
      provider: "other",
      files: [{ name: "inv.isdoc", content: ISDOC_XML }],
      include: { contacts: false, documents: true, payments: false, expenses: false },
    };
    const prepared = await h.callTool(workspaceOnly.token, "imports_prepare", {
      payload: docOnlyPayload,
    });
    expect(prepared.result?.isError).toBe(false);
    const {
      result: { handle },
    } = await Schema.decodeUnknownPromise(
      Schema.Struct({ result: Schema.Struct({ handle: Schema.String }) }),
    )(prepared.result?.structuredContent);

    const status = (token: string) =>
      h.callTool(token, "imports_status", { payload: { reference: handle } });
    expect((await status(workspaceOnly.token)).result?.structuredContent).toMatchObject({
      result: { state: "prepared" },
    });

    const payload = { ...docOnlyPayload, handle };
    const preview = await decodePreview(
      (await h.callTool(workspaceOnly.token, "imports_execute", { payload })).result
        ?.structuredContent,
    );
    const executed = await h.callTool(workspaceOnly.token, "imports_execute", {
      payload,
      confirm: true,
      confirmationToken: preview.confirmationToken,
    });
    expect(executed.result?.isError).toBe(false);
    expect((await status(workspaceOnly.token)).result?.structuredContent).toMatchObject({
      result: { state: "completed" },
    });

    const deniedStatus = await status(
      h.addGrant({ ...workspaceOnly, scopes: CONTACTS_ONLY }).token,
    );
    expect(deniedStatus.result?.isError).toBe(true);
    expect((await decodeForbidden(deniedStatus.result?.structuredContent)).error._tag).toBe(
      "Forbidden",
    );
  });
});
