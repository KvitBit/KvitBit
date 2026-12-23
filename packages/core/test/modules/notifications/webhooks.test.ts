import { describe, expect, test } from "bun:test";
import { AlertEventId, Forbidden, Unavailable, WebhookId } from "@kvitbit/domain/contract";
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
import { NotificationsRepo } from "../../../src/modules/notifications/repo";
import { isHttpsUrl } from "../../../src/modules/notifications/webhooks-live";
import { webhookJob } from "../../../src/runtime";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { StartedAlertJobs, WebhooksRepoMemory } from "../../../src/testing";
import { type Env, failure, historyOf, scenario, seed } from "../workspaces/harness";

type Failure = "rejected" | "not_accepted" | "network";

class CaptureWebhooks extends Context.Service<
  CaptureWebhooks,
  {
    readonly sent: Ref.Ref<ReadonlyArray<OutboundWebhook>>;
    readonly failures: Ref.Ref<ReadonlyArray<Failure>>;
  }
>()("@kvitbit/core/test/modules/notifications/webhooks.test/CaptureWebhooks") {}

const fail = (kind: Failure | undefined) => {
  if (kind === "rejected") return Effect.fail(WebhookRejected.make({ reason: "private address" }));
  if (kind === "not_accepted") return Effect.fail(WebhookNotAccepted.make({ status: 503 }));
  if (kind === "network") return Effect.fail(WebhookNotAccepted.make({}));
  return null;
};

const fakes = (enabled: boolean, keyless = false) => {
  const capture = Layer.effect(
    CaptureWebhooks,
    Effect.all(
      {
        sent: Ref.make<ReadonlyArray<OutboundWebhook>>([]),
        failures: Ref.make<ReadonlyArray<Failure>>([]),
      },
      { concurrency: 1 },
    ),
  );
  const sender = CaptureWebhooks.pipe(
    Effect.map((c) =>
      WebhookSender.of({
        enabled,
        send: Effect.fn("WebhookSender.send")(function* (message: OutboundWebhook) {
          const next = yield* Ref.modify(c.failures, (q) => [q[0], q.slice(1)]);
          const failed = fail(next);
          if (failed !== null) return yield* failed;
          yield* Ref.update(c.sent, EffectArray.append(message));
          return { status: 204 };
        }),
      }),
    ),
    Layer.effect(WebhookSender),
    Layer.provideMerge(capture),
  );
  const cipher = Layer.succeed(
    WebhookSecretCipher,
    WebhookSecretCipher.of({
      encrypt: (secret) =>
        keyless ? Effect.die(new Error("not configured")) : Effect.succeed(`enc:${secret}`),
      decrypt: (ciphertext) => Effect.succeed(Str.slice(4)(ciphertext)),
    }),
  );
  const secrets = Layer.succeed(
    WebhookSecretGenerator,
    WebhookSecretGenerator.of({ generate: Effect.succeed("s3cret") }),
  );
  return WebhooksLive.pipe(
    Layer.provideMerge(Layer.mergeAll(WebhooksRepoMemory, sender, cipher, secrets)),
  );
};

type Services =
  | WebhookSecretGenerator
  | Webhooks
  | WebhooksRepo
  | WebhookSender
  | WebhookSecretCipher
  | CaptureWebhooks;

const run =
  (enabled = true, keyless = false) =>
  <A, E>(effect: Effect.Effect<A, E, Env | Services>) =>
    effect.pipe(Effect.provide(fakes(enabled, keyless)), scenario);

const H = Effect.service(Webhooks);
const failNext = (...kinds: ReadonlyArray<Failure>) =>
  Effect.flatMap(CaptureWebhooks, (c) => Ref.update(c.failures, (q) => [...q, ...kinds]));
const sent = Effect.flatMap(CaptureWebhooks, (c) => Ref.get(c.sent));

const input = {
  name: "Ops",
  url: "https://hooks.example.com/k",
  topics: ["member.joined"] as const,
};

