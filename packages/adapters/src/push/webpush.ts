/**
 * Web Push transport: RFC 8030 delivery, RFC 8291 `aes128gcm` payload encryption and RFC 8292
 * VAPID, on WebCrypto and Effect's HttpClient. One attempt per call; 404/410 mean the
 * subscription is gone, 429/5xx/network are transient.
 */
import { type OutboundPush, PushSender, PushTokenInvalid } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  type HttpOutcome,
  notAccepted,
  type PushSendError,
  responseText,
  tokenInvalid,
  transportFailure,
} from "./http";
import { signJwt } from "./jwt";
import { bytes, concat, type PushSenderService, pushPayloadJson, subtle, utf8 } from "./shared";

export const WEB_PUSH_PROVIDER = "web-push";

export interface VapidConfig {
  /** Uncompressed P-256 public key, base64url (65 bytes). */
  readonly publicKey: string;
  /** P-256 private scalar, base64url (32 bytes). */
  readonly privateKey: string;
  /** `mailto:` or `https:` contact for the push service. */
  readonly subject: string;
  /** Seconds the push service keeps an undelivered message. Defaults to one day. */
  readonly ttlSeconds?: number;
  readonly timeout?: Duration.Input;
}

const RECORD_SIZE = 4096;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;

const Subscription = Schema.fromJsonString(
  Schema.Struct({
    endpoint: Schema.String,
    keys: Schema.Struct({ p256dh: Schema.String, auth: Schema.String }),
  }),
);
const decodeSubscription = Schema.decodeUnknownOption(Subscription);

const b64url = (text: string): Option.Option<Uint8Array<ArrayBuffer>> =>
  Base64Url.decode(text).pipe(Result.getSuccess, Option.map(bytes));

export interface ParsedSubscription {
  readonly endpoint: URL;
  readonly p256dh: Uint8Array<ArrayBuffer>;
  readonly auth: Uint8Array<ArrayBuffer>;
}

// Only browser vendors' push services: an arbitrary endpoint would let a user aim server POSTs
// at internal addresses (SSRF). Exact hosts or `.suffix` matches.
const PUSH_SERVICE_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  ".push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
] as const;

/** Whether `hostname` belongs to a known Web Push service. */
export const isPushServiceHost = (hostname: string): boolean =>
  Arr.some(PUSH_SERVICE_HOSTS, (allowed) =>
    Str.startsWith(".")(allowed) ? Str.endsWith(allowed)(hostname) : hostname === allowed,
  );

/**
 * The stored `PushSubscription.toJSON()` string; `None` when it can never be delivered to,
 * including endpoints outside the known push services.
 */
export const parseSubscription = (token: string): Option.Option<ParsedSubscription> =>
  Option.flatMap(decodeSubscription(token), (sub) => {
    const endpoint = URL.parse(sub.endpoint);
    const p256dh = b64url(sub.keys.p256dh);
    const auth = b64url(sub.keys.auth);
    if (endpoint === null || endpoint.protocol !== "https:") return Option.none();
    if (endpoint.port !== "" || !isPushServiceHost(endpoint.hostname)) return Option.none();
    if (Option.isNone(p256dh) || p256dh.value.byteLength !== 65) return Option.none();
    if (Option.isNone(auth) || auth.value.byteLength !== 16) return Option.none();
    return Option.some({ endpoint, p256dh: p256dh.value, auth: auth.value });
  });

const hmac = (key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>) =>
  Effect.map(
    subtle((c) =>
      c
        .importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
        .then((k) => c.sign("HMAC", k, data)),
    ),
    bytes,
  );

const ONE = new Uint8Array([1]);

export interface SenderKeys {
  readonly privateKey: CryptoKey;
  /** Uncompressed P-256 public key (65 bytes). */
  readonly publicKey: Uint8Array<ArrayBuffer>;
}

const ephemeralKeys: Effect.Effect<SenderKeys> = Effect.gen(function* () {
  const pair = yield* subtle((c) =>
    c.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
  );
  const publicKey = yield* subtle((c) => c.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: bytes(publicKey) };
});

/**
 * RFC 8291 `aes128gcm` body for one record. `salt` and `sender` are fixed only by tests
 * (the RFC 8291 Appendix A vector); production draws both fresh per message.
 */
