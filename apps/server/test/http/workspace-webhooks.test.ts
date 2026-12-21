import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type CaptureWebhookSender, makeCaptureWebhookSender } from "@kvitbit/adapters/webhook";
import {
  WebhookCreated,
  WebhookDeliveriesPage,
  WebhookRedeliverResponse,
  WebhookRotateResponse,
  Webhooks,
  WebhookTestResult,
  WebhookView,
} from "@kvitbit/api-contract";
import { CoreStore, InvitationTokens, WebhooksRepo } from "@kvitbit/core";
import {
  AuditEntry,
  Caller,
  InvitationToken,
  type MemberCaller,
  type Role,
  WebhookDeliveryId,
  WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import { WebhookSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { as, type Harness, json, makeHarness, type TestUser } from "./harness";

const decodeCreated = Fn.flow(Schema.decodeUnknownEffect(WebhookCreated), Effect.runSync);
const decodeView = Fn.flow(Schema.decodeUnknownEffect(WebhookView), Effect.runSync);
const decodeList = Fn.flow(Schema.decodeUnknownEffect(Webhooks), Effect.runSync);
const decodeTest = Fn.flow(Schema.decodeUnknownEffect(WebhookTestResult), Effect.runSync);
const decodeRotated = Fn.flow(Schema.decodeUnknownEffect(WebhookRotateResponse), Effect.runSync);
const decodeDeliveries = Fn.flow(Schema.decodeUnknownEffect(WebhookDeliveriesPage), Effect.runSync);
const decodeRedeliver = Fn.flow(
  Schema.decodeUnknownEffect(WebhookRedeliverResponse),
  Effect.runSync,
);
const Json = Schema.fromJsonString(Schema.Unknown);
const parseJson = (text: string) => Effect.runSync(Schema.decodeEffect(Json)(text));
const AuditJson = AuditEntry.pipe(Schema.Array, Schema.fromJsonString);
const stringify = (entries: ReadonlyArray<AuditEntry>) =>
  Effect.runSync(Schema.encodeEffect(AuditJson)(entries));

const MISSING = "01900000-0000-7000-8000-0000000000ff";

let h: Harness;
let capture: CaptureWebhookSender;
let owner: TestUser;
let admin: TestUser;
let member: TestUser;
let workspaceId: string;

const accountOf = (user: TestUser) =>
  Caller.account({ userId: user.id, email: user.email, locale: "cs", channel: "web" });

const join = (inviter: MemberCaller, user: TestUser, role: Exclude<Role, "owner">) =>
  h.run(
    Effect.gen(function* () {
      const ws = yield* Workspaces;
      const tokens = yield* InvitationTokens;
      const invitation = yield* ws.invite(inviter, user.email, role);
      const token = yield* tokens.token(invitation.id, 0);
      yield* ws.acceptInvitation(accountOf(user), InvitationToken.make(token));
    }),
  );

beforeEach(async () => {
  capture = makeCaptureWebhookSender();
  h = makeHarness({ webhookSender: Layer.succeed(WebhookSender, capture.sender) });
  owner = h.addUser("Olga");
  admin = h.addUser("Adam");
  member = h.addUser("Mirek");
  const ownerCaller = await h.createWorkspace(owner);
  workspaceId = ownerCaller.workspaceId;
  await join(ownerCaller, admin, "admin");
  await join(ownerCaller, member, "member");
});

afterEach(async () => {
  await h.dispose();
});

const call = (user: TestUser, path: string, method = "GET", body?: Schema.Json) => {
  const init = body === undefined ? {} : json(body);
  return h.fetch(`/api/v1/workspaces/${workspaceId}/webhooks${path}`, {
    ...init,
    method,
    headers: {
      ...(body === undefined ? undefined : { "content-type": "application/json" }),
      ...as.mobile(user),
    },
  });
};

const create = async (user: TestUser = owner) => {
  const res = await call(user, "", "POST", {
    name: "Ops",
    url: "https://hooks.example.com/kvitbit",
    topics: ["member.joined"],
  });
  // A non-200 error body fails decoding, which fails the calling test.
  return decodeCreated(await res.json());
};

const webhookAudit = (webhookId: string) =>
  h.run(
    Effect.gen(function* () {
      const store = yield* CoreStore;
      const id = WorkspaceId.make(workspaceId);
      const entries = yield* store.audit.history(id, { entity: "Webhook", id: webhookId });
      return Arr.filter(entries, (e) => Str.startsWith("webhook.")(e.action));
    }),
  );

describe("workspace webhooks (owner/admin, session only)", () => {
  test("create returns the secret once; list and update never do", async () => {
    const { webhook, secret } = await create();
    expect(secret.length).toBeGreaterThanOrEqual(43);
    expect(webhook).toMatchObject({ name: "Ops", enabled: true, lastError: null });

    const listRes = await call(admin, "");
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).not.toContain(secret);
    expect(Arr.map(decodeList(parseJson(listText)).webhooks, (w) => w.id)).toEqual([webhook.id]);

    const patchRes = await call(admin, `/${webhook.id}`, "PATCH", {
      enabled: false,
      name: "Ops 2",
    });
    expect(patchRes.status).toBe(200);
    const patchText = await patchRes.text();
    expect(patchText).not.toContain(secret);
    expect(decodeView(parseJson(patchText))).toMatchObject({ enabled: false, name: "Ops 2" });

    const audit = await webhookAudit(webhook.id);
    expect(Arr.map(audit, (e) => e.action)).toEqual(["webhook.create", "webhook.update"]);
    expect(stringify(audit)).not.toContain(secret);
  });

  test("test sends a signed event with the stored secret; delete removes it", async () => {
    const { webhook, secret } = await create(admin);
    const res = await call(owner, `/${webhook.id}/test`, "POST");
    expect(res.status).toBe(200);
    expect(decodeTest(await res.json())).toEqual({ delivered: true, status: 200, error: null });
    const [sent] = capture.captured();
    expect(sent?.secret).toBe(secret);
    expect(sent?.url).toBe("https://hooks.example.com/kvitbit");
    expect(parseJson(sent?.body ?? "{}")).toMatchObject({ topic: "webhook.test", workspaceId });

    const del = await call(owner, `/${webhook.id}`, "DELETE");
    expect(del.status).toBe(204);
    expect((await call(owner, `/${webhook.id}`, "DELETE")).status).toBe(404);
    expect((await call(owner, `/${webhook.id}/test`, "POST")).status).toBe(404);
    const audit = await webhookAudit(webhook.id);
    expect(Arr.map(audit, (e) => e.action)).toEqual([
      "webhook.create",
      "webhook.test",
      "webhook.delete",
    ]);
    expect(stringify(audit)).not.toContain(secret);
  });

  test("a member gets 403 on every endpoint", async () => {
    const { webhook } = await create();
    const body = { name: "x", url: "https://x.example", topics: ["member.joined"] };
    const statuses = [
      (await call(member, "")).status,
      (await call(member, "", "POST", body)).status,
      (await call(member, `/${webhook.id}`, "PATCH", { enabled: false })).status,
      (await call(member, `/${webhook.id}`, "DELETE")).status,
      (await call(member, `/${webhook.id}/test`, "POST")).status,
    ];
    expect(statuses).toEqual([403, 403, 403, 403, 403]);
  });

  test("http URLs are rejected and unknown ids are 404", async () => {
    const bad = await call(owner, "", "POST", {
      name: "x",
      url: "http://hooks.example.com",
      topics: ["member.joined"],
    });
    expect([400, 422]).toContain(bad.status);
    expect((await call(owner, `/${MISSING}`, "PATCH", { enabled: false })).status).toBe(404);
  });

  test("API keys with webhooks:read / webhooks:write enforce scopes and role caps", async () => {
    const { webhook } = await create();
    const callWithKey = (
      user: TestUser,
      scopes: ReadonlyArray<string>,
      path: string,
      method = "GET",
      body?: Schema.Json,
    ) => {
      if (body === undefined) {
        return h.fetch(`/api/v1/workspaces/${workspaceId}/webhooks${path}`, {
          method,
          headers: as.apiKey(user, workspaceId, scopes),
        });
      }
      return h.fetch(`/api/v1/workspaces/${workspaceId}/webhooks${path}`, {
        ...json(body),
        method,
        headers: {
          "content-type": "application/json",
          ...as.apiKey(user, workspaceId, scopes),
        },
      });
    };

    // Owner API key with webhooks:read can list and read deliveries, but not mutate
    expect((await callWithKey(owner, ["webhooks:read"], "")).status).toBe(200);
    expect((await callWithKey(owner, ["webhooks:read"], `/${webhook.id}/deliveries`)).status).toBe(
      200,
    );
    expect(
      (await callWithKey(owner, ["webhooks:read"], `/${webhook.id}`, "PATCH", { enabled: false }))
        .status,
    ).toBe(403);

    // Owner API key with webhooks:write can mutate (write implies read)
    expect(
      (await callWithKey(owner, ["webhooks:write"], `/${webhook.id}`, "PATCH", { enabled: false }))
        .status,
    ).toBe(200);

    // Owner API key without webhooks scope gets 403; member API key with webhooks:write gets 403
    expect((await callWithKey(owner, ["documents:read"], "")).status).toBe(403);
    expect((await callWithKey(member, ["webhooks:write"], "")).status).toBe(403);
  });

  test("secret rotation grace window, expire-previous, delivery log, and manual redeliver", async () => {
    const { webhook, secret: originalSecret } = await create();

    // Rotate secret with default 24h grace window -> dual signing on test
    const rotRes = await call(owner, `/${webhook.id}/rotate-secret`, "POST", {});
    expect(rotRes.status).toBe(200);
    const rotated = decodeRotated(await rotRes.json());
    expect(rotated.secret).not.toBe(originalSecret);
    expect(rotated.previousSecretExpiresAt).not.toBeNull();

    const test1 = await call(owner, `/${webhook.id}/test`, "POST");
    expect(test1.status).toBe(200);
    expect(capture.captured()[0]?.secret).toBe(rotated.secret);
    expect(capture.captured()[0]?.previousSecret).toBe(originalSecret);

    // Expire previous secret -> single signature only
    const expRes = await call(owner, `/${webhook.id}/expire-previous-secret`, "POST");
    expect(expRes.status).toBe(200);
    expect(decodeView(await expRes.json()).previousSecretExpiresAt).toBeNull();

    const test2 = await call(owner, `/${webhook.id}/test`, "POST");
    expect(test2.status).toBe(200);
    expect(capture.captured()[1]?.secret).toBe(rotated.secret);
    expect(capture.captured()[1]?.previousSecret).toBeUndefined();

    // Immediate cutover (gracePeriodSeconds = 0)
    const immediateRes = await call(owner, `/${webhook.id}/rotate-secret`, "POST", {
      gracePeriodSeconds: 0,
    });
    expect(immediateRes.status).toBe(200);
    const immediate = decodeRotated(await immediateRes.json());
    expect(immediate.previousSecretExpiresAt).toBeNull();

    // Seed a failed delivery log row, list it, and manually redeliver
    const deliveryId = WebhookDeliveryId.make("01900000-0000-7000-8000-000000000d01");
    await h.run(
      Effect.gen(function* () {
        const repo = yield* WebhooksRepo;
        yield* repo.insertDelivery({
          id: deliveryId,
          workspaceId: WorkspaceId.make(workspaceId),
          webhookId: webhook.id,
          alertEventId: null,
          eventId: "01900000-0000-7000-8000-000000000e01",
          topic: "document.paid",
          status: "failed",
          httpStatus: 500,
          attempt: 1,
          durationMs: 120,
          payloadJson: {
            id: "01900000-0000-7000-8000-000000000e01",
            topic: "document.paid",
            workspaceId,
            occurredAt: "2026-11-23T09:00:00.000Z",
            data: { number: "FV-2026-001" },
          },
          error: "http_500",
          redeliveredFromId: null,
          deliveredAt: null,
          createdAt: "2026-11-23T09:00:00.000Z",
        });
      }),
    );

    const listRes = await call(owner, `/${webhook.id}/deliveries`);
    expect(listRes.status).toBe(200);
    const page = decodeDeliveries(await listRes.json());
    expect(page.items).toHaveLength(3);
    expect(Arr.some(page.items, (item) => item.id === deliveryId)).toBe(true);

    const redeliverRes = await call(
      owner,
      `/${webhook.id}/deliveries/${deliveryId}/redeliver`,
      "POST",
    );
    expect(redeliverRes.status).toBe(200);
    const redelivered = decodeRedeliver(await redeliverRes.json());
    expect(redelivered.delivery.status).toBe("delivered");
    expect(redelivered.delivery.redeliveredFromId).toBe(deliveryId);
    expect(redelivered.delivery.id).not.toBe(deliveryId);
  });
});
