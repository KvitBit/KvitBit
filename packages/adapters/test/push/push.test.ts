import { describe, expect, test } from "bun:test";
import {
  DEV_PUSH_TOKEN_KEY,
  decodePushTokenKey,
  disabledPushSender,
  layerPushTokenCipher,
  makeCapturePushSender,
  makeFcmPushSender,
  makeRoutingPushSender,
  makeWebPushSender,
  type PushSenderService,
  parseFcmServiceAccount,
  parseSubscription,
} from "@kvitbit/adapters/push";
import { type OutboundPush, PushTokenCipher } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { classifyFcmStatus, FCM_METADATA_TOKEN_URL } from "../../src/push/fcm";
import {
  classifyWebPushStatus,
  encryptAes128gcm,
  importVapidKey,
  vapidAuthorization,
} from "../../src/push/webpush";

const Json = Schema.fromJsonString(Schema.Json);
const toJson = (value: Schema.Json) => Effect.runSync(Schema.encodeEffect(Json)(value));
const fromJson = (value: string) => Effect.runSync(Schema.decodeEffect(Json)(value));
const decoded = (r: Result.Result<Uint8Array, unknown>): Uint8Array<ArrayBuffer> =>
  r.pipe(
    Result.map((b) => new Uint8Array(b)),
    Result.getOrElse(() => new Uint8Array()),
  );
const b64u = (s: string) => decoded(Base64Url.decode(s));
const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const failureTags = (exit: Exit.Exit<unknown, { readonly _tag: string }> | undefined) =>
  exit !== undefined && Exit.isFailure(exit)
    ? Arr.map(exit.cause.reasons, (reason) => ("error" in reason ? reason.error._tag : reason._tag))
    : [];
const vapidHeader = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/;

// RFC 8291 Appendix A.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

const subscriptionJson = (endpoint = "https://fcm.googleapis.com/fcm/send/abc") =>
  toJson({ endpoint, keys: { p256dh: RFC.uaPublic, auth: RFC.auth } });

const push = (overrides: Partial<OutboundPush> = {}): OutboundPush => ({
  token: subscriptionJson(),
  platform: "web_push",
  title: "Kvitbit",
  body: "Nové upozornění",
  data: { notificationId: "n-1", resourceType: null, resourceId: null },
  ...overrides,
});

type Reply = { readonly status: number; readonly body?: string } | { readonly transport: true };
interface Seen {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array | undefined;
}

const fakeClient = (reply: (url: string) => Reply, seen: Array<Seen>) =>
  HttpClient.make(
    Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest, url: URL) {
      const body = request.body._tag === "Uint8Array" ? request.body.body : undefined;
      seen.push({ url: url.toString(), headers: request.headers, body });
      const r = reply(url.toString());
      if ("transport" in r) {
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause: "ECONNREFUSED" }),
        });
      }
      return HttpClientResponse.fromWeb(
        request,
        new Response(r.body ?? null, { status: r.status }),
      );
    }),
  );

const header = (seen: Seen | undefined, name: string) => seen?.headers[name];

/** Flips one ciphertext bit inside a `v1:` envelope. */
const tamper = (sealed: string) => {
  const raw = decoded(Base64.decode(Str.slice(3)(sealed)));
  raw[20] = (raw[20] ?? 0) ^ 1;
  return `v1:${Base64.encode(raw)}`;
};