export const encryptAes128gcm = Effect.fn("WebPush.encrypt")(function* (input: {
  readonly p256dh: Uint8Array<ArrayBuffer>;
  readonly auth: Uint8Array<ArrayBuffer>;
  readonly plaintext: Uint8Array<ArrayBuffer>;
  readonly salt?: Uint8Array<ArrayBuffer>;
  readonly sender?: SenderKeys;
}) {
  const salt = input.salt ?? bytes(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  const sender = input.sender ?? (yield* ephemeralKeys);
  const ecdh = yield* subtle((c) =>
    c
      .importKey("raw", input.p256dh, { name: "ECDH", namedCurve: "P-256" }, false, [])
      .then((ua) => c.deriveBits({ name: "ECDH", public: ua }, sender.privateKey, 256)),
  );
  const keyInfo = concat(utf8("WebPush: info\0"), input.p256dh, sender.publicKey, ONE);
  const prkKey = yield* hmac(input.auth, bytes(ecdh));
  const ikm = yield* hmac(prkKey, keyInfo);
  const prk = yield* hmac(salt, ikm);
  const cek = (yield* hmac(prk, concat(utf8("Content-Encoding: aes128gcm\0"), ONE))).slice(0, 16);
  const nonce = (yield* hmac(prk, concat(utf8("Content-Encoding: nonce\0"), ONE))).slice(0, 12);
  const sealed = yield* subtle((c) =>
    c
      .importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"])
      .then((k) =>
        c.encrypt({ name: "AES-GCM", iv: nonce }, k, concat(input.plaintext, new Uint8Array([2]))),
      ),
  );
  const header = new Uint8Array(21);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header.set(salt);
  header[20] = sender.publicKey.byteLength;
  return concat(header, sender.publicKey, new Uint8Array(sealed));
});

/** Imports the VAPID signing key from its base64url public and private halves. */
export const importVapidKey = Effect.fn("WebPush.importVapidKey")(function* (
  config: Pick<VapidConfig, "publicKey" | "privateKey">,
) {
  const pub = b64url(config.publicKey);
  if (Option.isNone(pub) || pub.value.byteLength !== 65) {
    return yield* Effect.die(new Error("VAPID public key must be 65 bytes of base64url"));
  }
  const jwk = {
    kty: "EC",
    crv: "P-256",
    d: config.privateKey,
    x: Base64Url.encode(pub.value.slice(1, 33)),
    y: Base64Url.encode(pub.value.slice(33, 65)),
  };
  return yield* subtle((c) =>
    c.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]),
  );
});

/** RFC 8292 `Authorization: vapid t=<jwt>, k=<public key>` for the endpoint's origin. */
export const vapidAuthorization = Effect.fn("WebPush.vapid")(function* (input: {
  readonly key: CryptoKey;
  readonly config: Pick<VapidConfig, "publicKey" | "subject">;
  readonly audience: string;
  readonly nowSeconds: number;
}) {
  const jwt = yield* signJwt({
    header: { typ: "JWT", alg: "ES256" },
    claims: {
      aud: input.audience,
      exp: input.nowSeconds + VAPID_LIFETIME_SECONDS,
      sub: input.config.subject,
    },
    key: input.key,
    algorithm: { name: "ECDSA", hash: "SHA-256" },
  });
  return `vapid t=${jwt}, k=${input.config.publicKey}`;
});

/** 404/410: the subscription expired or was removed; 429, 5xx and others are transient. */
export const classifyWebPushStatus = (outcome: HttpOutcome): PushSendError =>
  outcome.status === 404 || outcome.status === 410 ? tokenInvalid(outcome) : notAccepted(outcome);

export const makeWebPushSender = (
  config: VapidConfig,
): Effect.Effect<PushSenderService, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const key = yield* importVapidKey(config);
    const timeout = config.timeout ?? Duration.seconds(15);

    const send = Effect.fn("WebPushSender.send")(function* (
      message: OutboundPush,
      opts: { readonly idempotencyKey: string },
    ) {
      const parsed = parseSubscription(message.token);
      if (Option.isNone(parsed)) {
        return yield* PushTokenInvalid.make({ cause: { reason: "malformed subscription" } });
      }
      const sub = parsed.value;
      const json = yield* pushPayloadJson(message);
      const body = yield* encryptAes128gcm({
        p256dh: sub.p256dh,
        auth: sub.auth,
        plaintext: utf8(json),
      });
      const nowMillis = yield* Effect.clockWith((c) => c.currentTimeMillis);
      const authorization = yield* vapidAuthorization({
        key,
        config,
        audience: sub.endpoint.origin,
        nowSeconds: Math.floor(nowMillis / 1000),
      });
      const request = HttpClientRequest.post(sub.endpoint.href).pipe(
        HttpClientRequest.setHeaders({
          authorization,
          ttl: String(config.ttlSeconds ?? 86_400),
          urgency: "normal",
          "content-encoding": "aes128gcm",
        }),
        HttpClientRequest.bodyUint8Array(body, "application/octet-stream"),
      );
      const response = yield* client
        .execute(request)
        .pipe(Effect.mapError(transportFailure), Effect.timeoutOption(timeout));
      if (Option.isNone(response)) return yield* notAccepted({ status: 0, detail: "timeout" });
      const status = response.value.status;
      if (status < 200 || status >= 300) {
        const detail = yield* responseText(response.value);
        return yield* classifyWebPushStatus({ status, detail });
      }
      const { location } = response.value.headers;
      return {
        provider: WEB_PUSH_PROVIDER,
        providerMessageId: location ?? opts.idempotencyKey,
      };
    });

    return PushSender.of({
      enabled: true,
      transports: { fcm: false, webPush: true },
      vapidPublicKey: config.publicKey,
      send,
    });
  });

export const layerWebPush = (
  config: VapidConfig,
): Layer.Layer<PushSender, never, HttpClient.HttpClient> =>
  Layer.effect(PushSender, makeWebPushSender(config));
