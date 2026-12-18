import { describe, expect, test } from "bun:test";
import { type AccessEvent, AlertTopic, LOCALES, PushDeviceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { StartedAlertJobs } from "../../../src/modules/notifications";
import { PushDevicesRepo } from "../../../src/modules/notifications/devices-repo";
import { renderPush } from "../../../src/modules/notifications/render";
import { NotificationsRepo } from "../../../src/modules/notifications/repo";
import * as steps from "../../../src/modules/notifications/steps";
import { StoreUnavailable } from "../../../src/store/CoreStore";
import type { Env } from "../workspaces/harness";
import { as, scenario, seed, W } from "../workspaces/harness";
import { CapturePush, type PushServices, registerDevice, withPush } from "./push-fakes";

const run = <A, E>(effect: Effect.Effect<A, E, Env | PushServices>, enabled = true) =>
  scenario(effect.pipe(withPush(enabled)));

const apiKey: AccessEvent = {
  action: "apiKey.create",
  subject: { entity: "ApiKey", id: "key-1", name: "Secret CI key" },
};

const PHONE = PushDeviceId.make("0190a000-0000-7000-8000-0000000000a1");
const TABLET = PushDeviceId.make("0190a000-0000-7000-8000-0000000000a2");

/** Seeds, drops seeding alerts, registers devices for the admin, emits one api-key alert. */
const setup = Effect.gen(function* () {
  const ws = yield* W;
  const s = yield* seed();
  yield* registerDevice({ userId: s.admin.userId, id: PHONE, token: "tok-phone" });
  yield* registerDevice({ userId: s.admin.userId, id: TABLET, token: "tok-tablet" });
  const jobs = yield* StartedAlertJobs;
  yield* Ref.set(jobs, []);
  yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey));
  for (const job of yield* Ref.getAndSet(jobs, []))
    if (job._tag === "Fanout") yield* steps.fanout(job.workspaceId, job.id);
  const started = yield* Ref.get(jobs);
  const deliveries = EffectArray.filter(started, (j) => j._tag === "Dispatch");
  const repo = yield* NotificationsRepo;
  const rows = yield* Effect.forEach(deliveries, (d) => repo.getDelivery(d.workspaceId, d.id), {
    concurrency: 1,
  });
  return {
    s,
    rows,
    push: EffectArray.filter(rows, (r) => r.target._tag === "PushDevice"),
  };
});

const deviceIdOf = (r: {
  readonly target:
    | { readonly _tag: "Email"; readonly address: string }
    | { readonly _tag: "PushDevice"; readonly deviceId: PushDeviceId };
}): PushDeviceId => (r.target._tag === "PushDevice" ? r.target.deviceId : PushDeviceId.make(""));

