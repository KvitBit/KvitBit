import { describe, expect, test } from "bun:test";
import { Forbidden, WebhookDeliveryId } from "@kvitbit/domain/contract";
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
  WebhookSecretGenerator,
  Webhooks,
  WebhooksLive,
  WebhooksRepo,
} from "../../../src/modules/notifications";
import { webhookJob } from "../../../src/runtime";
import { StartedAlertJobs, WebhooksRepoMemory } from "../../../src/testing";
import { member } from "../../helpers/callers";
import { type Env, failure, historyOf, scenario, seed } from "../workspaces/harness";

type FailureKind = "rejected" | "not_accepted" | "network";

class Capture extends Context.Service<
  Capture,
  {
    readonly sent: Ref.Ref<ReadonlyArray<OutboundWebhook>>;
    readonly failures: Ref.Ref<ReadonlyArray<FailureKind>>;
    readonly counter: Ref.Ref<number>;
  }
>()("@kvitbit/core/test/modules/notifications/webhooks-rotation.test/Capture") {}

const makeLayer = (enabled = true) => {
  const state = Layer.effect(
    Capture,
    Effect.all(
      {
        sent: Ref.make<ReadonlyArray<OutboundWebhook>>([]),
        failures: Ref.make<ReadonlyArray<FailureKind>>([]),
        counter: Ref.make(0),
      },
      { concurrency: 1 },
    ),
  );
  const sender = Capture.pipe(
    Effect.map((c) =>
      WebhookSender.of({
        enabled,
        send: Effect.fn("WebhookSender.send")(function* (message: OutboundWebhook) {
          const next = yield* Ref.modify(c.failures, (q) => [q[0], q.slice(1)]);
          if (next === "rejected") {
            return yield* WebhookRejected.make({ reason: "private address", durationMs: 4 });
          }
          if (next === "not_accepted") {
            return yield* WebhookNotAccepted.make({ status: 502, durationMs: 12 });
          }
          if (next === "network") {
            return yield* WebhookNotAccepted.make({ durationMs: 25 });
          }
          yield* Ref.update(c.sent, EffectArray.append(message));
          return { status: 200, durationMs: 18 };
        }),
      }),
    ),
    Layer.effect(WebhookSender),
  );
  const cipher = Layer.succeed(
    WebhookSecretCipher,
    WebhookSecretCipher.of({
      encrypt: (secret) => Effect.succeed(`enc:${secret}`),
      decrypt: (ct) => Effect.succeed(Str.slice(4)(ct)),
    }),
  );
  const secrets = Capture.pipe(
    Effect.map((c) =>
      WebhookSecretGenerator.of({
        generate: Ref.modify(c.counter, (n) => [`sec-${n + 1}`, n + 1]),
      }),
    ),
    Layer.effect(WebhookSecretGenerator),
  );
  return WebhooksLive.pipe(
    Layer.provideMerge(Layer.mergeAll(WebhooksRepoMemory, sender, cipher, secrets)),
    Layer.provideMerge(state),
  );
};

const run =
  (enabled = true) =>
  <A, E>(effect: Effect.Effect<A, E, Env | Layer.Success<ReturnType<typeof makeLayer>>>) =>
    effect.pipe(Effect.provide(makeLayer(enabled)), scenario);

const sent = Effect.flatMap(Capture, (c) => Ref.get(c.sent));
const failNext = (...kinds: ReadonlyArray<FailureKind>) =>
  Effect.flatMap(Capture, (c) => Ref.update(c.failures, (q) => [...q, ...kinds]));

const firstFanout = Effect.gen(function* () {
  const jobs = yield* Effect.flatMap(StartedAlertJobs, Ref.get);
  const job = EffectArray.findFirst(jobs, (j) => j._tag === "Fanout");
  return yield* Effect.fromOption(job).pipe(Effect.orDie);
});

const baseInput = {
  name: "Billing Hook",
  url: "https://hooks.example.com/billing",
  topics: ["member.joined"] as const,
};

