import { describe, expect, test } from "bun:test";
import { LOCALES, type Locale, PushDeviceId, Unavailable, UserId } from "@kvitbit/domain/contract";
import {
  type OutboundPush,
  PushNotAccepted,
  PushSender,
  PushTokenCipher,
  PushTokenInvalid,
} from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import {
  PushDevices,
  PushDevicesLive,
  PushDevicesRepo,
  PushDevicesRepoMemory,
} from "../../../src/modules/notifications";
import { StoreUnavailable } from "../../../src/store/CoreStore";
import { IdGeneratorTest } from "../../../src/testing";

const OLGA = UserId.make("01900000-0000-7000-8000-0000000000a1");
const PETR = UserId.make("01900000-0000-7000-8000-0000000000a2");
const MISSING = PushDeviceId.make("01900000-0000-7000-8000-0000000000ff");

const UUID = /^[0-9a-f-]{36}$/;

type Mode = "ok" | "dead" | "busy";

/** Reversible fake: `enc(<token>)`; the hash is the token reversed. */
const FakeCipher = Layer.succeed(
  PushTokenCipher,
  PushTokenCipher.of({
    encrypt: (token) => Effect.succeed(`enc(${token})`),
    decrypt: (ciphertext) => Effect.succeed(Str.slice(4, -1)(ciphertext)),
    hash: (token) => Effect.succeed(`h:${token}`),
  }),
);

const world = (
  enabled: boolean,
  transports: { readonly fcm: boolean; readonly webPush: boolean } = {
    fcm: enabled,
    webPush: enabled,
  },
) =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<OutboundPush>>([]);
    const mode = yield* Ref.make<Mode>("ok");
    const sender = Layer.succeed(
      PushSender,
      PushSender.of({
        enabled,
        transports,
        vapidPublicKey: null,
        send: Effect.fn("TestPushSender.send")(function* (message: OutboundPush) {
          yield* Ref.update(sent, Arr.append(message));
          const m = yield* Ref.get(mode);
          if (m === "dead") return yield* PushTokenInvalid.make({});
          if (m === "busy") return yield* PushNotAccepted.make({});
          return { provider: "test", providerMessageId: "1" };
        }),
      }),
    );
    const layer = PushDevicesLive.pipe(
      Layer.provideMerge(
        Layer.mergeAll(PushDevicesRepoMemory, sender, FakeCipher, IdGeneratorTest),
      ),
    );
    const ctx = yield* Layer.build(layer);
    const run = <A, E>(effect: Effect.Effect<A, E, PushDevices | PushDevicesRepo>) =>
      Effect.provide(effect, ctx);
    const withRepo = (patch: Partial<PushDevicesRepo["Service"]>) =>
      Effect.gen(function* () {
        const repo = yield* PushDevicesRepo.pipe(Effect.service, run);
        return yield* Effect.service(PushDevices).pipe(
          Effect.provide(
            PushDevicesLive.pipe(
              Layer.provide(Layer.succeed(PushDevicesRepo, { ...repo, ...patch })),
              Layer.fresh,
            ),
          ),
          Effect.provide(ctx),
        );
      });
    return { run, sent, mode, withRepo };
  });

const register = (userId: UserId, token: string) =>
  PushDevices.pipe(
    Effect.service,
    Effect.flatMap((d) =>
      d.register(userId, { platform: "android_fcm", token, deviceLabel: "Pixel" }),
    ),
  );

const scoped = <A, E>(effect: Effect.Effect<A, E, import("effect/Scope").Scope>) =>
  effect.pipe(Effect.scoped, Effect.runPromise);

