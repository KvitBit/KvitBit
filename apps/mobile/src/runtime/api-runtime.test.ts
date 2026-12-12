import { expect, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import type { LocalChange } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { NativeModules } from "react-native";
import { streamFetch } from "../local/remote/stream-fetch";
import { JS_API_VERSION } from "../updates/app-version";
import { credentialsFor, makeApiRunner, makeSessionApiRunner } from "./api-client-runtime";

test("disposing a session runtime resolves an in-flight call as cancelled", async () => {
  const runtime = makeApiRunner("https://kvitbit.test", credentialsFor(null), () => "en");
  const started = Promise.withResolvers<void>();
  const pending = runtime.run(() =>
    Effect.sync(started.resolve).pipe(Effect.andThen(Effect.never)),
  );
  await started.promise;
  await runtime.dispose();
  expect(await pending).toEqual({ _tag: "Err", error: UiError.cancelled });
});

test("the session API sends the app version with existing auth and locale headers", async () => {
  const received = Promise.withResolvers<Headers>();
  using server = Bun.serve({
    port: 0,
    fetch: (request) => {
      received.resolve(request.headers);
      return Response.json({ _tag: "Unavailable" }, { status: 503 });
    },
  });
  const runtime = makeApiRunner(server.url.origin, credentialsFor("token"), () => "en");
  const appInfoModule = "KvitbitAppInfo";
  const initialAppInfo = NativeModules[appInfoModule];
  NativeModules[appInfoModule] = { versionCode: "15" };
  try {
    await runtime.run((api) => api.config.getConfig());
    const headers = await received.promise;
    expect(headers.get("x-kvitbit-app-version")).toBe(`15/${JS_API_VERSION}`);
    expect(headers.get("authorization")).toBe("Bearer token");
    expect(headers.get("accept-language")).toBe("en");
  } finally {
    NativeModules[appInfoModule] = initialAppInfo;
    await runtime.dispose();
  }
});

test("LocalStore sends If-None-Match for 304 list caching after sync and wipes cache on session loss", async () => {
  const workspaceId = WorkspaceId.make("01930000-0000-7000-8000-000000000001");
  const ifNoneMatchHeaders: Array<string | null> = [];
  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      if (Str.endsWith("/price-list-items")(url.pathname)) {
        const header = request.headers.get("if-none-match");
        ifNoneMatchHeaders.push(header);
        if (header === '"pl-v1"') {
          return new Response(null, { status: 304, headers: { etag: '"pl-v1"' } });
        }
        return Response.json(
          [
            {
              id: "01930000-0000-7000-8000-000000000101",
              workspaceId,
              revision: 1,
              name: "Consulting",
              description: null,
              sku: null,
              unit: "hod",
              unitPrice: { amount: 150000, currency: "CZK" },
              vatTreatment: "standard",
              archived: false,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          { headers: { etag: '"pl-v1"' } },
        );
      }
      if (Str.endsWith("/contacts")(url.pathname)) {
        return Response.json({ items: [], nextCursor: null }, { headers: { etag: '"c-v1"' } });
      }
      if (Str.endsWith("/documents")(url.pathname)) {
        return Response.json({ items: [], nextCursor: null }, { headers: { etag: '"d-v1"' } });
      }
      if (Str.endsWith("/expenses")(url.pathname)) {
        return Response.json({ items: [], nextCursor: null }, { headers: { etag: '"e-v1"' } });
      }
      if (Str.endsWith("/changes")(url.pathname)) {
        return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  const runner = makeSessionApiRunner({
    origin: server.url.origin,
    credentials: credentialsFor("tok"),
    acceptLanguage: () => "en",
    userId: "user-1",
  });
  try {
    await runner.session((s) => s.activate("user-1"));
    const firstChange = Promise.withResolvers<LocalChange>();
    const unsubscribe = runner.subscribe(firstChange.resolve);
    try {
      await runner.session((s) => s.sync(workspaceId));
      const change = await firstChange.promise;
      expect(change._tag).toBe("Cache");
      expect(change.scope).toEqual({ _tag: "Workspace", userId: "user-1", workspaceId });
    } finally {
      unsubscribe();
    }

    const snap = await runner.store((s) => s.snapshot(workspaceId));
    expect(snap._tag === "Ok" ? snap.value.priceListItems.length : -1).toBe(1);

    const listed = await runner.store((s) =>
      s.list({ collection: "priceListItems", workspaceId, query: {}, policy: "networkFirst" }),
    );
    expect(listed._tag === "Ok" ? listed.value.source : null).toBe("notModified");
    expect(ifNoneMatchHeaders).toEqual([null, '"pl-v1"']);

    await runner.session((s) => s.onSessionLost);
    const afterLoss = await runner.store((s) => s.snapshot(workspaceId));
    expect(afterLoss._tag === "Ok" ? afterLoss.value.priceListItems.length : -1).toBe(0);
  } finally {
    await runner.dispose();
  }
});

test("the native streaming transport preserves version and bearer headers and a readable body", async () => {
  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      return new Response("event: heartbeat\ndata: {}\n\n", {
        headers: {
          "content-type": "text/event-stream",
          "x-version": request.headers.get("x-kvitbit-app-version") ?? "",
          "x-auth": request.headers.get("authorization") ?? "",
        },
      });
    },
  });
  const appInfoModule = "KvitbitAppInfo";
  const initial = NativeModules[appInfoModule];
  NativeModules[appInfoModule] = { versionCode: "15" };
  try {
    const send = Effect.runSync(streamFetch);
    const response = await send(new URL("/api/v1/workspaces/ws/changes/stream", server.url), {
      headers: { authorization: "Bearer token" },
    });
    expect(response.headers.get("x-version")).toBe(`15/${JS_API_VERSION}`);
    expect(response.headers.get("x-auth")).toBe("Bearer token");
    expect(await response.clone().text()).toContain("event: heartbeat");
    expect((await response.textStream().getReader().read()).value).toContain("data: {}");
  } finally {
    NativeModules[appInfoModule] = initial;
  }
});