describe("Workspace webhooks: rotation, 30-day delivery log, redeliver & scopes (ADR-0016)", () => {
  test("rotateSecret uses 24h grace window by default, signs with both secrets, then drops previous after expiry", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* Webhooks;
        yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00.000Z"));
        const created = yield* hooks.create(s.owner, baseInput);
        expect(created.secret).toBe("sec-1");
        expect(created.webhook.previousSecretExpiresAt).toBeNull();

        const rotated = yield* hooks.rotateSecret(s.owner, created.webhook.id);
        expect(rotated.secret).toBe("sec-2");
        expect(rotated.previousSecretExpiresAt).toBe("2026-12-11T10:00:00.000Z");
        expect(rotated.webhook.previousSecretExpiresAt).toBe("2026-12-11T10:00:00.000Z");

        // During grace window: both active and previous secrets are passed to WebhookSender.
        yield* hooks.test(s.owner, created.webhook.id);
        const [duringGrace] = yield* sent;
        expect(duringGrace?.secret).toBe("sec-2");
        expect(duringGrace?.previousSecret).toBe("sec-1");

        // After grace window expires: only active secret signs.
        yield* TestClock.setTime(Date.parse("2026-12-11T10:00:01.000Z"));
        yield* hooks.test(s.owner, created.webhook.id);
        const allSent = yield* sent;
        const afterExpiry = allSent[1];
        expect(afterExpiry?.secret).toBe("sec-2");
        expect(afterExpiry?.previousSecret).toBeUndefined();

        // Audit entries never expose secrets.
        const entries = yield* historyOf({ entity: "Webhook", id: created.webhook.id })(
          s.workspaceId,
        );
        const text = JSON.stringify(entries);
        expect(text).not.toContain("sec-1");
        expect(text).not.toContain("sec-2");
        expect(EffectArray.some(entries, (e) => e.action === "webhook.rotate_secret")).toBe(true);
      }),
    ));

  test("rotateSecret with gracePeriodSeconds=0 cuts over immediately; expirePreviousSecret clears early; bad bounds fail Invalid", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* Webhooks;
        yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00.000Z"));
        const { webhook } = yield* hooks.create(s.owner, baseInput);

        const neg = yield* failure(
          hooks.rotateSecret(s.owner, webhook.id, { gracePeriodSeconds: -1 }),
        );
        expect(neg._tag).toBe("Invalid");
        const tooLong = yield* failure(
          hooks.rotateSecret(s.owner, webhook.id, { gracePeriodSeconds: 604_801 }),
        );
        expect(tooLong._tag).toBe("Invalid");

        // Immediate cutover (0s).
        const immediate = yield* hooks.rotateSecret(s.owner, webhook.id, { gracePeriodSeconds: 0 });
        expect(immediate.secret).toBe("sec-2");
        expect(immediate.previousSecretExpiresAt).toBeNull();
        yield* hooks.test(s.owner, webhook.id);
        const firstBatch = yield* sent;
        expect(firstBatch[0]?.previousSecret).toBeUndefined();

        // Rotate with 1h grace, then expire early.
        const withGrace = yield* hooks.rotateSecret(s.owner, webhook.id, {
          gracePeriodSeconds: 3600,
        });
        expect(withGrace.previousSecretExpiresAt).toBe("2026-12-10T11:00:00.000Z");
        const expired = yield* hooks.expirePreviousSecret(s.owner, webhook.id);
        expect(expired.previousSecretExpiresAt).toBeNull();
        yield* hooks.test(s.owner, webhook.id);
        const secondBatch = yield* sent;
        const last = secondBatch[1];
        expect(last?.secret).toBe("sec-3");
        expect(last?.previousSecret).toBeUndefined();

        const entries = yield* historyOf({ entity: "Webhook", id: webhook.id })(s.workspaceId);
        expect(
          EffectArray.some(entries, (e) => e.action === "webhook.expire_previous_secret"),
        ).toBe(true);
      }),
    ));

  test("30-day delivery log records deliver attempts & test pings, paginates newest first, and redeliver appends a linked row", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* Webhooks;
        const event = yield* firstFanout;
        yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00.000Z"));
        const { webhook } = yield* hooks.create(s.owner, baseInput);

        // Attempt 1 fails (502 -> Retry)
        yield* failNext("not_accepted");
        const retry = yield* failure(
          webhookJob.deliver(event.workspaceId, event.id, webhook.id, 1),
        );
        expect(retry._tag).toBe("WebhookRetry");

        // Attempt 2 succeeds
        yield* TestClock.setTime(Date.parse("2026-12-10T10:01:00.000Z"));
        const ok = yield* webhookJob.deliver(event.workspaceId, event.id, webhook.id, 2);
        expect(ok).toBe("delivered");

        // Test ping at 10:02
        yield* TestClock.setTime(Date.parse("2026-12-10T10:02:00.000Z"));
        yield* hooks.test(s.owner, webhook.id);

        // List deliveries newest first, paginated.
        const page1 = yield* hooks.listDeliveries(s.owner, webhook.id, { limit: 2 });
        expect(page1.items).toHaveLength(2);
        expect(page1.items[0]).toMatchObject({
          topic: "webhook.test",
          status: "delivered",
          httpStatus: 200,
          attempt: 1,
          durationMs: 18,
          redeliveredFromId: null,
        });
        expect(page1.items[1]).toMatchObject({
          eventId: event.id,
          topic: "member.joined",
          status: "delivered",
          httpStatus: 200,
          attempt: 2,
          durationMs: 18,
        });
        expect(page1.nextCursor).not.toBeNull();

        const page2 = yield* hooks.listDeliveries(s.owner, webhook.id, {
          limit: 2,
          cursor: page1.nextCursor,
        });
        expect(page2.items).toHaveLength(1);
        expect(page2.nextCursor).toBeNull();
        const failedRow = page2.items[0];
        expect(failedRow).toMatchObject({
          eventId: event.id,
          topic: "member.joined",
          status: "failed",
          httpStatus: 502,
          attempt: 1,
          durationMs: 12,
          error: "http_502",
          deliveredAt: null,
        });

        // Redeliver the failed delivery after rotating secret (verifies dynamic grace secret & new row).
        yield* TestClock.setTime(Date.parse("2026-12-10T10:05:00.000Z"));
        yield* hooks.rotateSecret(s.owner, webhook.id);
        if (failedRow === undefined) return yield* Effect.die("expected failed row");
        const redelivered = yield* hooks.redeliver(s.owner, webhook.id, failedRow.id);
        expect(redelivered.delivery).toMatchObject({
          eventId: event.id,
          topic: "member.joined",
          status: "delivered",
          httpStatus: 200,
          redeliveredFromId: failedRow.id,
        });
        expect(redelivered.delivery.id).not.toBe(failedRow.id);
        const sentList = yield* sent;
        const lastSent = EffectArray.last(sentList);
        expect(lastSent._tag === "Some" ? lastSent.value.secret : "").toBe("sec-2");
        expect(lastSent._tag === "Some" ? lastSent.value.previousSecret : "").toBe("sec-1");

        // Original row untouched, total 4 delivery rows.
        const all = yield* hooks.listDeliveries(s.owner, webhook.id);
        expect(all.items).toHaveLength(4);
        expect(all.items[3]?.status).toBe("failed");

        // Missing delivery id -> NotFound.
        const missing = WebhookDeliveryId.make("01900000-0000-7000-8000-0000000000ee");
        const missingErr = yield* failure(hooks.redeliver(s.owner, webhook.id, missing));
        expect(missingErr._tag).toBe("NotFound");

        // SSRF rejection on redeliver records a new rejected row without mutating original history.
        yield* failNext("rejected");
        const rejectedRedeliver = yield* hooks.redeliver(s.owner, webhook.id, failedRow.id);
        expect(rejectedRedeliver.delivery).toMatchObject({
          eventId: event.id,
          topic: "member.joined",
          status: "rejected",
          httpStatus: null,
          durationMs: 4,
          error: "rejected: private address",
          redeliveredFromId: failedRow.id,
          deliveredAt: null,
        });
        const afterReject = yield* hooks.listDeliveries(s.owner, webhook.id);
        expect(afterReject.items).toHaveLength(5);
        expect(afterReject.items[4]).toEqual(failedRow);
      }),
    ));

  test("redeliver checks WebhookSender.enabled and records a linked disabled row without sending", () =>
    run(false)(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* Webhooks;
        const repo = yield* WebhooksRepo;
        yield* TestClock.setTime(Date.parse("2026-12-10T10:00:00.000Z"));
        const { webhook } = yield* hooks.create(s.owner, baseInput);
        const origId = WebhookDeliveryId.make("01900000-0000-7000-8000-0000000000dd");
        const orig = yield* repo.insertDelivery({
          id: origId,
          workspaceId: s.workspaceId,
          webhookId: webhook.id,
          alertEventId: null,
          eventId: "01900000-0000-7000-8000-0000000000dc",
          topic: "member.joined",
          status: "failed",
          httpStatus: 502,
          attempt: 1,
          durationMs: 12,
          payloadJson: { id: "01900000-0000-7000-8000-0000000000dc", topic: "member.joined" },
          error: "http_502",
          redeliveredFromId: null,
          deliveredAt: null,
          createdAt: "2026-12-10T10:00:00.000Z",
        });

        yield* TestClock.setTime(Date.parse("2026-12-10T10:05:00.000Z"));
        const redelivered = yield* hooks.redeliver(s.owner, webhook.id, orig.id);
        expect(redelivered.delivery).toMatchObject({
          eventId: orig.eventId,
          topic: "member.joined",
          status: "failed",
          httpStatus: null,
          durationMs: null,
          error: "disabled",
          redeliveredFromId: orig.id,
          deliveredAt: null,
        });
        const sentRows = yield* sent;
        expect(sentRows).toHaveLength(0);
      }),
    ));

  test("scoped API/MCP tokens use webhooks:read vs webhooks:write (no longer session-only)", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* Webhooks;
        const readToken = member("admin", {
          workspaceId: s.workspaceId,
          scopes: ["webhooks:read"],
        });
        const writeToken = member("admin", {
          workspaceId: s.workspaceId,
          scopes: ["webhooks:write"],
        });

        // Write token can create, rotate, list, and list deliveries.
        const { webhook } = yield* hooks.create(writeToken, baseInput);
        const listed = yield* hooks.list(readToken);
        expect(listed).toHaveLength(1);
        const deliveries = yield* hooks.listDeliveries(readToken, webhook.id);
        expect(deliveries.items).toEqual([]);

        // Read-only token is forbidden on mutations.
        const createErr = yield* failure(hooks.create(readToken, baseInput));
        expect(createErr).toEqual(Forbidden.make({ action: "webhook.manage" }));
        const rotateErr = yield* failure(hooks.rotateSecret(readToken, webhook.id));
        expect(rotateErr).toEqual(Forbidden.make({ action: "webhook.manage" }));
        const expireErr = yield* failure(hooks.expirePreviousSecret(readToken, webhook.id));
        expect(expireErr).toEqual(Forbidden.make({ action: "webhook.manage" }));
        const testErr = yield* failure(hooks.test(readToken, webhook.id));
        expect(testErr).toEqual(Forbidden.make({ action: "webhook.manage" }));

        // Member with webhooks:read still forbidden (owner/admin only).
        const memberToken = member("member", {
          workspaceId: s.workspaceId,
          scopes: ["webhooks:read", "webhooks:write"],
        });
        const memberErr = yield* failure(hooks.list(memberToken));
        expect(memberErr).toEqual(Forbidden.make({ action: "webhook.read" }));
      }),
    ));
});