/** The first started fan-out (member.joined from seeding). */
const firstEvent = Effect.gen(function* () {
  const jobs = yield* Effect.flatMap(StartedAlertJobs, Ref.get);
  const job = EffectArray.findFirst(jobs, (j) => j._tag === "Fanout");
  return yield* Effect.fromOption(job).pipe(Effect.orDie);
});

describe("Webhooks", () => {
  test("isHttpsUrl accepts only https with a host", () => {
    expect(isHttpsUrl("https://a.example/x")).toBe(true);
    expect(isHttpsUrl("http://a.example/x")).toBe(false);
    expect(isHttpsUrl("not a url")).toBe(false);
  });

  test("owner creates, the secret is returned once and audited without it", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* H;
        const created = yield* hooks.create(s.owner, input);
        expect(created.secret).toBe("s3cret");
        expect(created.webhook).toMatchObject({ name: "Ops", enabled: true, lastError: null });
        const repo = yield* WebhooksRepo;
        const rows = yield* repo.list(s.workspaceId);
        expect(rows[0]?.secretCiphertext).toBe("enc:s3cret");
        const listed = yield* hooks.list(s.admin);
        expect(JSON.stringify(listed)).not.toContain("s3cret");
        const entries = yield* historyOf({
          entity: "Webhook",
          id: created.webhook.id,
        })(s.workspaceId);
        const audit = EffectArray.filter(entries, (e) => Str.startsWith("webhook.")(e.action));
        expect(EffectArray.map(audit, (e) => e.action)).toEqual(["webhook.create"]);
        expect(JSON.stringify(audit)).not.toContain("s3cret");
      }),
    ));

  test("members and accountants are forbidden; http urls are Invalid", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* H;
        expect((yield* failure(hooks.list(s.member)))._tag).toBe("Forbidden");
        expect((yield* failure(hooks.create(s.accountant, input)))._tag).toBe("Forbidden");
        const bad = yield* failure(hooks.create(s.owner, { ...input, url: "http://x.example" }));
        expect(bad._tag).toBe("Invalid");
      }),
    ));

  test("update, test and remove are audited; missing ids are NotFound", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* H;
        const { webhook } = yield* hooks.create(s.owner, input);
        const updated = yield* hooks.update(s.admin, webhook.id, { name: "Ops 2", enabled: false });
        expect(updated).toMatchObject({ name: "Ops 2", enabled: false });
        const bad = yield* failure(hooks.update(s.admin, webhook.id, { url: "ftp://x" }));
        expect(bad._tag).toBe("Invalid");
        const tested = yield* hooks.test(s.owner, webhook.id);
        expect(tested).toEqual({ delivered: true, status: 204, error: null });
        const [message] = yield* sent;
        expect(message?.secret).toBe("s3cret");
        expect(message?.body).toContain("webhook.test");
        yield* failNext("not_accepted");
        const refused = yield* hooks.test(s.owner, webhook.id);
        expect(refused).toEqual({ delivered: false, status: 503, error: "http_503" });
        const after = yield* hooks.list(s.owner);
        expect(after[0]?.lastError).toBe("http_503");
        yield* hooks.remove(s.owner, webhook.id);
        const missing = yield* failure(hooks.remove(s.owner, webhook.id));
        expect(missing._tag).toBe("NotFound");
        const gone = WebhookId.make("01900000-0000-7000-8000-0000000000ff");
        expect((yield* failure(hooks.test(s.owner, gone)))._tag).toBe("NotFound");
        expect((yield* failure(hooks.update(s.owner, gone, {})))._tag).toBe("NotFound");
        const entries = yield* historyOf({ entity: "Webhook", id: webhook.id })(s.workspaceId);
        const actions = EffectArray.filter(
          EffectArray.map(entries, (e) => e.action),
          Str.startsWith("webhook."),
        );
        expect(actions).toEqual([
          "webhook.create",
          "webhook.update",
          "webhook.test",
          "webhook.test",
          "webhook.delete",
        ]);
        expect(JSON.stringify(entries)).not.toContain("s3cret");
      }),
    ));

  test("target lookup distinguishes missing events and store outages from empty subscriptions", () =>
    run()(
      Effect.gen(function* () {
        const { workspaceId } = yield* seed();
        const missing = AlertEventId.make("01960000-0000-7000-8000-000000000003");
        expect((yield* failure(webhookJob.targets(workspaceId, missing)))._tag).toBe("NotFound");
        const event = yield* firstEvent;
        const repo = yield* NotificationsRepo;
        const outage = StoreUnavailable.make({});
        const lookup = webhookJob.targets(workspaceId, event.id).pipe(
          Effect.provideService(NotificationsRepo, {
            ...repo,
            lockEvent: () => Effect.fail(outage),
          }),
        );
        const error = yield* failure(lookup);
        expect(error).toEqual(outage);
        const messages = yield* sent;
        expect(messages).toEqual([]);
      }),
    ));

  test("dispatch: matching enabled webhooks, signed body, retry vs rejected", () =>
    run()(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* H;
        const event = yield* firstEvent;
        const a = yield* hooks.create(s.owner, input);
        yield* hooks.create(s.owner, { ...input, topics: ["workspace.api_key_created"] });
        const off = yield* hooks.create(s.owner, input);
        yield* hooks.update(s.owner, off.webhook.id, { enabled: false });
        const targets = yield* webhookJob.targets(event.workspaceId, event.id);
        expect(targets).toEqual([a.webhook.id]);
        const r1 = yield* webhookJob.deliver(event.workspaceId, event.id, a.webhook.id);
        expect(r1).toBe("delivered");
        const [message] = yield* sent;
        expect(message?.eventId).toBe(event.id);
        expect(JSON.parse(message?.body ?? "{}")).toMatchObject({
          eventId: event.id,
          workspaceId: s.workspaceId,
          topic: "member.joined",
        });
        yield* failNext("network");
        const retry = yield* failure(webhookJob.deliver(event.workspaceId, event.id, a.webhook.id));
        expect(retry).toMatchObject({ _tag: "WebhookRetry", error: "network_error" });
        yield* failNext("rejected");
        const r2 = yield* webhookJob.deliver(event.workspaceId, event.id, a.webhook.id);
        expect(r2).toBe("rejected");
        const [row] = yield* hooks.list(s.owner);
        expect(row?.lastError).toBe("rejected: private address");
        expect(row?.lastDeliveredAt).not.toBeNull();
        const r3 = yield* webhookJob.deliver(event.workspaceId, event.id, off.webhook.id);
        expect(r3).toBe("skipped");
      }),
    ));

  test("without a configured cipher, create is Invalid instead of a defect", () =>
    run(
      false,
      true,
    )(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* H;
        const err = yield* failure(hooks.create(s.owner, input));
        expect(err._tag).toBe("Invalid");
        const listed = yield* hooks.list(s.owner);
        expect(listed).toEqual([]);
      }),
    ));

  test("with the sender disabled nothing is sent", () =>
    run(false)(
      Effect.gen(function* () {
        const s = yield* seed();
        const hooks = yield* H;
        const event = yield* firstEvent;
        const { webhook } = yield* hooks.create(s.owner, input);
        const r4 = yield* webhookJob.targets(event.workspaceId, event.id);
        expect(r4).toEqual([]);
        const r5 = yield* webhookJob.deliver(event.workspaceId, event.id, webhook.id);
        expect(r5).toBe("skipped");
        const tested = yield* hooks.test(s.owner, webhook.id);
        expect(tested).toEqual({ delivered: false, status: null, error: "disabled" });
        const r6 = yield* sent;
        expect(r6).toEqual([]);
      }),
    ));
});