describe("PushTokenCipher", () => {
  const cipher = PushTokenCipher.pipe(
    Effect.service,
    Effect.provide(layerPushTokenCipher(DEV_PUSH_TOKEN_KEY)),
  );

  test("round-trips with a fresh IV per encryption and a v1 prefix", async () => {
    const c = await run(cipher);
    const a = await run(c.encrypt("fcm-token-1"));
    const b = await run(c.encrypt("fcm-token-1"));
    expect(Str.startsWith("v1:")(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(await run(c.decrypt(a))).toBe("fcm-token-1");
  });

  test("hash is stable SHA-256 hex", async () => {
    const c = await run(cipher);
    expect(await run(c.hash("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("tampered, foreign-version or truncated ciphertext is a defect", async () => {
    const c = await run(cipher);
    const sealed = await run(c.encrypt("t"));
    const inputs = [tamper(sealed), "v2:abc", "v1:%%%", "v1:AAAA"];
    const exits = await run(
      Effect.forEach(inputs, (bad) => Effect.exit(c.decrypt(bad)), { concurrency: 1 }),
    );
    expect(Arr.map(exits, failureTags)).toEqual([["Die"], ["Die"], ["Die"], ["Die"]]);
  });

  test("keys must be exactly 32 bytes of base64", () => {
    expect(decodePushTokenKey(DEV_PUSH_TOKEN_KEY).pipe(Option.isSome)).toBe(true);
    const short = Base64.encode(new Uint8Array(16));
    expect(decodePushTokenKey(short).pipe(Option.isNone)).toBe(true);
    expect(decodePushTokenKey("not base64!").pipe(Option.isNone)).toBe(true);
  });
});

const ecdhSenderKey = () => {
  const pub = b64u(RFC.asPublic);
  return crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: RFC.asPrivate,
      x: Base64Url.encode(pub.slice(1, 33)),
      y: Base64Url.encode(pub.slice(33, 65)),
    },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
};

const vapidConfig = async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const config = {
    publicKey: Base64Url.encode(pub),
    privateKey: jwk.d ?? "",
    subject: "mailto:ops@kvitbit.cz",
  };
  return { config, verifyKey: pair.publicKey };
};

describe("Web Push encryption (RFC 8291)", () => {
  test("matches the Appendix A vector", async () => {
    const privateKey = await ecdhSenderKey();
    const body = await run(
      encryptAes128gcm({
        p256dh: b64u(RFC.uaPublic),
        auth: b64u(RFC.auth),
        plaintext: utf8(RFC.plaintext),
        salt: b64u(RFC.salt),
        sender: { privateKey, publicKey: b64u(RFC.asPublic) },
      }),
    );
    expect(Base64Url.encode(body)).toBe(RFC.body);
  });

  test("parses only deliverable https subscriptions", () => {
    const bad = [
      subscriptionJson("http://fcm.googleapis.com/x"),
      subscriptionJson("https://10.0.0.5/internal"),
      subscriptionJson("https://169.254.169.254/latest"),
      subscriptionJson("https://localhost/x"),
      subscriptionJson("https://push.example.com/x"),
      subscriptionJson("https://fcm.googleapis.com.evil.cz/x"),
      subscriptionJson("https://fcm.googleapis.com:8443/x"),
      "not json",
      toJson({ endpoint: "https://x", keys: { p256dh: "AA", auth: "AA" } }),
    ];
    const good = [
      subscriptionJson(),
      subscriptionJson("https://updates.push.services.mozilla.com/wpush/v2/x"),
      subscriptionJson("https://web.push.apple.com/x"),
      subscriptionJson("https://wns2-db5p.notify.windows.com/w/?token=x"),
    ];
    expect(Arr.map(good, (t) => parseSubscription(t).pipe(Option.isSome))).toEqual(
      Arr.map(good, () => true),
    );
    expect(Arr.map(bad, (t) => parseSubscription(t).pipe(Option.isNone))).toEqual(
      Arr.map(bad, () => true),
    );
  });

  test("VAPID JWT verifies under the public key", async () => {
    const { config, verifyKey } = await vapidConfig();
    const key = await run(importVapidKey(config));
    const auth = await run(
      vapidAuthorization({ key, config, audience: "https://push.example.com", nowSeconds: 1000 }),
    );
    const [, h = "", c = "", s = "", k] = vapidHeader.exec(auth) ?? [];
    expect(k).toBe(config.publicKey);
    expect(fromJson(text(b64u(c)))).toEqual({
      aud: "https://push.example.com",
      exp: 1000 + 43_200,
      sub: config.subject,
    });
    const signed = utf8(`${h}.${c}`);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifyKey,
      b64u(s),
      signed,
    );
    expect(ok).toBe(true);
  });
});

describe("WebPushSender", () => {
  const send = async (reply: Reply, message = push()) => {
    const seen: Array<Seen> = [];
    const { config } = await vapidConfig();
    const client = fakeClient(() => reply, seen);
    const program = Effect.flatMap(makeWebPushSender(config), (s) =>
      s.send(message, { idempotencyKey: "d-1" }),
    );
    const exit = await program.pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.runPromiseExit,
    );
    return { exit, seen, config };
  };

  test("posts an aes128gcm record with VAPID auth", async () => {
    const { exit, seen, config } = await send({ status: 201 });
    expect(Exit.isSuccess(exit)).toBe(true);
    const req = seen[0];
    expect(req?.url).toBe("https://fcm.googleapis.com/fcm/send/abc");
    expect(header(req, "content-encoding")).toBe("aes128gcm");
    expect(header(req, "authorization")).toContain(`k=${config.publicKey}`);
    expect(header(req, "ttl")).toBe("86400");
    // salt(16) || rs=4096 || idlen=65 || uncompressed sender key (0x04 ...) || ciphertext.
    const body = req?.body ?? new Uint8Array();
    expect(Array.from(body.slice(16, 22))).toEqual([0, 0, 16, 0, 65, 4]);
  });

  test("404 and 410 revoke; 429, 5xx and transport failures are transient", async () => {
    const replies: Array<Reply> = [
      { status: 410 },
      { status: 404 },
      { status: 429 },
      { status: 503 },
      { transport: true },
    ];
    const results = await Promise.all(Arr.map(replies, (r) => send(r)));
    expect(Arr.map(results, (r) => failureTags(r.exit))).toEqual([
      ["PushTokenInvalid"],
      ["PushTokenInvalid"],
      ["PushNotAccepted"],
      ["PushNotAccepted"],
      ["PushNotAccepted"],
    ]);
  });

  test("a malformed subscription is invalid without a request", async () => {
    const { exit, seen } = await send({ status: 201 }, push({ token: "{}" }));
    expect(exit.pipe(failureTags)).toEqual(["PushTokenInvalid"]);
    expect(seen).toHaveLength(0);
  });

  test("status classification", () => {
    expect(classifyWebPushStatus({ status: 410 })._tag).toBe("PushTokenInvalid");
    expect(classifyWebPushStatus({ status: 400 })._tag).toBe("PushNotAccepted");
  });
});

const TOKEN_URL = "https://oauth2.googleapis.com/token";

const serviceAccount = async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${Base64.encode(der)}\n-----END PRIVATE KEY-----\n`;
  const json = toJson({ project_id: "kvitbit-test", client_email: "push@x.iam", private_key: pem });
  return { account: parseFcmServiceAccount(json), publicKey: pair.publicKey };
};

const fcmSend = async (sendReply: Reply, count = 1) => {
  const seen: Array<Seen> = [];
  const { account, publicKey } = await serviceAccount();
  const tokenReply: Reply = {
    status: 200,
    body: toJson({ access_token: "ya29.t", expires_in: 3600 }),
  };
  const client = fakeClient(
    (url) => (Str.startsWith(TOKEN_URL)(url) ? tokenReply : sendReply),
    seen,
  );
  const message = push({ token: "fcm-tok", platform: "android_fcm" });
  const sendMany = (s: PushSenderService) =>
    Effect.forEach(
      Arr.range(1, count),
      (i) => Effect.exit(s.send(message, { idempotencyKey: `d-${i}` })),
      { concurrency: 1 },
    );
  const config = {
    projectId: "kvitbit-test",
    serviceAccount: account.pipe(Option.getOrThrow, Redacted.make),
  };
  const program = Effect.flatMap(makeFcmPushSender(config), sendMany);
  const exits = await program.pipe(Effect.provideService(HttpClient.HttpClient, client), run);
  return { exits, seen, publicKey };
};

describe("FcmPushSender", () => {
  test("exchanges a signed assertion once and sends the PII-free message", async () => {
    const accepted = toJson({ name: "projects/kvitbit-test/messages/1" });
    const { exits, seen, publicKey } = await fcmSend({ status: 200, body: accepted }, 2);
    expect(Arr.map(exits, Exit.isSuccess)).toEqual([true, true]);
    const first = exits[0] ?? Exit.void;
    expect(first.pipe(Exit.getSuccess, Option.getOrUndefined)).toEqual({
      provider: "fcm",
      providerMessageId: "projects/kvitbit-test/messages/1",
    });
    const tokenCalls = Arr.filter(seen, (call) => Str.startsWith(TOKEN_URL)(call.url));
    expect(tokenCalls).toHaveLength(1);
    const form = new URLSearchParams(text(tokenCalls[0]?.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [h = "", c = "", s = ""] = Str.split(".")(form.get("assertion") ?? "");
    const signed = utf8(`${h}.${c}`);
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, b64u(s), signed)).toBe(true);
    const sends = Arr.filter(seen, (x) => Str.includes("/messages:send")(x.url));
    expect(sends).toHaveLength(2);
    expect(sends[0]?.url).toBe("https://fcm.googleapis.com/v1/projects/kvitbit-test/messages:send");
    expect(header(sends[0], "authorization")).toBe("Bearer ya29.t");
    expect(fromJson(text(sends[0]?.body))).toMatchObject({
      message: {
        token: "fcm-tok",
        notification: { title: "Kvitbit", body: "Nové upozornění" },
        data: { notificationId: "n-1", resourceType: "", resourceId: "" },
      },
    });
  });

  test("404 / UNREGISTERED revoke; other errors are transient", async () => {
    const unregistered = { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] };
    const replies: Array<Reply> = [
      { status: 404, body: toJson({ error: unregistered }) },
      { status: 400, body: toJson({ error: { status: "INVALID_ARGUMENT" } }) },
      { status: 503 },
      { transport: true },
    ];
    const results = await Promise.all(Arr.map(replies, (r) => fcmSend(r)));
    expect(Arr.map(results, (r) => failureTags(r.exits[0]))).toEqual([
      ["PushTokenInvalid"],
      ["PushNotAccepted"],
      ["PushNotAccepted"],
      ["PushNotAccepted"],
    ]);
  });

  test("status classification reads the error code", () => {
    const body = toJson({ error: { details: [{ errorCode: "UNREGISTERED" }] } });
    expect(classifyFcmStatus({ status: 400, body })._tag).toBe("PushTokenInvalid");
    expect(classifyFcmStatus({ status: 429, body: "" })._tag).toBe("PushNotAccepted");
  });

  test("ADC path fetches metadata token with firebase.messaging scope, caches it, and refreshes after 401", async () => {
    let tokenCalls = 0;
    let sendCalls = 0;
    const seen: Array<Seen> = [];
    const client = fakeClient((url) => {
      if (url === FCM_METADATA_TOKEN_URL) {
        tokenCalls++;
        return {
          status: 200,
          body: toJson({ access_token: `ya29.adc-${tokenCalls}`, expires_in: 3600 }),
        };
      }
      sendCalls++;
      if (sendCalls === 2)
        return { status: 401, body: toJson({ error: { status: "UNAUTHENTICATED" } }) };
      return { status: 200, body: toJson({ name: `projects/kvitbit-prod/messages/${sendCalls}` }) };
    }, seen);

    const sender = await Effect.runPromise(
      makeFcmPushSender({ projectId: "kvitbit-prod" }).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      ),
    );
    expect(sender.enabled).toBe(true);
    expect(sender.transports).toEqual({ fcm: true, webPush: false });

    const first = await Effect.runPromiseExit(
      sender.send(push({ platform: "android_fcm", token: "fcm-tok" }), { idempotencyKey: "k-1" }),
    );
    const rejected = await Effect.runPromiseExit(
      sender.send(push({ platform: "android_fcm", token: "fcm-tok" }), { idempotencyKey: "k-2" }),
    );
    const recovered = await Effect.runPromiseExit(
      sender.send(push({ platform: "android_fcm", token: "fcm-tok" }), { idempotencyKey: "k-3" }),
    );

    expect(Exit.isSuccess(first)).toBe(true);
    expect(rejected.pipe(failureTags)).toEqual(["PushNotAccepted"]);
    expect(Exit.isSuccess(recovered)).toBe(true);

    const metaCalls = Arr.filter(seen, (c) => c.url === FCM_METADATA_TOKEN_URL);
    expect(metaCalls).toHaveLength(2);
    expect(header(metaCalls[0], "metadata-flavor")).toBe("Google");
    expect(FCM_METADATA_TOKEN_URL).toContain(
      "scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Ffirebase.messaging",
    );

    const sends = Arr.filter(seen, (c) => Str.includes("/messages:send")(c.url));
    expect(sends).toHaveLength(3);
    expect(header(sends[0], "authorization")).toBe("Bearer ya29.adc-1");
    expect(header(sends[1], "authorization")).toBe("Bearer ya29.adc-1");
    expect(header(sends[2], "authorization")).toBe("Bearer ya29.adc-2");
  });
});

describe("routing, capture and disabled senders", () => {
  const keys = (sender: {
    readonly captured: Effect.Effect<ReadonlyArray<{ readonly idempotencyKey: string }>>;
  }) => sender.captured.pipe(Effect.map(Arr.map((c) => c.idempotencyKey)), run);

  test("routes by platform and refuses unconfigured transports as transient", async () => {
    const web = await run(makeCapturePushSender("VAPIDPUB"));
    const fcm = await run(makeCapturePushSender());
    const router = makeRoutingPushSender({ fcm, webPush: web });
    expect(router.vapidPublicKey).toBe("VAPIDPUB");
    expect(router.transports).toEqual({ fcm: true, webPush: true });
    await run(router.send(push(), { idempotencyKey: "a" }));
    await run(router.send(push({ platform: "ios_apns", token: "t" }), { idempotencyKey: "b" }));
    expect(await keys(web)).toEqual(["a"]);
    expect(await keys(fcm)).toEqual(["b"]);
    const onlyFcm = makeRoutingPushSender({ fcm });
    expect(onlyFcm.transports).toEqual({ fcm: true, webPush: false });
    const onlyWeb = makeRoutingPushSender({ webPush: web });
    expect(onlyWeb.transports).toEqual({ fcm: false, webPush: true });
    const exit = await Effect.runPromiseExit(onlyFcm.send(push(), { idempotencyKey: "c" }));
    expect(exit.pipe(failureTags)).toEqual(["PushNotAccepted"]);
  });

  test("capture dedupes by idempotency key; disabled is off", async () => {
    const cap = await run(makeCapturePushSender());
    const a = await run(cap.send(push(), { idempotencyKey: "k" }));
    const b = await run(cap.send(push(), { idempotencyKey: "k" }));
    expect(a).toEqual(b);
    expect(await run(cap.captured)).toHaveLength(1);
    expect(disabledPushSender.enabled).toBe(false);
    expect(disabledPushSender.transports).toEqual({ fcm: false, webPush: false });
    expect(disabledPushSender.vapidPublicKey).toBeNull();
  });
});
