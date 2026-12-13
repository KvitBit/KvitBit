import { expect, spyOn, test } from "bun:test";
import { ExpenseId, PaymentId, WorkspaceId } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import type { LocalChange } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import * as Network from "expo-network";
import { NativeModules } from "react-native";
import { ownedWorkspace } from "../testing/workspace";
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

test("the session runner emits its current offline completeness status", async () => {
  const runner = makeSessionApiRunner({
    origin: "https://kvitbit.test",
    credentials: credentialsFor("tok"),
    acceptLanguage: () => "en",
    userId: "user-1",
  });
  const current = Promise.withResolvers<{ mode: string; backfill?: string }>();
  const unsubscribe = runner.subscribeStatus(current.resolve);
  try {
    const status = await current.promise;
    expect(status.mode).toBe("queueing");
  } finally {
    unsubscribe();
    await runner.dispose();
  }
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

test("Android sends version and bearer headers on connection, catch-up and nudged pulls", async () => {
  const requests: Headers[] = [];
  const pulled = Promise.withResolvers<void>();
  let connected = false;
  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      requests.push(request.headers);
      const path = new URL(request.url).pathname;
      if (Str.endsWith("/stream")(path)) {
        connected = true;
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("event: change\ndata: {}\n\n"));
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      if (Str.endsWith("/changes")(path)) {
        if (connected) pulled.resolve();
        return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
      }
      return Response.json(
        Str.endsWith("/price-list-items")(path) ? [] : { items: [], nextCursor: null },
      );
    },
  });
  const appInfoModule = "KvitbitAppInfo";
  const initial = NativeModules[appInfoModule];
  NativeModules[appInfoModule] = { versionCode: "15" };
  const runtime = makeSessionApiRunner({
    origin: server.url.origin,
    credentials: credentialsFor("token"),
    acceptLanguage: () => "en",
    userId: "push-user",
  });
  try {
    await runtime.session((session) => session.activate("push-user"));
    await runtime.session((session) =>
      session.sync(WorkspaceId.make("01930000-0000-7000-8000-000000000002")),
    );
    await pulled.promise;
    for (const headers of requests) {
      expect(headers.get("x-kvitbit-app-version")).toBe(`15/${JS_API_VERSION}`);
      expect(headers.get("authorization")).toBe("Bearer token");
    }
  } finally {
    NativeModules[appInfoModule] = initial;
    await runtime.dispose();
  }
});

test("payment removal waits for pending changes to its parent expense", async () => {
  const net = spyOn(Network, "getNetworkStateAsync").mockResolvedValue({ isConnected: false });
  const workspaceId = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
  const expenseId = ExpenseId.make("01937c7a-0000-7000-8000-8f761e425cb5");
  const paymentId = PaymentId.make("01937c7a-0000-7000-8000-8f761e425cb6");
  let listed = false;
  let calls = 0;
  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && path === "/api/v1/workspaces") {
        return Response.json([ownedWorkspace(workspaceId)]);
      }
      if (request.method === "GET" && Str.endsWith(path, `/expenses/${expenseId}/payments`)) {
        return Response.json(
          listed
            ? [
                {
                  id: paymentId,
                  revision: 1,
                  target: { expense: expenseId },
                  amount: { amount: "500.00", currency: "CZK" },
                  paidOn: "2026-11-12",
                  method: "bank_transfer",
                  note: null,
                  taxDocument: null,
                  createdAt: "2026-11-12T09:00:00Z",
                },
              ]
            : [],
        );
      }
      if (Str.endsWith(path, "/remove")) {
        calls++;
        return new Response(null, { status: 204 });
      }
      return Response.json({}, { status: 404 });
    },
  });
  const runner = makeSessionApiRunner({
    origin: server.url.origin,
    credentials: credentialsFor(null),
    acceptLanguage: () => "en",
    userId: "pending-payment",
  });
  try {
    const edit = await runner.store((store) =>
      store.write("expenses.edit", {
        workspaceId,
        expenseId,
        expectedRevision: 2,
        payload: { note: "Pending" },
      }),
    );
    expect(edit).toMatchObject({ _tag: "Ok", value: { _tag: "Queued" } });
    const remove = () =>
      runner.run((client) =>
        client.payments.remove({
          parent: { expenseId },
          params: { workspaceId, paymentId },
          payload: { reason: "Duplicate" },
        }),
      );
    expect(await remove()).toMatchObject({ _tag: "Err", error: { _tag: "PendingSync" } });
    expect(calls).toBe(0);
    if (edit._tag === "Ok" && edit.value._tag === "Queued") {
      const id = edit.value.intent.id;
      await runner.store((store) => store.discard({ _tag: "Workspace", workspaceId }, id));
    }
    expect(await remove()).toMatchObject({
      _tag: "Err",
      error: { _tag: "NotFound", entity: "Payment" },
    });
    expect(calls).toBe(0);
    listed = true;
    expect(await remove()).toMatchObject({ _tag: "Ok" });
    expect(calls).toBe(1);
  } finally {
    net.mockRestore();
    await runner.session((s) => s.signOut("discardUnsynced"));
    await runner.dispose();
  }
});
