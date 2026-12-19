import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { MCP_PROTOCOL_VERSION, MCP_SESSION_HEADER } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { makeMcpHarness } from "./harness";

setDefaultTimeout(20_000);

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

const MISSING_UUID = "01900000-0000-7000-8000-0000000000ff";

const decodeId = Schema.decodeUnknownPromise(Schema.Struct({ id: Schema.String }));
const decodeNotifPage = Schema.decodeUnknownPromise(
  Schema.fromJsonString(
    Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  ),
);
const decodeError = Schema.decodeUnknownPromise(
  Schema.Struct({
    code: Schema.Int,
    message: Schema.String,
    data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);

const readSseUntil = (
  response: Response,
  predicate: (text: string) => boolean,
  timeoutMs = 5_000,
): Promise<string> =>
  Effect.gen(function* () {
    const reader = response.body?.getReader();
    if (reader === undefined) return "";
    const decoder = new TextDecoder();
    let buffer = "";
    const readLoop = Effect.gen(function* () {
      while (!predicate(buffer)) {
        const next = yield* Effect.promise(() => reader.read());
        if (next.done) break;
        if (next.value !== undefined) {
          buffer += decoder.decode(next.value, { stream: true });
        }
      }
      return buffer;
    });
    return yield* readLoop.pipe(
      Effect.timeoutOrElse({
        duration: `${timeoutMs} millis`,
        orElse: () => Effect.succeed(buffer),
      }),
      Effect.ensuring(Effect.promise(() => reader.cancel())),
    );
  }).pipe(Effect.runPromise);

describe("MCP Streamable HTTP sessions, subscriptions, SSE, and notification tools (ADR-0016)", () => {
  test("hybrid stateless/stateful sessions, cross-grant 404, subscribe validation, and DELETE /mcp", async () => {
    const h = makeMcpHarness();
    cleanup = h.dispose;

    const owner = h.addUser("Sub Owner");
    const ws = await h.createWorkspace(owner);
    const rw = h.addReadWriteGrant(owner, ws.workspaceId);
    const otherGrant = h.addReadOnlyGrant(owner, ws.workspaceId);

    // 1. Stateless POST without MCP-Session-Id stays backward-compatible
    const statelessPing = await h.rpc(rw.token, "ping");
    expect(statelessPing.res.status).toBe(200);
    expect(statelessPing.json["result"]).toEqual({});

    // 2. initialize mints MCP-Session-Id bound to (grant, user, workspace)
    const init = await h.rpc(rw.token, "initialize", { protocolVersion: MCP_PROTOCOL_VERSION }, 1, {
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
    });
    expect(init.res.status).toBe(200);
    const sessionId = init.res.headers.get(MCP_SESSION_HEADER);
    expect(sessionId).toBeTruthy();
    if (sessionId === null) throw new Error("expected MCP-Session-Id");

    // 3. Using another grant's session ID -> 404 Not Found
    const crossGrant = await h.postMcp(
      otherGrant.token,
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { [MCP_SESSION_HEADER]: sessionId },
    );
    expect(crossGrant.status).toBe(404);

    // 4. resources/subscribe without MCP-Session-Id -> 400
    const noSessionSub = await h.postMcp(rw.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "resources/subscribe",
      params: { uri: "kvitbit://contacts" },
    });
    expect(noSessionSub.status).toBe(400);

    // 5. Subscribing to non-subscribable URIs -> -32602
    const guideSub = await h.rpc(rw.token, "resources/subscribe", { uri: "kvitbit://guide" }, 4, {
      [MCP_SESSION_HEADER]: sessionId,
    });
    expect((await decodeError(guideSub.json["error"])).code).toBe(-32602);

    const pdfSub = await h.rpc(
      rw.token,
      "resources/subscribe",
      { uri: `kvitbit://documents/${MISSING_UUID}/pdf` },
      5,
      { [MCP_SESSION_HEADER]: sessionId },
    );
    expect((await decodeError(pdfSub.json["error"])).code).toBe(-32602);

    // 5b. Malformed percent-encoding, fragment, trailing slash, and non-canonical host -> -32602
    for (const badUri of [
      "kvitbit://documents/%E0%A4%A",
      `kvitbit://documents/${MISSING_UUID}#frag`,
      `kvitbit://documents/${MISSING_UUID}/`,
      `kvitbit://DOCUMENTS/${MISSING_UUID}`,
    ]) {
      const badSub = await h.rpc(rw.token, "resources/subscribe", { uri: badUri }, 55, {
        [MCP_SESSION_HEADER]: sessionId,
      });
      expect(badSub.res.status).toBe(200);
      expect((await decodeError(badSub.json["error"])).code).toBe(-32602);
    }

    // 6. Subscribing to missing entity -> -32002
    const missingDocSub = await h.rpc(
      rw.token,
      "resources/subscribe",
      { uri: `kvitbit://documents/${MISSING_UUID}` },
      6,
      { [MCP_SESSION_HEADER]: sessionId },
    );
    expect((await decodeError(missingDocSub.json["error"])).code).toBe(-32002);

    // 7. Scope check on subscribe: grant without notifications:read gets -32003
    const limitedGrant = h.addGrant({
      user: owner,
      workspaceId: ws.workspaceId,
      grantId: "grant-no-notif",
      clientId: "client-no-notif",
      clientName: "Limited",
      scopes: ["contacts:read"],
    });
    const limInit = await h.rpc(limitedGrant.token, "initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
    });
    const limSession = limInit.res.headers.get(MCP_SESSION_HEADER);
    if (limSession === null) throw new Error("expected limited session");
    const forbiddenSub = await h.rpc(
      limitedGrant.token,
      "resources/subscribe",
      { uri: "kvitbit://notifications" },
      7,
      { [MCP_SESSION_HEADER]: limSession },
    );
    const forbiddenErr = await decodeError(forbiddenSub.json["error"]);
    expect(forbiddenErr.code).toBe(-32002);
    expect(forbiddenErr.data?.["error"]).toMatchObject({ _tag: "Forbidden" });

    // 8. Idempotent subscribe + unsubscribe on valid collection URI
    const sub1 = await h.rpc(rw.token, "resources/subscribe", { uri: "kvitbit://contacts" }, 8, {
      [MCP_SESSION_HEADER]: sessionId,
    });
    expect(sub1.json["result"]).toEqual({});
    const sub2 = await h.rpc(rw.token, "resources/subscribe", { uri: "kvitbit://contacts" }, 9, {
      [MCP_SESSION_HEADER]: sessionId,
    });
    expect(sub2.json["result"]).toEqual({});
    const unsub = await h.rpc(
      rw.token,
      "resources/unsubscribe",
      { uri: "kvitbit://contacts" },
      10,
      { [MCP_SESSION_HEADER]: sessionId },
    );
    expect(unsub.json["result"]).toEqual({});

    // 9. DELETE /mcp returns 204 and invalidates the session
    const del = await h.fetch("/mcp", {
      method: "DELETE",
      headers: {
        authorization: `Bearer ${rw.token}`,
        [MCP_SESSION_HEADER]: sessionId,
      },
    });
    expect(del.status).toBe(204);

    const afterDelete = await h.postMcp(
      rw.token,
      { jsonrpc: "2.0", id: 11, method: "ping" },
      { [MCP_SESSION_HEADER]: sessionId },
    );
    expect(afterDelete.status).toBe(404);
  });

  test("GET /mcp SSE delivers live resource updates and replays via Last-Event-ID", async () => {
    const h = makeMcpHarness();
    cleanup = h.dispose;

    const owner = h.addUser("SSE Owner");
    const ws = await h.createWorkspace(owner);
    const rw = h.addReadWriteGrant(owner, ws.workspaceId);

    // Initialize session (2025-11-25) and subscribe to kvitbit://contacts
    const init = await h.rpc(rw.token, "initialize", { protocolVersion: MCP_PROTOCOL_VERSION }, 1, {
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
    });
    const sessionId = init.res.headers.get(MCP_SESSION_HEADER);
    if (sessionId === null) throw new Error("expected session id");

    const sub = await h.rpc(rw.token, "resources/subscribe", { uri: "kvitbit://contacts" }, 2, {
      [MCP_SESSION_HEADER]: sessionId,
    });
    expect(sub.json["result"]).toEqual({});

    // Open GET /mcp SSE stream
    const sseRes = await h.fetch("/mcp", {
      method: "GET",
      headers: {
        authorization: `Bearer ${rw.token}`,
        accept: "text/event-stream",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        [MCP_SESSION_HEADER]: sessionId,
      },
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

    // Mutate contacts while SSE stream is open; trigger writes mcp_resource_events + pg_notify
    const readPromise = readSseUntil(sseRes, Str.includes('"uri":"kvitbit://contacts"'));
    const contactRes = await h.callTool(rw.token, "upsert_contact", {
      contact: {
        name: "Acme s.r.o.",
        roles: ["customer"],
      },
    });
    expect(contactRes.result?.isError).toBe(false);
    const { id: contactId } = await decodeId(contactRes.result?.structuredContent?.["contact"]);
    expect(contactId).toBeTruthy();

    const ssePayload = await readPromise;
    expect(ssePayload).toContain("retry: 2000");
    expect(ssePayload).toContain("notifications/resources/updated");
    expect(ssePayload).toContain('"uri":"kvitbit://contacts"');

    // Reconnect with Last-Event-ID: 0 replays the event
    const replayRes = await h.fetch("/mcp", {
      method: "GET",
      headers: {
        authorization: `Bearer ${rw.token}`,
        accept: "text/event-stream",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        [MCP_SESSION_HEADER]: sessionId,
        "last-event-id": "0",
      },
    });
    expect(replayRes.status).toBe(200);
    const replayed = await readSseUntil(replayRes, Str.includes('"uri":"kvitbit://contacts"'));
    expect(replayed).toContain('"uri":"kvitbit://contacts"');
  });

  test("notification resource and tools stay strictly scoped to the grant workspace", async () => {
    const h = makeMcpHarness();
    cleanup = h.dispose;

    const owner = h.addUser("Notif Owner");
    const wsA = await h.createWorkspace(owner, { name: "Alpha s.r.o.", taxRegime: "vat_payer" });
    const wsB = await h.createWorkspace(owner, { name: "Beta s.r.o.", taxRegime: "vat_payer" });
    const grantA = h.addReadWriteGrant(owner, wsA.workspaceId);

    const notifAId = "01900000-0000-7000-8000-0000000000a1";
    const notifBId = "01900000-0000-7000-8000-0000000000b2";
    const evAId = "01900000-0000-7000-8000-0000000000e1";
    const evBId = "01900000-0000-7000-8000-0000000000e2";

    // Seed one notification for owner in wsA and one in wsB
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO alert_events (id, workspace_id, topic, severity, params_json, dedupe_key, status)
          VALUES (${evAId}, ${wsA.workspaceId}, 'contact.created', 'info', '{"name":"A"}'::jsonb, 'k-a', 'fanned_out'),
                 (${evBId}, ${wsB.workspaceId}, 'contact.created', 'info', '{"name":"B"}'::jsonb, 'k-b', 'fanned_out')`;
        yield* sql`INSERT INTO notifications (id, workspace_id, alert_event_id, user_id, topic, severity, params_json)
          VALUES (${notifAId}, ${wsA.workspaceId}, ${evAId}, ${owner.id}, 'contact.created', 'info', '{"name":"A"}'::jsonb),
                 (${notifBId}, ${wsB.workspaceId}, ${evBId}, ${owner.id}, 'contact.created', 'info', '{"name":"B"}'::jsonb)`;
      }),
    );

    // 1. list_notifications only sees wsA
    const listed = await h.callTool(grantA.token, "list_notifications", {});
    expect(listed.result?.isError).toBe(false);
    const items = listed.result?.structuredContent?.["items"];
    expect(Arr.isArray(items) ? items : []).toHaveLength(1);

    // 2. kvitbit://notifications resource only sees wsA
    const res = await h.readResource(grantA.token, "kvitbit://notifications");
    const parsed = await decodeNotifPage(String(res.contents?.[0]?.["text"] ?? "{}"));
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.id).toBe(notifAId);

    // 3. mark_notification_read on wsB's notification fails (NotFound)
    const crossRead = await h.callTool(grantA.token, "mark_notification_read", {
      notificationId: notifBId,
    });
    expect(crossRead.result?.isError).toBe(true);

    // 4. mark_all_notifications_read only marks wsA, leaving wsB unread
    const markAll = await h.callTool(grantA.token, "mark_all_notifications_read", {});
    expect(markAll.result?.isError).toBe(false);
    expect(markAll.result?.structuredContent).toEqual({ updated: 1 });

    // Confirm wsB row is still unread
    const unreadB = await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly id: string }>`
          SELECT id::text AS id FROM notifications WHERE id = ${notifBId} AND read_at IS NULL
        `;
        return rows.length;
      }),
    );
    expect(unreadB).toBe(1);
  });

  test("MCP webhook create and rotate return one-time secret without persisting plaintext secret in request_log", async () => {
    const h = makeMcpHarness();
    cleanup = h.dispose;

    const owner = h.addUser("Hook Owner");
    const ws = await h.createWorkspace(owner);
    const grant = h.addReadWriteGrant(owner, ws.workspaceId);

    const createPayload = {
      name: "MCP Hook",
      url: "https://hooks.example.com/mcp",
      topics: ["document.paid"],
    };
    const createPreview = await h.callTool(grant.token, "workspace_webhooks_create_webhook", {
      payload: createPayload,
    });
    expect(createPreview.result?.isError).toBe(false);
    expect(createPreview.result?.structuredContent?.["_tag"]).toBe("ConfirmationRequired");
    const createToken = String(createPreview.result?.structuredContent?.["confirmationToken"]);

    const createConfirmed = await h.callTool(grant.token, "workspace_webhooks_create_webhook", {
      payload: createPayload,
      confirm: true,
      confirmationToken: createToken,
    });
    expect(createConfirmed.result?.isError).toBe(false);
    const createdBody = await Schema.decodeUnknownPromise(
      Schema.TaggedStruct("Confirmed", {
        result: Schema.Struct({
          secret: Schema.String,
          webhook: Schema.Struct({ id: Schema.String }),
        }),
      }),
    )(createConfirmed.result?.structuredContent);
    expect(createdBody.result.secret.length).toBeGreaterThanOrEqual(43);

    // Replaying the same confirmation token must not re-create or re-expose the secret
    const createReplay = await h.callTool(grant.token, "workspace_webhooks_create_webhook", {
      payload: createPayload,
      confirm: true,
      confirmationToken: createToken,
    });
    expect(createReplay.result?.isError).toBe(false);
    const replayText = await Schema.encodeUnknownPromise(Schema.fromJsonString(Schema.Unknown))(
      createReplay.result,
    );
    expect(replayText).not.toContain(createdBody.result.secret);

    // Rotate secret via MCP two-step confirmation
    const rotateParams = { webhookId: createdBody.result.webhook.id };
    const rotatePreview = await h.callTool(
      grant.token,
      "workspace_webhooks_rotate_webhook_secret",
      {
        params: rotateParams,
        payload: { gracePeriodSeconds: 3600 },
      },
    );
    expect(rotatePreview.result?.isError).toBe(false);
    const rotateToken = String(rotatePreview.result?.structuredContent?.["confirmationToken"]);

    const rotateConfirmed = await h.callTool(
      grant.token,
      "workspace_webhooks_rotate_webhook_secret",
      {
        params: rotateParams,
        payload: { gracePeriodSeconds: 3600 },
        confirm: true,
        confirmationToken: rotateToken,
      },
    );
    expect(rotateConfirmed.result?.isError).toBe(false);
    const rotatedBody = await Schema.decodeUnknownPromise(
      Schema.TaggedStruct("Confirmed", {
        result: Schema.Struct({ secret: Schema.String }),
      }),
    )(rotateConfirmed.result?.structuredContent);
    expect(rotatedBody.result.secret).not.toBe(createdBody.result.secret);

    // request_log must never contain either plaintext signing secret
    const requestLogDump = await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ readonly body: string }>`
          SELECT coalesce(result::text, '') AS body FROM request_log
        `;
        return Arr.join(
          Arr.map(rows, (r) => r.body),
          "\n",
        );
      }),
    );
    expect(requestLogDump).not.toContain(createdBody.result.secret);
    expect(requestLogDump).not.toContain(rotatedBody.result.secret);
  });
});
