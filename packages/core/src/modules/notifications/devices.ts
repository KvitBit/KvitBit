/**
 * `PushDevices` (ADR-0010): the signed-in user's push endpoints. Tokens are encrypted at rest
 * and deduplicated by their SHA-256 hash; they never leave this service in clear. A test push
 * is PII-free and a dead token found by it revokes the device.
 */
import {
  Invalid,
  type Locale,
  type Localized,
  NotFound,
  PushDeviceId,
  type PushPlatform,
  type Unavailable,
  type UserId,
} from "@kvitbit/domain/contract";
import { PushSender, PushTokenCipher } from "@kvitbit/domain/ports";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { orUnavailable } from "../../shared/errors";
import { IdGenerator, newId } from "../../shared/ids";
import { type PushDeviceRecord, PushDevicesRepo } from "./devices-repo";

export interface PushDeviceRegistration {
  readonly platform: PushPlatform;
  readonly token: string;
  readonly deviceLabel: string;
}

export interface PushTestResult {
  readonly sent: boolean;
}

export class PushDevices extends Context.Service<
  PushDevices,
  {
    /** Active devices, newest `lastSeenAt` first. */
    readonly list: (userId: UserId) => Effect.Effect<ReadonlyArray<PushDeviceRecord>, Unavailable>;
    /**
     * Registers or refreshes (same token hash) a device and reactivates it if revoked.
     * `Invalid` while push is disabled.
     */
    readonly register: (
      userId: UserId,
      input: PushDeviceRegistration,
    ) => Effect.Effect<PushDeviceRecord, Invalid | Unavailable>;
    /** `NotFound` unless the device is the user's own and still active. */
    readonly revoke: (
      userId: UserId,
      id: PushDeviceId,
    ) => Effect.Effect<void, NotFound | Unavailable>;
    /** `sent: false` when push is off, the provider refused, or the token was dead (revoked). */
    readonly sendTest: (
      userId: UserId,
      id: PushDeviceId,
      locale: Locale,
    ) => Effect.Effect<PushTestResult, NotFound | Unavailable>;
  }
>()("@kvitbit/core/modules/notifications/devices/PushDevices") {}

const TEST_TEXT: Localized<{ readonly title: string; readonly body: string }> = {
  cs: { title: "Kvitbit", body: "Testovací oznámení dorazilo." },
  en: { title: "Kvitbit", body: "Your test notification arrived." },
  pl: { title: "Kvitbit", body: "Powiadomienie testowe dotarło." },
  sk: { title: "Kvitbit", body: "Testovacie oznámenie dorazilo." },
  uk: { title: "Kvitbit", body: "Тестове сповіщення надійшло." },
  vi: { title: "Kvitbit", body: "Thông báo thử nghiệm đã đến." },
};

const now = Effect.map(DateTime.now, DateTime.formatIso);

// NotFound has no push-device entity kind yet; Inbox reports missing rows the same way.
const notFound = (id: PushDeviceId) => NotFound.make({ entity: "Workspace", id });

const pushDisabled = Invalid.make({ issues: [{ path: ["platform"], code: "request.malformed" }] });

interface Deps {
  readonly repo: PushDevicesRepo["Service"];
  readonly sender: PushSender["Service"];
  readonly cipher: PushTokenCipher["Service"];
  readonly ids: IdGenerator["Service"];
}

const transportEnabledForPlatform = (
  sender: PushSender["Service"],
  platform: PushDeviceRegistration["platform"],
): boolean =>
  sender.enabled && (platform === "web_push" ? sender.transports.webPush : sender.transports.fcm);

const registerOp = ({ repo, sender, cipher, ids }: Deps) =>
  Effect.fn("PushDevices.register")(function* (userId: UserId, input: PushDeviceRegistration) {
    if (!transportEnabledForPlatform(sender, input.platform)) return yield* pushDisabled;
    const tokenHash = yield* cipher.hash(input.token);
    const tokenCiphertext = yield* cipher.encrypt(input.token);
    const id = yield* Effect.provideService(newId(PushDeviceId.make), IdGenerator, ids);
    const at = yield* now;
    return yield* repo.upsert({
      id,
      userId,
      platform: input.platform,
      tokenCiphertext,
      tokenHash,
      deviceLabel: input.deviceLabel,
      lastSeenAt: at,
      revokedAt: null,
      createdAt: at,
    });
  }, orUnavailable);

const activeOwn = (repo: Deps["repo"], userId: UserId, id: PushDeviceId) =>
  Effect.flatMap(repo.findOwn(userId, id), (row) =>
    Option.isSome(row) && row.value.revokedAt === null
      ? Effect.succeed(row.value)
      : Effect.fail(notFound(id)),
  );

const revokeOp = ({ repo }: Deps) =>
  Effect.fn("PushDevices.revoke")(function* (userId: UserId, id: PushDeviceId) {
    yield* activeOwn(repo, userId, id);
    const at = yield* now;
    yield* repo.revoke(id, at);
  }, orUnavailable);

const sendTestOp = ({ repo, sender, cipher, ids }: Deps) =>
  Effect.fn("PushDevices.sendTest")(function* (userId: UserId, id: PushDeviceId, locale: Locale) {
    const device = yield* activeOwn(repo, userId, id);
    if (!sender.enabled) return { sent: false };
    const token = yield* cipher.decrypt(device.tokenCiphertext);
    const notificationId = yield* ids.next;
    const text = TEST_TEXT[locale];
    const outcome = yield* sender
      .send(
        {
          token,
          platform: device.platform,
          title: text.title,
          body: text.body,
          data: { notificationId, resourceType: null, resourceId: null },
        },
        { idempotencyKey: `push-test:${notificationId}` },
      )
      .pipe(
        Effect.as(true),
        Effect.catchTags({
          PushNotAccepted: () => Effect.succeed(false),
          PushTokenInvalid: () =>
            now.pipe(
              Effect.flatMap((at) => repo.revoke(id, at)),
              Effect.as(false),
            ),
        }),
      );
    return { sent: outcome };
  }, orUnavailable);

const listOp = ({ repo }: Deps) =>
  Effect.fn("PushDevices.list")(function* (userId: UserId) {
    return yield* repo.activeOfUser(userId);
  }, orUnavailable);

export const PushDevicesLive: Layer.Layer<
  PushDevices,
  never,
  PushDevicesRepo | PushSender | PushTokenCipher | IdGenerator
> = Layer.effect(
  PushDevices,
  Effect.gen(function* () {
    const deps: Deps = {
      repo: yield* PushDevicesRepo,
      sender: yield* PushSender,
      cipher: yield* PushTokenCipher,
      ids: yield* IdGenerator,
    };
    return PushDevices.of({
      list: listOp(deps),
      register: registerOp(deps),
      revoke: revokeOp(deps),
      sendTest: sendTestOp(deps),
    });
  }),
);
