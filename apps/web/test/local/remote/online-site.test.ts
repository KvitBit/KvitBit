import { describe, expect, test } from "bun:test";
import { DocumentId, ExpenseId, PaymentId, WorkspaceId } from "@kvitbit/domain/contract";
import { ifMatchHeaders, UiError } from "@kvitbit/ui-port/api";
import { KvitbitApi } from "@kvitbit/ui-port/api/transport";
import { LOCAL_POLICY, type OnlineCall, onlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

import { IfNoneMatch } from "../../../src/local/remote";
import { ShellTransportLive } from "../../../src/local/transport";
import {
  BASE,
  CONTACT,
  contactJson,
  DOC,
  documentJson,
  json,
  mockFetch,
  WS,
  withRemote,
} from "./harness";

describe("LocalRemote.online", () => {
  test("drops every store endpoint and keeps the rest", async () => {
    const remote = withRemote(() => json(200)({}));
    const online = await remote.run((r) => Effect.succeed(r.online(() => Effect.void)));
    for (const [group, endpoints] of Rec.toEntries(LOCAL_POLICY)) {
      const members = Reflect.get(online, group);
      for (const [endpoint, decision] of Rec.toEntries<string, object>(endpoints)) {
        if ("authority" in decision) continue;
        expect(Reflect.get(members, endpoint)).toBeUndefined();
        expect(endpoint in members).toBe(false);
        expect(Reflect.ownKeys(members)).not.toContain(endpoint);
      }
    }
    expect(Reflect.ownKeys(online.contacts)).toContain("archive");
    expect("archive" in online.contacts).toBe(true);
  });

  test("unknown groups and operations are absent even on a newer transport", async () => {
    const api = await Effect.runPromise(
      KvitbitApi.pipe(Effect.service, Effect.provide(ShellTransportLive)),
    );
    const newer = {
      ...api,
      other: { read: () => Effect.void },
      contacts: { ...api.contacts, newOperation: () => Effect.void },
    };
    const client = onlineClient(() => Effect.void)(newer);
    expect("other" in client).toBe(false);
    expect(Reflect.get(client.contacts, "newOperation")).toBeUndefined();
    expect(Reflect.getOwnPropertyDescriptor(client.contacts, "newOperation")).toBeUndefined();
  });
  const edit = {
    status: "issued",
    params: { workspaceId: WorkspaceId.make(WS), documentId: DocumentId.make(DOC) },
    headers: ifMatchHeaders(6),
    payload: { note: "change" },
  } as const;
  test("draft edits cannot enter the issued path even with an issued marker", async () => {
    const remote = withRemote(() => json(200)(documentJson));
    const failure = await remote.run((r) =>
      Effect.flip(r.online(() => Effect.void).documents.edit(edit)),
    );
    expect<unknown>(failure._tag).toBe("Unexpected");
    expect(Arr.map(remote.calls, (c) => c.method)).toEqual(["GET"]);
  });
  test("issued edits recheck the guard after reading and preserve If-Match", async () => {
    const issued = await Effect.runPromise(
      Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Json))(documentJson),
    );
    const response = { ...issued, status: "issued", number: "2026-001" };
    const remote = withRemote(() => json(200)(response));
    await remote.run((r) => r.online(() => Effect.void).documents.edit(edit));
    expect(Arr.map(remote.calls, (c) => c.method)).toEqual(["GET", "PATCH"]);
    expect(remote.calls[1]?.headers.get("if-match")).toBe('"6"');
    const blocked = withRemote(() => json(200)(response));
    const failure = await blocked.run((r) =>
      Effect.flip(
        r
          .online(() =>
            blocked.calls.length === 0 ? Effect.void : Effect.fail(UiError.pendingSync),
          )
          .documents.edit(edit),
      ),
    );
    expect<unknown>(failure).toEqual(UiError.pendingSync);
    expect(Arr.map(blocked.calls, (c) => c.method)).toEqual(["GET"]);
  });
  test("payment removal passes its parent expense to the guard before dispatch", async () => {
    const remote = withRemote(() => new Response(null, { status: 204 }));
    const parent = { expenseId: ExpenseId.make(DOC) };
    const seen: Array<OnlineCall> = [];
    const failure = await remote.run((r) =>
      Effect.flip(
        r
          .online((call) => {
            seen.push(call);
            return Effect.fail(UiError.pendingSync);
          })
          .payments.remove({
            parent,
            params: { workspaceId: WorkspaceId.make(WS), paymentId: PaymentId.make(DOC) },
            payload: { reason: "Duplicate" },
          }),
      ),
    );
    expect<unknown>(failure).toEqual(UiError.pendingSync);
    expect(seen).toMatchObject([{ group: "payments", endpoint: "remove", request: { parent } }]);
    expect(remote.calls).toEqual([]);
  });
  test("runs the guard with the call before the request", async () => {
    const seen: Array<OnlineCall> = [];
    const remote = withRemote(() => json(200)(contactJson));
    const request = { params: { workspaceId: WS, contactId: CONTACT } };
    await remote.run((r) => {
      const online = r.online((guarded) => Effect.sync(() => seen.push(guarded)));
      // The endpoint wants branded ids; the facade forwards whatever the page passed.
      const call: Effect.Effect<unknown> = Reflect.apply(online.contacts.archive, online.contacts, [
        request,
      ]);
      return Effect.ignore(call);
    });
    expect(seen).toEqual([{ group: "contacts", endpoint: "archive", method: "POST", request }]);
    expect(remote.calls[0]?.url.pathname).toBe(
      `/api/v1/workspaces/${WS}/contacts/${CONTACT}/archive`,
    );
  });

  test("a failing guard stops the call", async () => {
    const remote = withRemote(() => json(200)(contactJson));
    const error = await remote.run((r) => {
      const online = r.online(() => Effect.fail(UiError.pendingSync));
      return Effect.flip(online.registry.lookupCompany({ params: { ico: "27082440" } }));
    });
    expect<unknown>(error).toEqual(UiError.pendingSync);
    expect(remote.calls).toHaveLength(0);
  });

  test("reads report their GET method", async () => {
    const seen: Array<OnlineCall> = [];
    const remote = withRemote(() => json(500)({}));
    await remote.run((r) => {
      const online = r.online((guarded) => Effect.sync(() => seen.push(guarded)));
      return Effect.ignore(online.registry.lookupCompany({ params: { ico: "27082440" } }));
    });
    expect(seen[0]).toMatchObject({ group: "registry", endpoint: "lookupCompany", method: "GET" });
  });
});

