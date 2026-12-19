import { describe, expect, test } from "bun:test";
import {
  type AccessEvent,
  AlertEventId,
  PersonalWebhookId,
  WebhookDeliveryId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  type OutboundWebhook,
  WebhookNotAccepted,
  WebhookRejected,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import {
  Alerts,
  Inbox,
  InboxLive,
  PersonalWebhooks,
  PersonalWebhooksLive,
  WebhookSecretGenerator,
  WorkspaceAlertPreferences,
  WorkspaceAlertPreferencesLive,
} from "../../../src/modules/notifications";
import { NotificationsRepo } from "../../../src/modules/notifications/repo";
import * as steps from "../../../src/modules/notifications/steps";
import { CoreStore } from "../../../src/store/CoreStore";
import { StartedAlertJobs } from "../../../src/testing";
import { type Env, failure, scenario, seed, W } from "../workspaces/harness";
import { type PushServices, withPush } from "./push-fakes";

type FailureKind = "rejected" | "not_accepted";

class CapturePersonal extends Context.Service<
  CapturePersonal,
  {
    readonly sent: Ref.Ref<ReadonlyArray<OutboundWebhook>>;
    readonly failures: Ref.Ref<ReadonlyArray<FailureKind>>;
    readonly counter: Ref.Ref<number>;
  }
>()("@kvitbit/core/test/modules/notifications/personal-webhooks.test/CapturePersonal") {}

const personalLayer = (enabled = true) => {
  const state = Layer.effect(
    CapturePersonal,
    Effect.all(
      {
        sent: Ref.make<ReadonlyArray<OutboundWebhook>>([]),
        failures: Ref.make<ReadonlyArray<FailureKind>>([]),
        counter: Ref.make(0),
      },
      { concurrency: 1 },
    ),
  );
  const sender = CapturePersonal.pipe(
    Effect.map((c) =>
      WebhookSender.of({
        enabled,
        send: Effect.fn("WebhookSender.send")(function* (message: OutboundWebhook) {
          const next = yield* Ref.modify(c.failures, (q) => [q[0], q.slice(1)]);
          if (next === "rejected") return yield* WebhookRejected.make({ reason: "private ip" });
          if (next === "not_accepted") return yield* WebhookNotAccepted.make({ status: 503 });
          yield* Ref.update(c.sent, EffectArray.append(message));
          return { status: 204, durationMs: 9 };
        }),
      }),
    ),
    Layer.effect(WebhookSender),
  );
  const cipher = Layer.succeed(
    WebhookSecretCipher,
    WebhookSecretCipher.of({
      encrypt: (s) => Effect.succeed(`enc:${s}`),
      decrypt: (ct) => Effect.succeed(Str.slice(4)(ct)),
    }),
  );
  const secrets = CapturePersonal.pipe(
    Effect.map((c) =>
      WebhookSecretGenerator.of({
        generate: Ref.modify(c.counter, (n) => [`psec-${n + 1}`, n + 1]),
      }),
    ),
    Layer.effect(WebhookSecretGenerator),
  );
  return Layer.mergeAll(PersonalWebhooksLive, InboxLive, WorkspaceAlertPreferencesLive).pipe(
    Layer.provideMerge(Layer.mergeAll(sender, cipher, secrets)),
    Layer.provideMerge(state),
  );
};

const run =
  (enabled = true) =>
  <A, E>(
    effect: Effect.Effect<
      A,
      E,
      Env | PushServices | Layer.Success<ReturnType<typeof personalLayer>>
    >,
  ) =>
    effect.pipe(Effect.provide(personalLayer(enabled)), withPush(), scenario);

const sentWebhooks = Effect.flatMap(CapturePersonal, (c) => Ref.get(c.sent));
const failNext = (...kinds: ReadonlyArray<FailureKind>) =>
  Effect.flatMap(CapturePersonal, (c) => Ref.update(c.failures, (q) => [...q, ...kinds]));
const takeStarted = Effect.flatMap(StartedAlertJobs, (ref) => Ref.getAndSet(ref, []));

const lastFanout = Effect.gen(function* () {
  const jobs = yield* takeStarted;
  const fanouts = EffectArray.filter(jobs, (j) => j._tag === "Fanout");
  const last = EffectArray.last(fanouts);
  return yield* Effect.fromOption(last).pipe(Effect.orDie);
});

const apiKeyEvent: AccessEvent = {
  action: "apiKey.create",
  subject: { entity: "ApiKey", id: "key-1", name: "CLI" },
};

describe("PersonalWebhooks (ADR-0016 §4)", () => {
  test("CRUD, user isolation, workspaceFilterIds validation, rotation and early expiry", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* PersonalWebhooks;
        yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00.000Z"));

        const foreignWs = WorkspaceId.make("01900000-0000-7000-8000-00000000ffff");
        const badFilter = yield* failure(
          hooks.create(s.admin, {
            name: "Bad",
            url: "https://me.example/hook",
            workspaceFilterIds: [foreignWs],
            topics: ["workspace.api_key_created"],
          }),
        );
        expect(badFilter._tag).toBe("Invalid");

        const badUrl = yield* failure(
          hooks.create(s.admin, {
            name: "Bad URL",
            url: "http://me.example/hook",
            topics: ["workspace.api_key_created"],
          }),
        );
        expect(badUrl._tag).toBe("Invalid");

        const created = yield* hooks.create(s.admin, {
          name: "My Slack",
          url: "https://me.example/slack",
          workspaceFilterIds: [s.workspaceId],
          topics: ["workspace.api_key_created"],
        });
        expect(created.secret).toBe("psec-1");
        expect(created.webhook.workspaceFilterIds).toEqual([s.workspaceId]);

        // Isolated per user: owner cannot see or mutate admin's personal webhook.
        const ownerHooks = yield* hooks.list(s.owner);
        expect(ownerHooks).toEqual([]);
        const ownerUpdate = yield* failure(
          hooks.update(s.owner, created.webhook.id, { enabled: false }),
        );
        expect(ownerUpdate._tag).toBe("NotFound");
        const ownerRemove = yield* failure(hooks.remove(s.owner, created.webhook.id));
        expect(ownerRemove._tag).toBe("NotFound");

        // Rotate with grace, test sends both secrets, expire clears immediately.
        const rotated = yield* hooks.rotateSecret(s.admin, created.webhook.id);
        expect(rotated.secret).toBe("psec-2");
        expect(rotated.previousSecretExpiresAt).toBe("2026-12-11T10:00:00.000Z");
        yield* hooks.test(s.admin, created.webhook.id);
        const batch1 = yield* sentWebhooks;
        expect(batch1[0]).toMatchObject({ secret: "psec-2", previousSecret: "psec-1" });

        yield* hooks.expirePreviousSecret(s.admin, created.webhook.id);
        yield* hooks.test(s.admin, created.webhook.id);
        const batch2 = yield* sentWebhooks;
        expect(batch2[1]?.previousSecret).toBeUndefined();

        yield* hooks.remove(s.admin, created.webhook.id);
        const remaining = yield* hooks.list(s.admin);
        expect(remaining).toEqual([]);
        const missing = yield* failure(
          hooks.test(s.admin, PersonalWebhookId.make("01900000-0000-7000-8000-000000000099")),
        );
        expect(missing._tag).toBe("NotFound");
      }),
    ));

  test("fanout & dispatch honor quiet hours deferral, personal preferences, workspace overrides and delivery history/redeliver", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const ws = yield* W;
        const inbox = yield* Inbox;
        const hooks = yield* PersonalWebhooks;
        const repo = yield* NotificationsRepo;
        yield* takeStarted;

        const { webhook } = yield* hooks.create(s.admin, {
          name: "Ops Hook",
          url: "https://me.example/ops",
          topics: ["workspace.api_key_created"],
        });

        // Turn on quiet hours 22:00-07:00 Europe/Prague (at 22:30Z = 23:30 Prague).
        yield* inbox.setPreferences(s.admin, {
          timeZone: "Europe/Prague",
          quietHours: { enabled: true, start: "22:00", end: "07:00" },
        });
        yield* TestClock.setTime(Date.parse("2026-12-01T22:30:00.000Z"));

        yield* ws.recordAccessEvent(s.admin, apiKeyEvent);
        const jobs = yield* takeStarted;
        for (const j of jobs) if (j._tag === "Fanout") yield* steps.fanout(j.workspaceId, j.id);
        const eventId = jobs[0]?.id;
        if (eventId === undefined) return yield* Effect.die("expected fanout event");
        const deliveries = yield* repo.deliveriesOfEvent(s.workspaceId, AlertEventId.make(eventId));
        const hookRow = EffectArray.findFirst(
          deliveries,
          (d) => d.target._tag === "PersonalWebhook" && d.target.webhookId === webhook.id,
        );
        if (hookRow._tag !== "Some") return yield* Effect.die("expected personal webhook delivery");
        expect(hookRow.value.status).toBe("deferred");
        expect(hookRow.value.deliverAfter).toBe("2026-12-02T06:00:00.000Z");

        // Deferred quiet-hours row must not appear in delivery history as "failed".
        const pendingPage = yield* hooks.listDeliveries(s.admin, webhook.id);
        expect(pendingPage.items).toEqual([]);

        // Stray claim during quiet hours must NOT send.
        const strayStatus = yield* steps.deliver(s.workspaceId, hookRow.value.id);
        expect(strayStatus).toBe("deferred");
        const beforeRelease = yield* sentWebhooks;
        expect(beforeRelease).toEqual([]);

        // Advance past quiet hours, releaseDeferred -> queued -> deliver -> sent!
        yield* TestClock.setTime(Date.parse("2026-12-02T06:05:00.000Z"));
        const released = yield* steps.releaseDeferred();
        expect(EffectArray.some(released, (r) => r.id === hookRow.value.id)).toBe(true);
        const deliveredStatus = yield* steps.deliver(s.workspaceId, hookRow.value.id);
        expect(deliveredStatus).toBe("sent");
        const afterDelivery = yield* sentWebhooks;
        expect(afterDelivery).toHaveLength(1);
        expect(JSON.parse(afterDelivery[0]?.body ?? "{}")).toMatchObject({
          topic: "workspace.api_key_created",
          workspaceId: s.workspaceId,
        });

        // Delivery history reads from notification_deliveries and redeliver works.
        const page = yield* hooks.listDeliveries(s.admin, webhook.id);
        expect(page.items).toHaveLength(1);
        expect(page.items[0]).toMatchObject({
          id: WebhookDeliveryId.make(hookRow.value.id),
          topic: "workspace.api_key_created",
          status: "delivered",
        });
        const redelivered = yield* hooks.redeliver(
          s.admin,
          webhook.id,
          WebhookDeliveryId.make(hookRow.value.id),
        );
        expect(redelivered.delivery.status).toBe("delivered");
        expect(redelivered.delivery.redeliveredFromId).toBe(
          WebhookDeliveryId.make(hookRow.value.id),
        );
        const afterRedeliver = yield* sentWebhooks;
        expect(afterRedeliver).toHaveLength(2);
      }),
    ));

  test("J3 eligibility skips personal webhook when disabled or member removed (including redeliver)", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const ws = yield* W;
        const hooks = yield* PersonalWebhooks;
        const repo = yield* NotificationsRepo;
        yield* takeStarted;

        const { webhook } = yield* hooks.create(s.admin, {
          name: "J3 Hook",
          url: "https://me.example/j3",
          topics: ["workspace.api_key_created"],
        });

        // 1. Disabling webhook before claim skips delivery.
        yield* ws.recordAccessEvent(s.admin, apiKeyEvent);
        const ev1 = yield* lastFanout;
        yield* steps.fanout(ev1.workspaceId, ev1.id);
        const deliveries1 = yield* repo.deliveriesOfEvent(s.workspaceId, ev1.id);
        const d1 = EffectArray.findFirst(deliveries1, (d) => d.target._tag === "PersonalWebhook");
        if (d1._tag !== "Some") return yield* Effect.die("expected webhook row");
        yield* hooks.update(s.admin, webhook.id, { enabled: false });
        const claim1 = yield* steps.claim(s.workspaceId, d1.value.id);
        expect(claim1).toBe("skipped");
        const sent1 = yield* sentWebhooks;
        expect(sent1).toEqual([]);

        // 1b. Removing the event's topic from the hook before claim also skips delivery.
        yield* hooks.update(s.admin, webhook.id, { enabled: true });
        yield* ws.recordAccessEvent(s.admin, {
          action: "apiKey.create",
          subject: { entity: "ApiKey", id: "key-topic-edit", name: "CLI" },
        });
        const evTopic = yield* lastFanout;
        yield* steps.fanout(evTopic.workspaceId, evTopic.id);
        const deliveriesTopic = yield* repo.deliveriesOfEvent(s.workspaceId, evTopic.id);
        const dTopic = EffectArray.findFirst(
          deliveriesTopic,
          (d) => d.target._tag === "PersonalWebhook",
        );
        if (dTopic._tag !== "Some") return yield* Effect.die("expected webhook row");
        yield* hooks.update(s.admin, webhook.id, { topics: ["document.paid"] });
        const claimTopic = yield* steps.claim(s.workspaceId, dTopic.value.id);
        expect(claimTopic).toBe("skipped");
        yield* hooks.update(s.admin, webhook.id, { topics: ["workspace.api_key_created"] });

        // 2. Re-enable, emit second event, then leave workspace -> J3 skips claim AND redeliver returns NotFound!
        yield* hooks.update(s.admin, webhook.id, { enabled: true });
        yield* ws.recordAccessEvent(s.admin, {
          action: "apiKey.create",
          subject: { entity: "ApiKey", id: "key-2", name: "CLI 2" },
        });
        const ev2 = yield* lastFanout;
        yield* steps.fanout(ev2.workspaceId, ev2.id);
        const deliveries2 = yield* repo.deliveriesOfEvent(s.workspaceId, ev2.id);
        const d2 = EffectArray.findFirst(deliveries2, (d) => d.target._tag === "PersonalWebhook");
        if (d2._tag !== "Some") return yield* Effect.die("expected webhook row 2");
        yield* ws.leave(s.admin);
        const claim2 = yield* steps.claim(s.workspaceId, d2.value.id);
        expect(claim2).toBe("skipped");
        const redeliverErr = yield* failure(
          hooks.redeliver(s.admin, webhook.id, WebhookDeliveryId.make(d2.value.id)),
        );
        expect(redeliverErr._tag).toBe("NotFound");
      }),
    ));

  test("opt-in business topics default OFF for personal webhooks until explicitly enabled; retry vs rejected", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const alerts = yield* Alerts;
        const store = yield* CoreStore;
        const inbox = yield* Inbox;
        const wsPrefs = yield* WorkspaceAlertPreferences;
        const hooks = yield* PersonalWebhooks;
        const repo = yield* NotificationsRepo;
        yield* takeStarted;

        const { webhook } = yield* hooks.create(s.owner, {
          name: "Business Hook",
          url: "https://me.example/biz",
          topics: ["contact.created"],
        });

        // Default: opt-in business topic is OFF across all channels.
        const initialPrefs = yield* inbox.preferences(s.owner);
        const contactWebhookPref = EffectArray.findFirst(
          initialPrefs.preferences,
          (p) => p.topic === "contact.created" && p.channel === "webhook",
        );
        expect(contactWebhookPref._tag === "Some" ? contactWebhookPref.value.enabled : null).toBe(
          false,
        );

        // Emitting contact.created creates NO inbox row and NO webhook delivery by default.
        yield* store.transaction(
          alerts.emit({
            workspaceId: s.workspaceId,
            actorUserId: s.owner.userId,
            resource: { type: "Contact", id: "c-1" },
            dedupeKey: "contact.created:c-1",
            params: {
              topic: "contact.created",
              version: 1,
              contactId: "c-1",
              name: "A",
              ico: null,
            },
          }),
        );
        const ev1 = yield* lastFanout;
        yield* steps.fanout(ev1.workspaceId, ev1.id);
        const noneQueued = yield* repo.deliveriesOfEvent(s.workspaceId, ev1.id);
        expect(noneQueued).toEqual([]);

        // Enable webhook channel via per-Workspace override -> now queues and delivers!
        yield* wsPrefs.set(s.owner, [
          { topic: "contact.created", channel: "webhook", enabled: true },
        ]);
        yield* store.transaction(
          alerts.emit({
            workspaceId: s.workspaceId,
            actorUserId: s.owner.userId,
            resource: { type: "Contact", id: "c-2" },
            dedupeKey: "contact.created:c-2",
            params: {
              topic: "contact.created",
              version: 1,
              contactId: "c-2",
              name: "B",
              ico: null,
            },
          }),
        );
        const ev2 = yield* lastFanout;
        yield* steps.fanout(ev2.workspaceId, ev2.id);
        const deliveries = yield* repo.deliveriesOfEvent(s.workspaceId, ev2.id);
        expect(deliveries).toHaveLength(1);
        const delivery = deliveries[0];
        if (delivery === undefined) return yield* Effect.die("expected delivery");
        expect(delivery.target).toEqual({ _tag: "PersonalWebhook", webhookId: webhook.id });

        // Retry on 503, then succeed.
        yield* failNext("not_accepted");
        const retryErr = yield* failure(steps.deliver(s.workspaceId, delivery.id));
        expect(retryErr._tag).toBe("NotificationRetry");
        const dispatched = yield* steps.dispatch(s.workspaceId, delivery.id);
        expect(dispatched).toBe("sent");

        // Rejected on SSRF -> terminal failed without retry.
        yield* store.transaction(
          alerts.emit({
            workspaceId: s.workspaceId,
            actorUserId: s.owner.userId,
            resource: { type: "Contact", id: "c-3" },
            dedupeKey: "contact.created:c-3",
            params: {
              topic: "contact.created",
              version: 1,
              contactId: "c-3",
              name: "C",
              ico: null,
            },
          }),
        );
        const ev3 = yield* lastFanout;
        yield* steps.fanout(ev3.workspaceId, ev3.id);
        const [d3] = yield* repo.deliveriesOfEvent(s.workspaceId, ev3.id);
        if (d3 === undefined) return yield* Effect.die("expected delivery 3");
        yield* failNext("rejected");
        const rejectedStatus = yield* steps.deliver(s.workspaceId, d3.id);
        expect(rejectedStatus).toBe("failed");
      }),
    ));
});