describe("Member Alert push (ADR-0010)", () => {
  test("fan-out queues one push row per active device of the recipient", async () => {
    await run(
      Effect.gen(function* () {
        const { push, rows } = yield* setup;
        expect(EffectArray.map(push, deviceIdOf).sort()).toEqual([PHONE, TABLET]);
        for (const r of push)
          expect(r.idempotencyKey).toBe(`notification:${r.notificationId}:push:${deviceIdOf(r)}`);
        expect(EffectArray.filter(rows, (r) => r.target._tag === "Email")).toHaveLength(2);
      }),
    );
  });

  test("no push rows when the sender is disabled", async () => {
    await run(
      Effect.gen(function* () {
        const { push, rows } = yield* setup;
        expect(push).toEqual([]);
        expect(rows).toHaveLength(2);
      }),
      false,
    );
  });

  test("no push rows when the recipient turned push off", async () => {
    await run(
      Effect.gen(function* () {
        const ws = yield* W;
        const s = yield* seed();
        yield* registerDevice({ userId: s.admin.userId, id: PHONE, token: "tok-phone" });
        const repo = yield* NotificationsRepo;
        yield* repo.setPreference({
          userId: s.admin.userId,
          topic: "workspace.api_key_created",
          channel: "push",
          enabled: false,
          digestMode: "instant",
        });
        const jobs = yield* StartedAlertJobs;
        yield* Ref.set(jobs, []);
        yield* as(s.admin)(ws.recordAccessEvent(s.admin, apiKey));
        for (const job of yield* Ref.getAndSet(jobs, []))
          if (job._tag === "Fanout") yield* steps.fanout(job.workspaceId, job.id);
        const started = yield* Ref.get(jobs);
        const rows = yield* Effect.forEach(
          started,
          (d) => (d._tag === "Dispatch" ? repo.getDelivery(d.workspaceId, d.id) : Effect.die(d)),
          { concurrency: 1 },
        );
        expect(EffectArray.filter(rows, (r) => r.target._tag === "PushDevice")).toEqual([]);
      }),
    );
  });

  test("dispatch sends a PII-free payload with the decrypted token", async () => {
    await run(
      Effect.gen(function* () {
        const { push } = yield* setup;
        const outcomes = yield* Effect.forEach(push, (r) => steps.deliver(r.workspaceId, r.id), {
          concurrency: 1,
        });
        expect(outcomes).toEqual(["sent", "sent"]);
        const sent = yield* CapturePush.sent;
        expect(EffectArray.map(sent, (p) => p.message.token).sort()).toEqual([
          "tok-phone",
          "tok-tablet",
        ]);
        const first = sent[0];
        if (first === undefined) return yield* Effect.die("no push");
        expect(first.message.data).toEqual({
          notificationId: first.message.data.notificationId,
          resourceType: "ApiKey",
          resourceId: "key-1",
        });
        expect(JSON.stringify(first.message)).not.toContain("Secret CI key");
        expect(first.message.body).toBe("Byl vytvořen nový API klíč.");
      }),
    );
  });

  test("J3: a revoked device is skipped at claim", async () => {
    await run(
      Effect.gen(function* () {
        const { push } = yield* setup;
        const devices = yield* PushDevicesRepo;
        yield* devices.revoke(PHONE, "2026-01-02T00:00:00.000Z");
        const outcomes = yield* Effect.forEach(push, (r) => steps.claim(r.workspaceId, r.id), {
          concurrency: 1,
        });
        const byDevice = EffectArray.map(push, (r, i) => `${deviceIdOf(r)}=${outcomes[i]}`);
        expect(byDevice.sort()).toEqual([`${PHONE}=skipped`, `${TABLET}=sending`]);
      }),
    );
  });

  test("an invalid token revokes the device and fails without retry", async () => {
    await run(
      Effect.gen(function* () {
        const { push, s } = yield* setup;
        const row = push[0];
        if (row === undefined) return yield* Effect.die("no push row");
        yield* CapturePush.failNext("invalid");
        const status = yield* steps.deliver(row.workspaceId, row.id);
        expect(status).toBe("failed");
        const repo = yield* NotificationsRepo;
        const stored = yield* repo.getDelivery(row.workspaceId, row.id);
        expect(stored.lastError).toBe("token_invalid");
        const devices = yield* PushDevicesRepo;
        const device = yield* devices.findOwn(s.admin.userId, deviceIdOf(row));
        expect(Option.map(device, (d) => d.revokedAt !== null)).toEqual(Option.some(true));
      }),
    );
  });

  test("a token that no longer decrypts revokes the device and fails without retry", async () => {
    await run(
      Effect.gen(function* () {
        const { push, s } = yield* setup;
        const row = push[0];
        if (row === undefined) return yield* Effect.die("no push row");
        const devices = yield* PushDevicesRepo;
        const deviceId = deviceIdOf(row);
        const before = yield* devices.findOwn(s.admin.userId, deviceId);
        if (Option.isNone(before)) return yield* Effect.die("no device");
        yield* devices.upsert({ ...before.value, tokenCiphertext: "rotated-key:payload" });
        const status = yield* steps.deliver(row.workspaceId, row.id);
        expect(status).toBe("failed");
        const stored = yield* (yield* NotificationsRepo).getDelivery(row.workspaceId, row.id);
        expect(stored.lastError).toBe("token_undecryptable");
        const after = yield* devices.findOwn(s.admin.userId, deviceId);
        expect(Option.map(after, (d) => d.revokedAt !== null)).toEqual(Option.some(true));
        const sent = yield* CapturePush.sent;
        expect(sent).toEqual([]);
      }),
    );
  });

  test("a not-accepted push retries", async () => {
    await run(
      Effect.gen(function* () {
        const { push } = yield* setup;
        const row = push[0];
        if (row === undefined) return yield* Effect.die("no push row");
        yield* CapturePush.failNext("not_accepted");
        const failure = yield* steps.deliver(row.workspaceId, row.id).pipe(Effect.flip);
        expect(failure).toEqual(
          steps.NotificationRetry.make({ deliveryId: row.id, cause: "not_accepted" }),
        );
        const retried = yield* steps.dispatch(row.workspaceId, row.id);
        expect(retried).toBe("sent");
      }),
    );
  });

  test("renderPush never reads params, covers every AlertTopic exhaustively, and localizes by severity", () => {
    expect(
      renderPush({ topic: "document.delivery_failed", severity: "warning", locale: "cs" }),
    ).toEqual({ title: "Kvitbit: vyžaduje pozornost", body: "Doklad se nepodařilo odeslat." });
    expect(
      renderPush({ topic: "bank_mail_feed.failed", severity: "warning", locale: "en" }),
    ).toEqual({
      title: "Kvitbit: needs attention",
      body: "An inbound bank email needs attention.",
    });
    for (const topic of AlertTopic.literals) {
      for (const locale of LOCALES) {
        const rendered = renderPush({ topic, severity: "info", locale });
        expect(rendered.title.length).toBeGreaterThan(0);
        expect(rendered.body.length).toBeGreaterThan(0);
      }
    }
    expect(renderPush({ topic: "future.topic", severity: "info", locale: "en" })).toEqual({
      title: "Kvitbit",
      body: "New alert in Kvitbit.",
    });
  });
});

test("device lookup outages block both push claim and dispatch without sending", () =>
  run(
    Effect.gen(function* () {
      const { push } = yield* setup;
      const [row] = push;
      if (row === undefined) return yield* Effect.die("no push row");
      const { workspaceId, id } = row;
      const devices = yield* PushDevicesRepo;
      const outage = StoreUnavailable.make({});
      const offline = Effect.provideService(PushDevicesRepo, {
        ...devices,
        findOwn: () => Effect.fail(outage),
      });
      const claim = yield* steps.claim(workspaceId, id).pipe(offline, Effect.flip);
      expect(claim).toEqual(outage);
      yield* steps.claim(workspaceId, id);
      const dispatch = yield* steps.dispatch(workspaceId, id).pipe(offline, Effect.flip);
      expect(dispatch).toEqual(outage);
      const repo = yield* NotificationsRepo;
      const pending = yield* repo.getDelivery(workspaceId, id);
      expect(pending).toMatchObject({ status: "sending", attempts: 0 });
      const messages = yield* CapturePush.sent;
      expect(messages).toEqual([]);
    }),
  ));