describe("PushDevices", () => {
  test("devices are listed by last use even when an older registration is refreshed", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(true);
        const repo = yield* w.run(Effect.service(PushDevicesRepo));
        const first = yield* w.run(register(OLGA, "first"));
        const second = yield* w.run(register(OLGA, "second"));
        const third = yield* w.run(register(OLGA, "third"));
        yield* repo.upsert({ ...first, lastSeenAt: "2026-12-03T00:00:00Z" });
        yield* repo.upsert({ ...second, lastSeenAt: "2026-12-01T00:00:00Z" });
        yield* repo.upsert({ ...third, lastSeenAt: "2026-12-02T00:00:00Z" });
        const devices = yield* w.run(Effect.service(PushDevices));
        const rows = yield* devices.list(OLGA);
        expect(Arr.map(rows, (row) => row.id)).toEqual([first.id, third.id, second.id]);
      }),
    ));

  test("device outages fail registration, listing, ownership checks and dead-token revocation", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(true);
        const own = yield* w.run(register(OLGA, "first"));
        const down = () => Effect.fail(StoreUnavailable.make({}));
        const offline = yield* w.withRepo({ upsert: down, activeOfUser: down, findOwn: down });
        const errors = [
          yield* Effect.flip(
            offline.register(OLGA, {
              platform: "android_fcm",
              token: "second",
              deviceLabel: "Phone",
            }),
          ),
          yield* Effect.flip(offline.list(OLGA)),
          yield* Effect.flip(offline.revoke(OLGA, own.id)),
          yield* Effect.flip(offline.sendTest(OLGA, own.id, "cs")),
        ];
        const before = yield* Ref.get(w.sent);
        expect(before).toEqual([]);
        const readonly = yield* w.withRepo({ revoke: down });
        yield* Ref.set(w.mode, "dead");
        const revoke = yield* Effect.flip(readonly.revoke(OLGA, own.id));
        const dead = yield* Effect.flip(readonly.sendTest(OLGA, own.id, "cs"));
        for (const error of [...errors, revoke, dead])
          expect(error).toEqual(Unavailable.make({ dependency: "database" }));
        const active = yield* readonly.list(OLGA);
        expect(active).toEqual([own]);
      }),
    ));

  test("register encrypts, dedupes by hash and reactivates a revoked device", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(true);
        const first = yield* w.run(register(OLGA, "tok-1"));
        expect(first.tokenCiphertext).toBe("enc(tok-1)");
        expect(first.tokenHash).toBe("h:tok-1");
        const devices = yield* w.run(Effect.service(PushDevices));
        yield* w.run(devices.revoke(OLGA, first.id));
        const r1 = yield* w.run(devices.list(OLGA));
        expect(r1).toEqual([]);
        const again = yield* w.run(register(OLGA, "tok-1"));
        expect(again.id).toBe(first.id);
        expect(again.revokedAt).toBeNull();
        yield* w.run(register(OLGA, "tok-2"));
        const listed = yield* w.run(devices.list(OLGA));
        expect(Arr.map(listed, (d) => d.tokenHash).sort()).toEqual(["h:tok-1", "h:tok-2"]);
        const r2 = yield* w.run(devices.list(PETR));
        expect(r2).toEqual([]);
      }),
    ));

  test("register is Invalid while push is disabled", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(false);
        const exit = yield* Effect.exit(w.run(register(OLGA, "tok")));
        expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("Invalid");
      }),
    ));

  test("revoke and sendTest are NotFound for another user's, revoked or missing devices", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(true);
        const devices = yield* w.run(Effect.service(PushDevices));
        const own = yield* w.run(register(OLGA, "tok"));
        const tags = <A>(e: Effect.Effect<A, { readonly _tag: string }>) =>
          e.pipe(
            Effect.flip,
            Effect.map((err) => err._tag),
          );
        const r3 = yield* tags(w.run(devices.revoke(PETR, own.id)));
        expect(r3).toBe("NotFound");
        const r4 = yield* tags(w.run(devices.sendTest(PETR, own.id, "cs")));
        expect(r4).toBe("NotFound");
        const r5 = yield* tags(w.run(devices.revoke(OLGA, MISSING)));
        expect(r5).toBe("NotFound");
        yield* w.run(devices.revoke(OLGA, own.id));
        const r6 = yield* tags(w.run(devices.revoke(OLGA, own.id)));
        expect(r6).toBe("NotFound");
        const r7 = yield* tags(w.run(devices.sendTest(OLGA, own.id, "cs")));
        expect(r7).toBe("NotFound");
      }),
    ));

  test("sendTest decrypts and sends a PII-free localized push", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(true);
        const devices = yield* w.run(Effect.service(PushDevices));
        const own = yield* w.run(register(OLGA, "tok"));
        const r8 = yield* w.run(devices.sendTest(OLGA, own.id, "en"));
        expect(r8).toEqual({ sent: true });
        const [message] = yield* Ref.get(w.sent);
        expect(message?.token).toBe("tok");
        expect(message?.platform).toBe("android_fcm");
        expect(message?.body).toBe("Your test notification arrived.");
        expect(message?.data.resourceType).toBeNull();
        expect(message?.data.resourceId).toBeNull();
        expect(message?.data.notificationId).toMatch(UUID);
      }),
    ));

  test("sendTest pushes the test line in every Locale", () =>
    scoped(
      Effect.gen(function* () {
        const expected: Readonly<Record<Locale, string>> = {
          cs: "Testovací oznámení dorazilo.",
          en: "Your test notification arrived.",
          pl: "Powiadomienie testowe dotarło.",
          sk: "Testovacie oznámenie dorazilo.",
          uk: "Тестове сповіщення надійшло.",
          vi: "Thông báo thử nghiệm đã đến.",
        };
        const w = yield* world(true);
        const devices = yield* w.run(Effect.service(PushDevices));
        const own = yield* w.run(register(OLGA, "tok"));
        for (const locale of LOCALES) {
          const result = yield* w.run(devices.sendTest(OLGA, own.id, locale));
          expect(result).toEqual({ sent: true });
        }
        const sent = yield* Ref.get(w.sent);
        expect(Arr.map(sent, (m) => m.body)).toEqual(Arr.map(LOCALES, (l) => expected[l]));
      }),
    ));

  test("a dead token revokes the device; a transient refusal keeps it", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(true);
        const devices = yield* w.run(Effect.service(PushDevices));
        const own = yield* w.run(register(OLGA, "tok"));
        yield* Ref.set(w.mode, "busy");
        const r9 = yield* w.run(devices.sendTest(OLGA, own.id, "cs"));
        expect(r9).toEqual({ sent: false });
        const r10 = yield* w.run(devices.list(OLGA));
        expect(r10).toHaveLength(1);
        yield* Ref.set(w.mode, "dead");
        const r11 = yield* w.run(devices.sendTest(OLGA, own.id, "cs"));
        expect(r11).toEqual({ sent: false });
        const r12 = yield* w.run(devices.list(OLGA));
        expect(r12).toEqual([]);
      }),
    ));

  test("sendTest reports sent:false without sending while push is disabled", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(false);
        const repo = yield* w.run(Effect.service(PushDevicesRepo));
        const row = yield* repo.upsert({
          id: PushDeviceId.make("01900000-0000-7000-8000-000000000001"),
          userId: OLGA,
          platform: "web_push",
          tokenCiphertext: "enc(x)",
          tokenHash: "h:x",
          deviceLabel: "Firefox",
          lastSeenAt: "2026-12-01T00:00:00.000Z",
          revokedAt: null,
          createdAt: "2026-12-01T00:00:00.000Z",
        });
        const devices = yield* w.run(Effect.service(PushDevices));
        const r13 = yield* w.run(devices.sendTest(OLGA, row.id, "cs"));
        expect(r13).toEqual({ sent: false });
        const r14 = yield* Ref.get(w.sent);
        expect(r14).toEqual([]);
      }),
    ));

  test("register rejects a platform whose transport is not enabled", () =>
    scoped(
      Effect.gen(function* () {
        const w = yield* world(true, { fcm: false, webPush: true });
        const exit = yield* Effect.exit(w.run(register(OLGA, "tok-fcm")));
        expect(Exit.isFailure(exit)).toBe(true);
        const devices = yield* w.run(Effect.service(PushDevices));
        const webRow = yield* w.run(
          devices.register(OLGA, {
            platform: "web_push",
            token: "tok-web",
            deviceLabel: "Firefox",
          }),
        );
        expect(webRow.platform).toBe("web_push");
      }),
    ));
});
