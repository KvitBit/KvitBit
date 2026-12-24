import { expect, test } from "bun:test";
import { StartedImportSessions } from "@kvitbit/core/testing";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { ISDOC_XML } from "../import-fixture";
import { as, json, makeHarness } from "./harness";

const Started = Schema.Struct({
  id: Schema.String,
  revision: Schema.Int,
  files: Schema.NonEmptyArray(Schema.Struct({ id: Schema.String })),
});
const decodeStarted = Schema.decodeUnknownPromise(Started);
const issueDate = /<IssueDate>[^<]*</;
const source = { name: "invoice.isdoc", content: ISDOC_XML };

test("the session endpoints serve the member who started the import and nobody else", async () => {
  const h = makeHarness();
  try {
    const owner = h.addUser("Olga");
    const stranger = h.addUser("Petr");
    const { workspaceId } = await h.createWorkspace(owner);
    const foreign = await h.createWorkspace(stranger, { name: "Other" });
    // The core of this harness is in memory; the session tables reference these rows in SQL.
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const user of [owner, stranger])
          yield* sql`insert into auth."user" (id,name,email) values (${user.id},${user.name},${user.email})`;
        yield* sql`insert into workspaces (id,slug,name) values
 (${workspaceId},'own','Own'),(${foreign.workspaceId},'other','Other')`;
      }),
    );
    const call = (
      method: "GET" | "POST",
      path: string,
      payload?: Schema.JsonObject,
      headers: Record<string, string> = as.mobile(owner),
      workspace: string = workspaceId,
    ) =>
      h.fetch(`/api/v1/workspaces/${workspace}/imports/sessions${path}`, {
        ...json(payload),
        method,
        headers: { ...headers, "content-type": "application/json" },
      });

    // The preview counts what a session takes, so rows it would hold are not left out.
    const undated = Str.replace(issueDate, "<IssueDate>2025-02-31<")(source.content);
    const inspected = await h.fetch(`/api/v1/workspaces/${workspaceId}/imports/inspect`, {
      ...json({ provider: "other", files: [{ ...source, content: undated }] }),
      method: "POST",
      headers: { ...as.mobile(owner), "content-type": "application/json" },
    });
    expect(undated).not.toBe(source.content);
    expect(await inspected.json()).toMatchObject({
      preview: { invoicesCount: 0, plan: { contacts: 1, documents: 1, payments: 0, expenses: 0 } },
    });

    const input = { requestKey: "import-1", provider: "other", files: [source] };
    const response = await call("POST", "", input);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      state: "running",
      total: 2,
      counts: { document: { waiting: 1 }, contact: { waiting: 1 } },
      files: [{ name: "invoice.isdoc", status: "ok", contents: "invoices", items: 2 }],
    });
    const { id, revision, files } = await decodeStarted(body);
    const wakes = await h.run(Effect.flatMap(StartedImportSessions, Ref.get));
    expect(wakes).toMatchObject([{ workspaceId, sessionId: id }]);

    const again = await call("POST", "", input);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect((await decodeStarted(await again.json())).id).toBe(id);
    const other = await call("POST", "", { ...input, provider: "idoklad" });
    expect(other.status).toBe(409);
    expect(await (await call("GET", "")).json()).toMatchObject([{ id, total: 2, settled: 0 }]);
    expect(await (await call("GET", `/${id}`)).json()).toMatchObject({ id, revision });

    const skip = { resolutions: [{ _tag: "Skip", key: "document:unknown" }] };
    expect(await (await call("POST", `/${id}/check`, skip)).json()).toEqual({
      results: [
        {
          key: "document:unknown",
          problem: { field: null, reason: "conflict.illegal_transition" },
        },
      ],
    });
    expect((await call("POST", `/${id}/resolve`, { ...skip, revision })).status).toBe(409);
    const file = `/${id}/files/${files[0].id}`;
    const contacts = { name: "contacts.csv", content: "name;email\nJones;jones@example.test" };
    const preview = await call("POST", `${file}/preview`, { revision, file: contacts });
    expect(await preview.json()).toMatchObject({ problem: { reason: "wrong_contents" } });
    const wrong = await call("POST", `${file}/replace`, { revision, file: contacts });
    expect(wrong.status).toBe(409);
    const replaced = await call("POST", `${file}/replace`, { revision, file: source });
    expect(await replaced.json()).toMatchObject({ id, revision: revision + 1, total: 2 });

    const key = as.apiKey(owner, workspaceId, ["workspace:write", "documents:write"]);
    const theirs = as.mobile(stranger);
    for (const denied of [
      await call("GET", `/${id}`, undefined, key),
      await call("POST", "", input, key),
    ]) {
      expect(denied.status).toBe(401);
      expect(await denied.json()).toMatchObject({ reason: "credential_not_allowed" });
    }
    for (const denied of [
      await call("GET", `/${id}`, undefined, theirs, foreign.workspaceId),
      await call("GET", "/01950000-0000-7000-8000-0000000000ff"),
    ]) {
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ _tag: "Forbidden", action: "import.run" });
    }
    const outside = await call("GET", `/${id}`, undefined, theirs);
    expect(outside.status).toBe(404);

    expect((await call("POST", `/${id}/acknowledge`)).status).toBe(409);
    expect((await call("POST", `/${id}/abandon`, { revision })).status).toBe(409);
    const closed = await call("POST", `/${id}/abandon`, { revision: revision + 1 });
    expect(await closed.json()).toMatchObject({ state: "abandoned", files: [], open: [] });
    expect((await call("POST", `/${id}/acknowledge`)).status).toBe(204);
    expect(await (await call("GET", "")).json()).toEqual([]);
  } finally {
    await h.dispose();
  }
}, 30_000);
