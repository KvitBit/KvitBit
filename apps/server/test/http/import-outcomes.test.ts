import { expect, test } from "bun:test";
import { executeImportBundle, inspectImportFiles } from "@kvitbit/adapters/importers";
import { Contacts, Unavailable } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tracer from "effect/Tracer";
import { coordinate } from "../../src/imports/coordinator";
import { lookup, prepare } from "../../src/imports/journal";
import { type ImportLeaseWake, ImportLeaseWakeups } from "../../src/imports/reconciliation";
import { makeServerLogger } from "../../src/logging/logger";
import { encodeJson } from "../../src/persistence/codec";
import { captureAnalytics } from "../analytics-fixture";
import { ISDOC_XML } from "../import-fixture";
import { as, json, makeHarness } from "./harness";

const payload = {
  provider: "other",
  files: [{ name: "contacts.csv", content: "name;ico;email\nNovák s.r.o.;27082440;info@novak.cz" }],
};
const prepared = Schema.decodeUnknownPromise(Schema.Struct({ handle: Schema.String }));
test("a lost import response is recoverable only in the authorized workspace", async () => {
  const analytics = captureAnalytics();
  const wakes: Array<ImportLeaseWake> = [];
  const h = makeHarness({
    analytics: analytics.layer,
    logger: Layer.succeed(ImportLeaseWakeups, {
      schedule: (wake) =>
        Effect.sync(() => {
          wakes.push(wake);
        }),
    }),
  });
  try {
    const owner = h.addUser("Olga");
    const caller = await h.createWorkspace(owner);
    const other = await h.createWorkspace(owner, { name: "Other" });
    const post = (path: string, body: Schema.JsonObject, workspace = caller.workspaceId) =>
      h.fetch(`/api/v1/workspaces/${workspace}/imports/${path}`, {
        ...json(body),
        method: "POST",
        headers: { ...as.mobile(owner), "content-type": "application/json" },
      });
    const { handle } = await prepared(await (await post("prepare", payload)).json());
    const waiting = await post("status", { reference: handle });
    const reservation = await Schema.decodeUnknownPromise(
      Schema.Struct({
        state: Schema.Literal("prepared"),
        reference: Schema.String,
      }),
    )(await waiting.json());
    expect(reservation.reference).not.toBe(handle);
    expect(reservation.reference).not.toBe(waiting.headers.get("x-request-id"));
    expect(waiting.headers.get("x-request-id")).not.toBe(handle);
    expect((await post("execute", { ...payload, provider: "idoklad", handle })).status).toBe(409);
    const response = await post("execute", { ...payload, handle });
    expect(response.status).toBe(200);
    expect(wakes).toContainEqual(
      expect.objectContaining({ workspaceId: caller.workspaceId, attemptId: expect.any(String) }),
    );
    const reference = response.headers.get("x-request-id");
    const result = await (await post("status", { reference: handle })).json();
    expect(result).toMatchObject({
      reference,
      state: "completed",
      fulfilled: 1,
      committed: 1,
      unknown: 0,
    });
    expect(await (await post("status", { reference })).json()).toEqual(result);
    expect(await (await post("status", { reference: reservation.reference })).json()).toEqual(
      result,
    );
    expect((await post("status", { reference }, other.workspaceId)).status).toBe(403);
    expect((await post("execute", { ...payload, handle })).status).toBe(409);
    const again = await post("execute", payload);
    expect(await again.json()).toMatchObject({
      outcome: { state: "completed", committed: 0, matched: 1 },
    });
    expect(
      Arr.filter(analytics.capture.mock.calls, ([m]) => m.event === "import_processed"),
    ).toHaveLength(1);
    const rows = (content: string) => ({
      provider: "other",
      files: [{ name: "rows.csv", content }],
    });
    const initial = rows("name;email\nFirst;first@example.test");
    // Use a fresh workspace because CSV write keys are based on row positions.
    expect((await post("execute", initial, other.workspaceId)).status).toBe(200);
    const mixed = rows("name;email\nFirst;first@example.test\nSecond;second@example.test");
    const fresh = await post("execute", mixed, other.workspaceId);
    expect(fresh.headers.get("idempotent-replayed")).toBeNull();
    expect(await fresh.json()).toMatchObject({ outcome: { replayed: 1, committed: 1 } });
    const replay = await post("execute", mixed, other.workspaceId);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toMatchObject({ outcome: { replayed: 2, committed: 0 } });
    expect(
      Arr.filter(
        analytics.capture.mock.calls,
        ([m]) =>
          m.event === "import_processed" && m.properties?.["workspaceId"] === other.workspaceId,
      ),
    ).toHaveLength(2);
  } finally {
    await h.dispose();
  }
}, 30000);