describe("LocalRemote.site", () => {
  test("sends a same-origin request with headers, cookie and no redirects; any status is a response", async () => {
    const remote = withRemote(() =>
      json(404)({ message: "no" }, { "x-request-id": "req-9", etag: '"a"' }),
    );
    const response = await remote.run((r) =>
      r.site({
        method: "GET",
        path: "/api/auth/get-session",
        headers: { "if-none-match": '"z"', "x-altcha": "proof" },
      }),
    );
    expect(response.status).toBe(404);
    expect(response.headers).toMatchObject({ "x-request-id": "req-9", etag: '"a"' });
    expect(new TextDecoder().decode(response.body)).toBe('{"message":"no"}');
    const [call] = remote.calls;
    expect(call?.url.href).toBe(`${BASE}/api/auth/get-session`);
    expect(call?.headers.get("if-none-match")).toBe('"z"');
    expect(call?.headers.get("x-altcha")).toBe("proof");
    expect(call?.init?.credentials).toBe("include");
    expect(call?.init?.redirect).toBe("error");
  });

  test("a JSON body is sent as JSON", async () => {
    const remote = withRemote(() => json(200)({}));
    await remote.run((r) =>
      r.site({ method: "POST", path: "/api/feedback", body: { _tag: "Json", value: { a: 1 } } }),
    );
    expect(remote.calls[0]?.method).toBe("POST");
    expect(remote.calls[0]?.headers.get("content-type")).toContain("application/json");
    expect(remote.calls[0]?.body).toBe('{"a":1}');
  });

  test("a multipart body carries its fields and files", async () => {
    const remote = withRemote(() => json(200)({}));
    await remote.run((r) =>
      r.site({
        method: "PUT",
        path: "/uploads",
        body: {
          _tag: "Multipart",
          parts: [
            { name: "kind", value: "logo" },
            {
              name: "file",
              bytes: new TextEncoder().encode("PNGDATA"),
              fileName: "logo.png",
              contentType: "image/png",
            },
          ],
        },
      }),
    );
    const body = remote.calls[0]?.body ?? "";
    expect(body).toContain('name="kind"');
    expect(body).toContain("logo");
    expect(body).toContain('filename="logo.png"');
    expect(body).toContain("PNGDATA");
  });

  test("contract writes are refused before sending; GET downloads pass", async () => {
    const remote = withRemote(() => json(200)({}));
    const refused = await remote.run((r) =>
      Effect.forEach(
        ["/api/v1", "/api/v1/me", "/api/v1?x=1"] as const,
        (path) => Effect.flip(r.site({ method: "POST", path })),
        { concurrency: 1 },
      ),
    );
    expect(Arr.map(refused, (error) => error._tag)).toEqual([
      "Unexpected",
      "Unexpected",
      "Unexpected",
    ]);
    await remote.run((r) => r.site({ method: "POST", path: "/api/v10-manifest" }));
    await remote.run((r) =>
      r.site({ method: "GET", path: "/api/v1/workspaces/w/exports/e1/file" }),
    );
    expect(Arr.map(remote.calls, (call) => call.url.pathname)).toEqual([
      "/api/v10-manifest",
      "/api/v1/workspaces/w/exports/e1/file",
    ]);
  });

  test("site refuses store reads, unknown files and encoded aliases before dispatch", async () => {
    const remote = withRemote(() => json(200)({}));
    for (const path of [
      "/api/v1/workspaces/w/contacts",
      "/api/v1/x/file",
      "/api/%76%31/me",
      "/api/v1/workspaces/w/documents/a%2Fb/pdf",
    ] as const) {
      await remote.run((r) => Effect.flip(r.site({ method: "GET", path })));
    }
    expect(remote.calls).toHaveLength(0);
  });
  test("paths that leave the origin or hide a contract write are refused", async () => {
    const remote = withRemote(() => json(200)({}));
    const refused = await remote.run((r) =>
      Effect.forEach(
        [
          { method: "GET", path: "//evil.example/x" },
          { method: "POST", path: "//evil.example/api/auth/sign-in" },
          { method: "POST", path: "/./api/v1/contacts" },
          { method: "POST", path: "/x/../api/v1/a" },
          { method: "DELETE", path: "/api/%76%31/me" },
          { method: "POST", path: "/api/v1%2Fme" },
          { method: "POST", path: "/API/v1/contacts" },
          { method: "POST", path: "/api//v1/contacts" },
          { method: "POST", path: "/api/v1;x=1" },
          { method: "PUT", path: "/x/..%2fapi/v1/me" },
        ] as const,
        (request) => Effect.flip(r.site(request)),
        { concurrency: 1 },
      ),
    );
    expect(Arr.map(refused, (error) => error._tag)).toEqual(Arr.replicate("Unexpected", 10));
    expect(remote.calls).toHaveLength(0);
  });

  test("a request with no response fails as a UiError", async () => {
    const remote = withRemote(() => Promise.reject(new TypeError("redirect not allowed")));
    const error = await remote.run((r) => Effect.flip(r.site({ method: "GET", path: "/x" })));
    expect(error._tag).toBe("Offline");
  });
});

describe("ShellTransportLive", () => {
  test("sends the session cookie, the page language and the list If-None-Match", async () => {
    const mock = mockFetch(() => new Response(null, { status: 304 }));
    const remote = await Effect.runPromise(
      Effect.gen(function* () {
        const api = yield* KvitbitApi;
        return yield* Effect.flip(
          api.documents.list({
            params: { workspaceId: WorkspaceId.make(WS) },
            headers: {},
            query: {},
          }),
        );
      }).pipe(
        Effect.provideService(IfNoneMatch, '"t-1"'),
        Effect.provide(ShellTransportLive),
        Effect.provideService(FetchHttpClient.Fetch, mock.fetch),
      ),
    );
    expect(remote._tag).toBe("NotModified");
    const [call] = mock.calls;
    expect(call?.url.origin).toBe("http://localhost");
    expect(call?.init?.credentials).toBe("include");
    expect(call?.headers.get("accept-language")).toBe("cs");
    expect(call?.headers.get("if-none-match")).toBe('"t-1"');
  });
});