test("webhook updates audit changed fields and omit unchanged topics and secrets", () =>
  run()(
    Effect.gen(function* () {
      const { owner, workspaceId } = yield* seed();
      const hooks = yield* H;
      const { webhook } = yield* hooks.create(owner, input);
      yield* hooks.update(owner, webhook.id, {
        name: "Support",
        enabled: false,
        topics: [...input.topics],
      });
      const entries = yield* historyOf({ entity: "Webhook", id: webhook.id })(workspaceId);
      const updates = EffectArray.filter(entries, (e) => e.action === "webhook.update");
      expect(EffectArray.map(updates, (e) => e.changes)).toEqual([
        [
          { path: "webhook.id", before: null, after: webhook.id },
          { path: "webhook.name", before: input.name, after: "Support" },
          { path: "webhook.enabled", before: true, after: false },
        ],
      ]);
    }),
  ));

test("webhooks list oldest first even when inserted out of order", () =>
  run()(
    Effect.gen(function* () {
      const { owner } = yield* seed();
      const hooks = yield* H;
      yield* TestClock.setTime(Date.parse("2026-12-03T08:00:00Z"));
      const newer = yield* hooks.create(owner, input);
      yield* TestClock.setTime(Date.parse("2026-12-02T08:00:00Z"));
      const older = yield* hooks.create(owner, {
        ...input,
        name: "Support",
        url: "https://hooks.example.com/support",
      });
      const rows = yield* hooks.list(owner);
      expect(rows).toEqual([older.webhook, newer.webhook]);
    }),
  ));