test("a duplicate document number stops atomically with HTTP 409 without committing a stray invoice", async () => {
  const sentinel = "0195a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  const traceId = Str.replaceAll("-", "")(sentinel);
  const logs: string[] = [];
  const spans: Tracer.NativeSpan[] = [];
  const analytics = captureAnalytics();
  const logger = Layer.merge(
    Logger.layer([makeServerLogger({ format: "json", write: (line) => logs.push(line) })]),
    Layer.succeed(
      Tracer.Tracer,
      Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      }),
    ),
  );
  const h = makeHarness({ fixings: [], logger, analytics: analytics.layer });
  try {
    const owner = h.addUser("Olga");
    const caller = await h.createWorkspace(owner, { name: "VAT", taxRegime: "vat_payer" });
    const post = (path: string, body: Schema.JsonObject) =>
      h.fetch(`/api/v1/workspaces/${caller.workspaceId}/imports/${path}`, {
        ...json(body),
        method: "POST",
        headers: {
          ...as.mobile(owner),
          "content-type": "application/json",
          "x-request-id": sentinel,
          traceparent: `00-${traceId}-1234567890123456-01`,
        },
      });
    const rejected = await post("execute", {
      provider: "other",
      files: [
        {
          name: "rejected.isdoc",
          content: Str.replace("<DocumentType>1", "<DocumentType>9")(ISDOC_XML),
        },
      ],
    });
    expect(await rejected.json()).toMatchObject({
      outcome: {
        state: "completed",
        parserRejections: 1,
        action: "review",
        byKind: { document: { selected: 0 } },
      },
    });
    const first = { provider: "other", files: [{ name: "one.isdoc", content: ISDOC_XML }] };
    const second = {
      provider: "other",
      files: [
        {
          name: "two.isdoc",
          content: Str.replace("11111111-2222-3333-4444-555555555555", sentinel)(ISDOC_XML),
        },
      ],
    };
    const denied = await post("execute", { ...second, handle: sentinel });
    expect(denied.status).toBe(409);
    expect((await post("inspect", second)).status).toBe(200);
    expect((await post("execute", first)).status).toBe(200);
    const failed = await post("execute", second);
    expect(failed.status).toBe(409);
    const reference = failed.headers.get("x-request-id");
    expect(denied.headers.get("x-request-id")).not.toBe(reference);
    expect(reference).not.toBe(sentinel);
    expect(await failed.json()).toMatchObject({
      _tag: "Conflict",
      reason: "duplicate",
      requestId: reference,
    });
    const status = await (await post("status", { reference })).json();
    expect(status).toMatchObject({
      state: "stopped",
      operation: "document.import",
      reason: "duplicate",
      action: "review",
      committed: 0,
      unknown: 0,
      skipped: 0,
      byKind: { document: { stopped: 1 } },
    });
    const foreign = {
      provider: "other",
      files: [
        {
          name: "fx.isdoc",
          content: Str.replace(
            "11111111-2222",
            "33333333-2222",
          )(
            Str.replace(
              "<LocalCurrencyCode>",
              "<ForeignCurrencyCode>EUR</ForeignCurrencyCode><LocalCurrencyCode>",
            )(ISDOC_XML),
          ),
        },
      ],
    };
    const outage = await post("execute", foreign);
    expect(outage.status).toBe(503);
    expect(await outage.json()).toMatchObject({
      _tag: "Unavailable",
      dependency: "exchange_rates",
      hint: "Check import status before submitting again.",
    });
    expect(
      await (await post("status", { reference: outage.headers.get("x-request-id") })).json(),
    ).toMatchObject({
      state: "stopped",
      reason: "exchange_rates",
      operation: "document.import",
      action: "reconcile",
    });
    const telemetry = encodeJson([
      logs,
      analytics.capture.mock.calls,
      Arr.map(spans, (span) => [span.name, span.traceId, [...span.attributes], span.events]),
    ]);
    expect(telemetry).not.toContain(sentinel);
    expect(telemetry).not.toContain(traceId);
    expect(telemetry).not.toContain("ISDOC Buyer");
    expect(telemetry).not.toContain("two.isdoc");
    expect(
      Arr.filter(
        logs,
        (line) =>
          Str.includes(reference ?? "")(line) && Str.includes("diagnostic.attempt_terminal")(line),
      ),
    ).toHaveLength(1);
    expect(
      Arr.filter(
        logs,
        (line) =>
          Str.includes(denied.headers.get("x-request-id") ?? "")(line) &&
          Str.includes("diagnostic.attempt_started")(line),
      ),
    ).toHaveLength(0);
  } finally {
    await h.dispose();
  }
}, 30000);

