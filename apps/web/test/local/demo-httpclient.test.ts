import { describe, expect, test } from "bun:test";
import { KvitbitApi } from "@kvitbit/ui-port/api/transport";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { createDemoRoutes, createDemoStore, demoRoutes } from "../../src/demo";
import { DemoHttpClientLive, makeDemoHttpClientLayer } from "../../src/demo/layer";
import {
  assertNoShadowedDemoRoutes,
  type DemoRoute,
  makeDemoHttpClient,
  status,
} from "../../src/demo/router";
import { DEMO_WORKSPACE, demoId } from "../../src/demo/shell";
import { makeShellTransport } from "../../src/local";

const ORIGIN = "http://localhost";
const WS = DEMO_WORKSPACE.id;

const makeFallbackRecorder = () => {
  const seen: Array<{ readonly method: string; readonly url: string }> = [];
  const client = HttpClient.make((request, url) => {
    seen.push({ method: request.method, url: url.href });
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json({ forwarded: true, url: url.href })),
    );
  });
  return { seen, client, layer: Layer.succeed(HttpClient.HttpClient)(client) };
};

describe("Demo Effect HttpClient layer", () => {
  test("serves /api/* via Effect HttpClient without touching or mutating globalThis.fetch", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    const spyFetch = Object.assign(
      () => {
        fetchCalls += 1;
        return Promise.reject(new Error("globalThis.fetch must not be called for /api/*"));
      },
      { preconnect: () => undefined },
    );
    globalThis.fetch = spyFetch;
    try {
      const transport = makeShellTransport(DemoHttpClientLive);
      const result = await Effect.gen(function* () {
        const api = yield* KvitbitApi;
        const http = yield* HttpClient.HttpClient;
        const config = yield* api.config.getConfig();
        const session = yield* http
          .get(`${ORIGIN}/api/auth/get-session`)
          .pipe(Effect.flatMap((res) => res.json));
        return { config, session };
      }).pipe(Effect.provide(transport), Effect.runPromise);

      expect(result.config.version).toBe("0.1.0-demo");
      expect(result.session).toMatchObject({ user: { email: "jana.novakova@example.cz" } });
      expect(globalThis.fetch).toBe(spyFetch);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("forwards non-/api/* and cross-origin requests to the backing HttpClient", async () => {
    const fallback = makeFallbackRecorder();
    const layer = makeDemoHttpClientLayer({
      routes: createDemoRoutes(createDemoStore()),
      fallbackLayer: fallback.layer,
      latencyMs: 0,
      origin: ORIGIN,
    });

    const result = await Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const asset = yield* http
        .get(`${ORIGIN}/assets/brand/kvitbit-mark-light.svg`)
        .pipe(Effect.flatMap((res) => res.json));
      const external = yield* http
        .get("https://example.test/api/v1/config")
        .pipe(Effect.flatMap((res) => res.json));
      const demo = yield* http
        .get(`${ORIGIN}/api/v1/config`)
        .pipe(Effect.flatMap((res) => res.json));
      return { asset, external, demo };
    }).pipe(Effect.provide(layer), Effect.runPromise);

    expect(result.asset).toEqual({
      forwarded: true,
      url: `${ORIGIN}/assets/brand/kvitbit-mark-light.svg`,
    });
    expect(result.external).toEqual({
      forwarded: true,
      url: "https://example.test/api/v1/config",
    });
    expect(result.demo).toMatchObject({ version: "0.1.0-demo" });
    expect(fallback.seen).toEqual([
      { method: "GET", url: `${ORIGIN}/assets/brand/kvitbit-mark-light.svg` },
      { method: "GET", url: "https://example.test/api/v1/config" },
    ]);
  });

  test("handles JSON, Raw, FormData, Stream, empty bodies, Response, 204, and 404 errors", async () => {
    const fallback = makeFallbackRecorder();
    const routes: ReadonlyArray<DemoRoute> = [
      { method: "POST", path: "/api/echo", respond: ({ body }) => ({ received: body }) },
      { method: "DELETE", path: "/api/void", respond: () => undefined },
      {
        method: "GET",
        path: "/api/raw-response",
        respond: () => new Response("custom-body", { status: 202 }),
      },
      {
        method: "GET",
        path: "/api/err",
        respond: () => status(409, { _tag: "Conflict", reason: "demo" }),
      },
    ];
    const client = makeDemoHttpClient({
      routes,
      fallback: fallback.client,
      latencyMs: 0,
      origin: ORIGIN,
    });

    const jsonRes = await HttpClientRequest.post(`${ORIGIN}/api/echo`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ hello: "world" }),
      client.execute,
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(jsonRes).toEqual({ received: { hello: "world" } });

    const rawTextRes = await HttpClientRequest.post(`${ORIGIN}/api/echo`).pipe(
      HttpClientRequest.setBody(HttpBody.raw('{"raw":true}')),
      client.execute,
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(rawTextRes).toEqual({ received: { raw: true } });

    const rawObjRes = await HttpClientRequest.post(`${ORIGIN}/api/echo`).pipe(
      HttpClientRequest.setBody(HttpBody.raw({ direct: 1 })),
      client.execute,
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(rawObjRes).toEqual({ received: { direct: 1 } });

    const form = new FormData();
    form.append("field", "value");
    const formRes = await HttpClientRequest.post(`${ORIGIN}/api/echo`).pipe(
      HttpClientRequest.bodyFormData(form),
      client.execute,
      Effect.map((res) => res.status),
      Effect.runPromise,
    );
    expect(formRes).toBe(200);

    const streamBody = HttpBody.stream(
      Stream.make(new TextEncoder().encode('{"streamed":42}')),
      "application/json",
    );
    const streamRes = await HttpClientRequest.post(`${ORIGIN}/api/echo`).pipe(
      HttpClientRequest.setBody(streamBody),
      client.execute,
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(streamRes).toEqual({ received: { streamed: 42 } });

    const emptyPostRes = await HttpClientRequest.post(`${ORIGIN}/api/echo`).pipe(
      client.execute,
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(emptyPostRes).toEqual({ received: null });

    const voidStatus = await client.del(`${ORIGIN}/api/void`).pipe(
      Effect.map((res) => res.status),
      Effect.runPromise,
    );
    expect(voidStatus).toBe(204);

    const rawRes = await client.get(`${ORIGIN}/api/raw-response`).pipe(
      Effect.flatMap((res) => Effect.map(res.text, (text) => ({ status: res.status, text }))),
      Effect.runPromise,
    );
    expect(rawRes).toEqual({ status: 202, text: "custom-body" });

    const errRes = await client.get(`${ORIGIN}/api/err`).pipe(
      Effect.flatMap((res) => Effect.map(res.json, (body) => ({ status: res.status, body }))),
      Effect.runPromise,
    );
    expect(errRes.status).toBe(409);
    expect(errRes.body).toMatchObject({ _tag: "Conflict", reason: "demo" });

    const missingStatus = await client.get(`${ORIGIN}/api/v1/does-not-exist`).pipe(
      Effect.map((res) => res.status),
      Effect.runPromise,
    );
    expect(missingStatus).toBe(404);
  });
});

describe("Demo route shadowing invariant", () => {
  test("assertNoShadowedDemoRoutes passes for the canonical demoRoutes table", () => {
    const exit = Effect.runSyncExit(assertNoShadowedDemoRoutes(demoRoutes));
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  test("assertNoShadowedDemoRoutes catches normalized-path duplicates", () => {
    const duplicate: ReadonlyArray<DemoRoute> = [
      { method: "GET", path: "/api/v1/workspaces/:workspaceId/contacts", respond: () => [] },
      { method: "GET", path: "/api/v1/workspaces/:wsId/contacts/", respond: () => [] },
    ];
    const error = assertNoShadowedDemoRoutes(duplicate).pipe(Effect.flip, Effect.runSync);
    expect(error._tag).toBe("ShadowedDemoRouteError");
    expect(error.method).toBe("GET");
    expect(error.earlierPath).toBe("/api/v1/workspaces/:workspaceId/contacts");
    expect(error.shadowedPath).toBe("/api/v1/workspaces/:wsId/contacts/");
  });

  test("assertNoShadowedDemoRoutes catches parameter-before-literal shadowing", () => {
    const shadowed: ReadonlyArray<DemoRoute> = [
      {
        method: "GET",
        path: "/api/v1/workspaces/:workspaceId/reports/:report",
        respond: () => ({}),
      },
      {
        method: "GET",
        path: "/api/v1/workspaces/:workspaceId/reports/dashboard",
        respond: () => ({}),
      },
    ];
    const error = assertNoShadowedDemoRoutes(shadowed).pipe(Effect.flip, Effect.runSync);
    expect(error._tag).toBe("ShadowedDemoRouteError");
    expect(error.shadowedPath).toBe("/api/v1/workspaces/:workspaceId/reports/dashboard");
  });

  test("makeDemoHttpClientLayer dies on shadowed routes at startup", async () => {
    const fallback = makeFallbackRecorder();
    const badLayer = makeDemoHttpClientLayer({
      routes: [
        { method: "GET", path: "/api/v1/config", respond: () => ({}) },
        { method: "GET", path: "/api/v1/config", respond: () => ({}) },
      ],
      fallbackLayer: fallback.layer,
      latencyMs: 0,
    });
    const exit = await Effect.void.pipe(Effect.provide(badLayer), Effect.runPromiseExit);
    expect(Exit.isFailure(exit)).toBe(true);
  });
});

describe("Shared DemoStore cross-group visibility and test isolation", () => {
  const clientForStore = (store = createDemoStore()) => {
    const fallback = makeFallbackRecorder();
    return makeDemoHttpClient({
      routes: createDemoRoutes(store),
      fallback: fallback.client,
      latencyMs: 0,
      origin: ORIGIN,
    });
  };

  test("mutations in one route group are visible across other route groups", async () => {
    const store = createDemoStore();
    const http = clientForStore(store);

    // 1. Create a contact via records, then create a draft document referencing it via documents.
    const createdContact = await HttpClientRequest.post(
      `${ORIGIN}/api/v1/workspaces/${WS}/contacts`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({ name: "Shared Store Client s.r.o.", ico: "87654321" }),
      http.execute,
      Effect.flatMap((res) => res.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))),
      Effect.runPromise,
    );
    const createdDraft = await HttpClientRequest.post(
      `${ORIGIN}/api/v1/workspaces/${WS}/documents`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        kind: "invoice",
        contact: createdContact.id,
        currency: "CZK",
        lines: [{ description: "Work", quantity: "1", unitPrice: "1000", vat: "standard" }],
      }),
      http.execute,
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(createdDraft).toMatchObject({
      contact: { contactId: createdContact.id, name: "Shared Store Client s.r.o." },
    });

    // 2. Record and remove an expense payment through the unified /payments routes.
    const unpaidExpenseId = demoId(402);
    const recordedExpensePayment = await HttpClientRequest.post(
      `${ORIGIN}/api/v1/workspaces/${WS}/payments`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        target: { expense: unpaidExpenseId },
        amount: { amount: "120.00", currency: "EUR" },
        paidOn: "2026-11-24",
        method: "bank_transfer",
      }),
      http.execute,
      Effect.flatMap((res) => res.json),
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Struct({
            payment: Schema.Struct({ id: Schema.String }),
            settlement: Schema.String,
          }),
        ),
      ),
      Effect.runPromise,
    );
    expect(recordedExpensePayment.settlement).toBe("paid");

    const expenseAfterPay = await http
      .get(`${ORIGIN}/api/v1/workspaces/${WS}/expenses/${unpaidExpenseId}`)
      .pipe(
        Effect.flatMap((res) => res.json),
        Effect.runPromise,
      );
    expect(expenseAfterPay).toMatchObject({ payment: { settlement: "paid", payments: 1 } });

    const removeStatus = await HttpClientRequest.post(
      `${ORIGIN}/api/v1/workspaces/${WS}/payments/${recordedExpensePayment.payment.id}/remove`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({ reason: "mistake" }),
      http.execute,
      Effect.map((res) => res.status),
      Effect.runPromise,
    );
    expect(removeStatus).toBe(204);

    const expenseAfterRemove = await http
      .get(`${ORIGIN}/api/v1/workspaces/${WS}/expenses/${unpaidExpenseId}`)
      .pipe(
        Effect.flatMap((res) => res.json),
        Effect.runPromise,
      );
    expect(expenseAfterRemove).toMatchObject({ payment: { settlement: "unpaid", payments: 0 } });

    // 3. Adding a bank account in settings is immediately reflected in GET /bank-accounts and /lookups.
    const createdAccount = await HttpClientRequest.post(
      `${ORIGIN}/api/v1/workspaces/${WS}/bank-accounts`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        name: "Demo USD",
        iban: "CZ1008000000192000145399",
        currency: "USD",
      }),
      http.execute,
      Effect.flatMap((res) => res.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))),
      Effect.runPromise,
    );
    const listedAccounts = await http.get(`${ORIGIN}/api/v1/workspaces/${WS}/bank-accounts`).pipe(
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(listedAccounts).toContainEqual(expect.objectContaining({ id: createdAccount.id }));
  });

  test("fresh demo stores are isolated between tests", async () => {
    const httpA = clientForStore(createDemoStore());
    const httpB = clientForStore(createDemoStore());

    await HttpClientRequest.post(`${ORIGIN}/api/v1/workspaces/${WS}/contacts`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ name: "Only In Store A" }),
      httpA.execute,
      Effect.runPromise,
    );

    const contactsA = await httpA.get(`${ORIGIN}/api/v1/workspaces/${WS}/contacts`).pipe(
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    const contactsB = await httpB.get(`${ORIGIN}/api/v1/workspaces/${WS}/contacts`).pipe(
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );

    expect(contactsA).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ name: "Only In Store A" })]),
    });
    expect(contactsB).not.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ name: "Only In Store A" })]),
    });
  });

  test("supports server-side filters for contacts ico, expenses supplierContactId, and receivables contactId", async () => {
    const store = createDemoStore();
    const http = clientForStore(store);

    // 1. contacts.search?ico=...
    const byIco = await http.get(`${ORIGIN}/api/v1/workspaces/${WS}/contacts?ico=27082440`).pipe(
      Effect.flatMap((res) => res.json),
      Effect.runPromise,
    );
    expect(byIco).toMatchObject({
      items: [expect.objectContaining({ ico: "27082440", name: "Alza.cz a.s." })],
    });

    // 2. expenses.list?supplierContactId=...
    const supplierId = demoId(202);
    const bySupplier = await http
      .get(`${ORIGIN}/api/v1/workspaces/${WS}/expenses?supplierContactId=${supplierId}`)
      .pipe(
        Effect.flatMap((res) => res.json),
        Effect.runPromise,
      );
    const supplierItems = Effect.runSync(
      Schema.decodeUnknownEffect(
        Schema.Struct({
          items: Schema.Array(Schema.Struct({ supplierContactId: Schema.NullOr(Schema.String) })),
        }),
      )(bySupplier),
    );
    expect(supplierItems.items.length).toBeGreaterThan(0);
    for (const item of supplierItems.items) {
      expect(item.supplierContactId).toBe(supplierId);
    }

    // 3. reports.run(receivables)?contactId=...
    const contactId = demoId(203);
    const byContact = await http
      .get(
        `${ORIGIN}/api/v1/workspaces/${WS}/reports/receivables?from=2026-11-01&to=2026-11-30&contactId=${contactId}`,
      )
      .pipe(
        Effect.flatMap((res) => res.json),
        Effect.runPromise,
      );
    expect(byContact).toMatchObject({
      report: "receivables",
      total: { amount: "18150", currency: "CZK" },
      overdue: { total: { amount: "18150", currency: "CZK" }, count: 1 },
      buckets: [
        { bucket: "not_due", count: 0, documents: [] },
        {
          bucket: "1_30",
          count: 1,
          documents: [
            expect.objectContaining({ contact: { id: contactId, name: "Studio Křivánek s.r.o." } }),
          ],
        },
      ],
    });
  });
});