test("a member cannot edit, test or remove a webhook", () =>
  run()(
    Effect.gen(function* () {
      const { owner, member } = yield* seed();
      const hooks = yield* H;
      const { webhook } = yield* hooks.create(owner, input);
      const errors = [
        yield* failure(hooks.update(member, webhook.id, { enabled: false })),
        yield* failure(hooks.test(member, webhook.id)),
        yield* failure(hooks.remove(member, webhook.id)),
      ];
      for (const error of errors)
        expect(error).toEqual(Forbidden.make({ action: "webhook.manage" }));
      const messages = yield* sent;
      expect(messages).toEqual([]);
      const rows = yield* hooks.list(owner);
      expect(rows).toEqual([webhook]);
    }),
  ));

const offline = () => Effect.fail(StoreUnavailable.make({}));

test("webhook repository failures surface as database outages without sending a test event", () =>
  run()(
    Effect.gen(function* () {
      const { owner } = yield* seed();
      const live = yield* H;
      const { webhook } = yield* live.create(owner, input);
      const repo = yield* WebhooksRepo;
      const hooks = yield* H.pipe(
        Effect.provide(WebhooksLive.pipe(Layer.fresh)),
        Effect.provideService(WebhooksRepo, {
          ...repo,
          list: offline,
          insert: offline,
          find: offline,
        }),
      );
      const errors = [
        yield* failure(hooks.list(owner)),
        yield* failure(hooks.create(owner, input)),
        yield* failure(hooks.update(owner, webhook.id, { enabled: false })),
        yield* failure(hooks.test(owner, webhook.id)),
        yield* failure(hooks.remove(owner, webhook.id)),
      ];
      for (const error of errors)
        expect(error).toEqual(Unavailable.make({ dependency: "database" }));
      const messages = yield* sent;
      expect(messages).toEqual([]);
      const rows = yield* live.list(owner);
      expect(rows).toEqual([webhook]);
    }),
  ));

test("a failed audit append prevents webhook creation from reporting success", () =>
  run()(
    Effect.gen(function* () {
      const { owner } = yield* seed();
      const store = yield* CoreStore;
      const hooks = yield* H.pipe(
        Effect.provide(WebhooksLive.pipe(Layer.fresh)),
        Effect.provideService(CoreStore, { ...store, audit: { ...store.audit, append: offline } }),
      );
      const error = yield* failure(hooks.create(owner, input));
      expect(error).toEqual(Unavailable.make({ dependency: "database" }));
    }),
  ));