test("a replayed contact plus a newly rejected source row is not a request replay", async () => {
  const h = makeHarness();
  try {
    const owner = h.addUser("Olga");
    const caller = await h.createWorkspace(owner);
    const post = (body: Schema.JsonObject) =>
      h.fetch(`/api/v1/workspaces/${caller.workspaceId}/imports/execute`, {
        ...json(body),
        method: "POST",
        headers: { ...as.mobile(owner), "content-type": "application/json" },
      });
    const row = { name: "rows.csv", content: "name;email\nFirst;first@example.test" };
    expect((await post({ provider: "other", files: [row] })).status).toBe(200);
    const mixed = await post({
      provider: "other",
      files: [
        row,
        {
          name: "rejected.isdoc",
          content: Str.replace("<DocumentType>1", "<DocumentType>9")(ISDOC_XML),
        },
      ],
    });
    expect(mixed.status).toBe(200);
    expect(await mixed.json()).toMatchObject({
      outcome: { replayed: 1, parserRejections: 1, committed: 0 },
    });
    expect(mixed.headers.get("idempotent-replayed")).toBeNull();
  } finally {
    await h.dispose();
  }
}, 30000);

test("a lost response retains the authorized row report for a completed import", async () => {
  const h = makeHarness();
  try {
    const owner = h.addUser("Olga");
    const caller = await h.createWorkspace(owner);
    const post = (path: string, body: Schema.JsonObject) =>
      h.fetch(`/api/v1/workspaces/${caller.workspaceId}/imports/${path}`, {
        ...json(body),
        method: "POST",
        headers: { ...as.mobile(owner), "content-type": "application/json" },
      });
    const input = {
      provider: "other",
      files: [
        {
          name: "reject.isdoc",
          content: Str.replace("<DocumentType>1", "<DocumentType>9")(ISDOC_XML),
        },
      ],
    };
    const { handle } = await prepared(await (await post("prepare", input)).json());
    // Disconnect a real HTTP client after the handler has committed but before
    // the response reaches the socket.
    const controller = new AbortController();
    let executionStatus: number | undefined;
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const response = await h.fetch(new URL(request.url).pathname, {
          method: "POST",
          headers: { ...as.mobile(owner), "content-type": "application/json" },
          body: await request.text(),
        });
        executionStatus = response.status;
        controller.abort();
        return response;
      },
    });
    try {
      const url = new URL(`/api/v1/workspaces/${caller.workspaceId}/imports/execute`, listener.url);
      await expect(
        Effect.runPromise(
          HttpClient.post(url, {
            body: HttpBody.text(encodeJson({ ...input, handle }), "application/json"),
          }).pipe(Effect.provide(FetchHttpClient.layer)),
          { signal: controller.signal },
        ),
      ).rejects.toThrow();
      expect(executionStatus).toBe(200);
    } finally {
      await listener.stop(true);
    }
    const retrieved = await post("status", { reference: handle });
    expect(retrieved.status).toBe(200);
    expect(await retrieved.json()).toMatchObject({
      warnings: [{ code: "document.unsupported_type" }],
    });
  } finally {
    await h.dispose();
  }
}, 30000);

