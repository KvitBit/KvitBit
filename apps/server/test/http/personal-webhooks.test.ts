import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type CaptureWebhookSender, makeCaptureWebhookSender } from "@kvitbit/adapters/webhook";
import {
  PersonalWebhookCreated,
  PersonalWebhookRotateResponse,
  PersonalWebhooks,
  PersonalWebhookView,
  WebhookDeliveriesPage,
  WebhookTestResult,
} from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { WebhookSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { as, type Harness, json, makeHarness, type TestUser } from "./harness";

const decodeCreated = Fn.flow(Schema.decodeUnknownEffect(PersonalWebhookCreated), Effect.runSync);
const decodeView = Fn.flow(Schema.decodeUnknownEffect(PersonalWebhookView), Effect.runSync);
const decodeList = Fn.flow(Schema.decodeUnknownEffect(PersonalWebhooks), Effect.runSync);
const decodeRotated = Fn.flow(
  Schema.decodeUnknownEffect(PersonalWebhookRotateResponse),
  Effect.runSync,
);
const decodeTest = Fn.flow(Schema.decodeUnknownEffect(WebhookTestResult), Effect.runSync);
const decodeDeliveries = Fn.flow(Schema.decodeUnknownEffect(WebhookDeliveriesPage), Effect.runSync);
const parseJson = Fn.flow(
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown)),
  Effect.runSync,
);

let h: Harness;
let capture: CaptureWebhookSender;
let alice: TestUser;
let bob: TestUser;
let wsId: WorkspaceId;

beforeEach(async () => {
  capture = makeCaptureWebhookSender();
  h = makeHarness({ webhookSender: Layer.succeed(WebhookSender, capture.sender) });
  alice = h.addUser("Alice");
  bob = h.addUser("Bob");
  wsId = (await h.createWorkspace(alice)).workspaceId;
});

afterEach(async () => {
  await h.dispose();
});

const call = (
  user: TestUser,
  path: string,
  method = "GET",
  body?: Schema.Json,
  authHeader?: Record<string, string>,
) => {
  const init = body === undefined ? {} : json(body);
  return h.fetch(`/api/v1/notifications/webhooks${path}`, {
    ...init,
    method,
    headers: {
      ...(body === undefined ? undefined : { "content-type": "application/json" }),
      ...(authHeader ?? as.mobile(user)),
    },
  });
};

describe("personal webhooks HTTP endpoints (ADR-0016 §4)", () => {
  test("session-only CRUD, rotation grace window, expire-previous, test, deliveries, and cross-user isolation", async () => {
    // API key is rejected (SessionOnly -> 401 credential_not_allowed)
    const apiKeyRes = await call(
      alice,
      "",
      "GET",
      undefined,
      as.apiKey(alice, wsId, ["webhooks:read"]),
    );
    expect(apiKeyRes.status).toBe(401);

    // Create returns secret once
    const createRes = await call(alice, "", "POST", {
      name: "My Alerts",
      url: "https://hooks.example.com/alice",
      workspaceFilterIds: [wsId],
      topics: ["document.paid", "member.joined"],
    });
    expect(createRes.status).toBe(200);
    const created = decodeCreated(await createRes.json());
    expect(created.secret.length).toBeGreaterThanOrEqual(43);
    expect(created.webhook.workspaceFilterIds).toEqual([wsId]);
    expect(created.webhook.previousSecretExpiresAt).toBeNull();

    // List never returns secret; other user sees empty list and 404 on direct access
    const listAlice = await call(alice, "");
    expect(listAlice.status).toBe(200);
    const listText = await listAlice.text();
    expect(listText).not.toContain(created.secret);
    expect(Arr.map(decodeList(parseJson(listText)).webhooks, (w) => w.id)).toEqual([
      created.webhook.id,
    ]);
    expect(decodeList(await (await call(bob, "")).json()).webhooks).toEqual([]);
    expect((await call(bob, `/${created.webhook.id}`, "PATCH", { enabled: false })).status).toBe(
      404,
    );
    expect((await call(bob, `/${created.webhook.id}`, "DELETE")).status).toBe(404);

    // Update clears workspaceFilterIds to null (all workspaces)
    const patchRes = await call(alice, `/${created.webhook.id}`, "PATCH", {
      name: "My Alerts Updated",
      workspaceFilterIds: null,
    });
    expect(patchRes.status).toBe(200);
    expect(decodeView(await patchRes.json())).toMatchObject({
      name: "My Alerts Updated",
      workspaceFilterIds: null,
    });

    // Rotate secret with default 24h grace window
    const rotRes = await call(alice, `/${created.webhook.id}/rotate-secret`, "POST", {});
    expect(rotRes.status).toBe(200);
    const rotated = decodeRotated(await rotRes.json());
    expect(rotated.secret).not.toBe(created.secret);
    expect(rotated.previousSecretExpiresAt).not.toBeNull();

    // Test during grace window sends both current and previous secret
    const testDuring = await call(alice, `/${created.webhook.id}/test`, "POST");
    expect(testDuring.status).toBe(200);
    expect(decodeTest(await testDuring.json())).toEqual({
      delivered: true,
      status: 200,
      error: null,
    });
    const sentDuring = capture.captured()[0];
    expect(sentDuring?.secret).toBe(rotated.secret);
    expect(sentDuring?.previousSecret).toBe(created.secret);

    // Expire previous secret immediately -> subsequent test omits previousSecret
    const expRes = await call(alice, `/${created.webhook.id}/expire-previous-secret`, "POST");
    expect(expRes.status).toBe(200);
    expect(decodeView(await expRes.json()).previousSecretExpiresAt).toBeNull();

    const testAfter = await call(alice, `/${created.webhook.id}/test`, "POST");
    expect(testAfter.status).toBe(200);
    const sentAfter = capture.captured()[1];
    expect(sentAfter?.secret).toBe(rotated.secret);
    expect(sentAfter?.previousSecret).toBeUndefined();

    // Deliveries endpoint returns empty page initially
    const delivRes = await call(alice, `/${created.webhook.id}/deliveries`);
    expect(delivRes.status).toBe(200);
    expect(decodeDeliveries(await delivRes.json())).toEqual({ items: [], nextCursor: null });

    // Delete removes the webhook
    const delRes = await call(alice, `/${created.webhook.id}`, "DELETE");
    expect(delRes.status).toBe(204);
    expect((await call(alice, `/${created.webhook.id}`, "DELETE")).status).toBe(404);
  });
});
