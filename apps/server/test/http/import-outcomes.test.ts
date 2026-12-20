import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Tracer from "effect/Tracer";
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
  const h = makeHarness({ analytics: analytics.layer });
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
    expect(await waiting.json()).toMatchObject({
      state: "prepared",
      reference: waiting.headers.get("x-request-id"),
    });
    expect(waiting.headers.get("x-request-id")).not.toBe(handle);
    expect((await post("execute", { ...payload, provider: "idoklad", handle })).status).toBe(409);
    const response = await post("execute", { ...payload, handle });
    expect(response.status).toBe(200);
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

test("the last invoice commits before a duplicate number stops the edit with HTTP 409", async () => {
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
      operation: "document.edit",
      lastConfirmed: "document.issue",
      reason: "duplicate",
      action: "review",
      committed: 1,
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
      operation: "document.issue",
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