test("created record count includes the payment tax document from a paid VAT proforma", async () => {
  const h = makeHarness();
  try {
    const owner = h.addUser("Olga");
    const caller = await h.createWorkspace(owner, { name: "VAT", taxRegime: "vat_payer" });
    const files = [
      {
        name: "subjects.xml",
        content:
          "<subjects><subject>\n    <id>101</id>\n    <type>customer</type>\n    <name>Odb\u011bratel Fakturoid s.r.o.</name>\n    <street>Vodi\u010dkova 12</street>\n    <city>Praha</city>\n    <zip>11000</zip>\n    <country>CZ</country>\n    <registration_no>25596641</registration_no>\n    <vat_no>CZ25596641</vat_no>\n    <email>fakturace@odberatel.cz</email>\n  </subject></subjects>",
      },
      {
        name: "proformas.xml",
        content:
          '<?xml version="1.0" encoding="UTF-8"?>\n<invoices>\n  <invoice>\n    <id>1001</id>\n    <document_type>proforma</document_type>\n    <number>2025-0042</number>\n    <status>paid</status>\n    <subject_id>101</subject_id>\n    <issued_on>2025-05-10</issued_on>\n    <taxable_fulfillment_due>2025-05-10</taxable_fulfillment_due>\n    <due_on>2025-05-24</due_on>\n    <currency>CZK</currency>\n    <language>cz</language>\n    <vat_price_mode>without_vat</vat_price_mode>\n    <payment_method>bank</payment_method>\n    <variable_symbol>20250042</variable_symbol>\n    <lines>\n      <line>\n        <name>V\u00fdvoj software</name>\n        <quantity>10</quantity>\n        <unit_name>hod</unit_name>\n        <unit_price>1500</unit_price>\n        <vat_rate>21</vat_rate>\n      </line>\n    </lines>\n    <payments>\n      <payment>\n        <id>5001</id>\n        <paid_on>2025-05-15</paid_on>\n        <amount>18150</amount>\n        <currency>CZK</currency>\n      </payment>\n    </payments>\n  </invoice>\n</invoices>',
      },
    ];
    const execute = await h.fetch(`/api/v1/workspaces/${caller.workspaceId}/imports/execute`, {
      ...json({ provider: "fakturoid", files }),
      method: "POST",
      headers: { ...as.mobile(owner), "content-type": "application/json" },
    });
    expect(execute.status).toBe(200);
    const docs = await h.fetch(`/api/v1/workspaces/${caller.workspaceId}/documents`, {
      headers: as.mobile(owner),
    });
    expect(await docs.json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ kind: "proforma" }),
        expect.objectContaining({ kind: "payment_tax_document" }),
      ]),
    });
    expect(await execute.json()).toMatchObject({
      contactsImported: 1,
      documentsImported: 1,
      paymentsImported: 1,
      outcome: { created: 4, fulfilled: 3 },
    });
  } finally {
    await h.dispose();
  }
}, 30000);

test("losing a known saved-alias replay result keeps unknown at zero and allows a safe retry", async () => {
  const h = makeHarness();
  try {
    const owner = h.addUser("Olga");
    const caller = await h.createWorkspace(owner);
    const aliasPayload = {
      provider: "fakturoid" as const,
      files: [
        {
          name: "contacts.xml",
          content: `<subjects><subject><id>b</id><name>Trading Name</name>
            <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
        },
      ],
    };
    const { bundle } = inspectImportFiles(aliasPayload);
    const firstStatus = await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const contacts = yield* Contacts;
        const original = yield* contacts.save(caller, {
          name: "Legal Name",
          ico: "27074358",
          address: { country: "DE" },
        });
        yield* executeImportBundle({ caller, bundle });
        yield* contacts.save(caller, {
          id: original.id,
          expectedRevision: original.revision,
          name: "Trading Name",
        });
        const prep = yield* prepare(sql, caller, aliasPayload, ["import.run", "contact.write"]);
        const err = yield* Effect.flip(
          coordinate(
            sql,
            caller,
            { ...aliasPayload, handle: prep.handle },
            ["import.run", "contact.write"],
            (observe) =>
              executeImportBundle({
                caller,
                bundle,
                observe: (event) =>
                  event.operation === "contact.save" && event.effect === "replayed"
                    ? Effect.fail(Unavailable.make({ dependency: "database" }))
                    : observe(event),
              }),
          ),
        );
        expect(err._tag).toBe("Unavailable");
        return yield* lookup(sql, caller, prep.handle);
      }),
    );
    expect(firstStatus).toMatchObject({
      state: "stopped",
      committed: 0,
      unknown: 0,
    });
    expect(firstStatus.action).not.toBe("reconcile");

    const post = (path: string, body: Schema.JsonObject) =>
      h.fetch(`/api/v1/workspaces/${caller.workspaceId}/imports/${path}`, {
        ...json(body),
        method: "POST",
        headers: { ...as.mobile(owner), "content-type": "application/json" },
      });
    const { handle } = await prepared(await (await post("prepare", aliasPayload)).json());
    const retried = await post("execute", { ...aliasPayload, handle });
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({
      contactsImported: 1,
      outcome: { state: "completed", replayed: 1, committed: 0, unknown: 0 },
    });
  } finally {
    await h.dispose();
  }
}, 30000);
