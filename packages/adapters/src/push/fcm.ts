/**
 * Firebase Cloud Messaging HTTP v1 transport. A service-account JWT (RS256, WebCrypto) is
 * exchanged for an OAuth access token, cached until shortly before expiry. FCM delivers to
 * Android and to iOS apps that register an FCM token (APNs through Firebase).
 */
import { type OutboundPush, PushNotAccepted, PushSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  notAccepted,
  type PushSendError,
  responseText,
  tokenInvalid,
  transportFailure,
} from "./http";
import { signJwt } from "./jwt";
import { bytes, type PushSenderService, pushPayload, subtle } from "./shared";

export const FCM_PROVIDER = "fcm";

export const FcmServiceAccount = Schema.Struct({
  project_id: Schema.optional(Schema.String),
  client_email: Schema.String,
  private_key: Schema.String,
  token_uri: Schema.optional(Schema.String),
});
export type FcmServiceAccount = typeof FcmServiceAccount.Type;

/** Parses `KVITBIT_FCM_SERVICE_ACCOUNT_JSON`; `None` when fields are missing. */
const decodeServiceAccount = Schema.decodeUnknownOption(Schema.fromJsonString(FcmServiceAccount));
export const parseFcmServiceAccount = (json: string): Option.Option<FcmServiceAccount> =>
  decodeServiceAccount(json);

export interface FcmConfig {
  readonly projectId: string;
  readonly serviceAccount: Redacted.Redacted<FcmServiceAccount>;
  /** Defaults to `https://fcm.googleapis.com`. */
  readonly baseUrl?: string;
  readonly timeout?: Duration.Input;
}

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const TOKEN_LIFETIME_SECONDS = 3600;
const REFRESH_MARGIN_SECONDS = 300;
const pemArmor = /-----[A-Z ]+-----|\s+/g;
const trailingSlashes = /\/+$/;

const AccessToken = Schema.Struct({ access_token: Schema.String, expires_in: Schema.Finite });
const decodeAccessToken = Schema.decodeUnknownOption(AccessToken);

const importServiceKey = Effect.fn("Fcm.importServiceKey")(function* (pem: string) {
  const der = Result.getOrUndefined(Base64.decode(Str.replace(pemArmor, "")(pem)));
  if (der === undefined) return yield* Effect.die(new Error("FCM private key is not PEM"));
  return yield* subtle((c) =>
    c.importKey("pkcs8", bytes(der), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "sign",
    ]),
  );
});

/** RFC 7523 assertion for Google's token endpoint. */
export const serviceAccountAssertion = Effect.fn("Fcm.assertion")(function* (input: {
  readonly key: CryptoKey;
  readonly account: FcmServiceAccount;
  readonly nowSeconds: number;
}) {
  return yield* signJwt({
    header: { alg: "RS256", typ: "JWT" },
    claims: {
      iss: input.account.client_email,
      scope: SCOPE,
      aud: input.account.token_uri ?? DEFAULT_TOKEN_URI,
      iat: input.nowSeconds,
      exp: input.nowSeconds + TOKEN_LIFETIME_SECONDS,
    },
    key: input.key,
    algorithm: "RSASSA-PKCS1-v1_5",
  });
});

const FcmErrorBody = Schema.Struct({
  error: Schema.Struct({
    status: Schema.optional(Schema.String),
    details: Schema.optional(
      Schema.Struct({ errorCode: Schema.optional(Schema.String) }).pipe(Schema.Array),
    ),
  }),
});
const decodeFcmError = Schema.decodeUnknownOption(Schema.fromJsonString(FcmErrorBody));

const fcmErrorCode = (body: string): string | undefined =>
  Option.getOrUndefined(
    Option.flatMap(decodeFcmError(body), (b) =>
      Option.orElse(
        Arr.findFirst(b.error.details ?? [], (d) => d.errorCode !== undefined).pipe(
          Option.flatMap((d) => Option.fromNullishOr(d.errorCode)),
        ),
        () => Option.fromNullishOr(b.error.status),
      ),
    ),
  );

/**
 * 404 or `UNREGISTERED`: the token is dead. Everything else (400 payload, 401/403 credentials,
 * 429 quota, 5xx) is transient for the device and must not revoke it.
 */
export const classifyFcmStatus = (answer: {
  readonly status: number;
  readonly body: string;
}): PushSendError => {
  const outcome = { status: answer.status, detail: fcmErrorCode(answer.body) };
  return outcome.status === 404 || outcome.detail === "UNREGISTERED"
    ? tokenInvalid(outcome)
    : notAccepted(outcome);
};

const MessageName = Schema.Struct({ name: Schema.String });
const decodeMessageName = Schema.decodeUnknownOption(MessageName);

type CachedToken = Option.Option<{ readonly token: string; readonly expiresAt: number }>;

/** The FCM message body: generic notification text plus string-only data. */
const fcmMessage = (message: OutboundPush) => {
  const payload = pushPayload(message);
  return {
    message: {
      token: message.token,
      notification: { title: payload.title, body: payload.body },
      data: payload.data,
      android: { priority: "HIGH" },
    },
  };
};

/** OAuth access tokens for the service account, refreshed shortly before expiry. */
const makeAccessTokens = Effect.fn("Fcm.accessTokens")(function* (
  client: HttpClient.HttpClient,
  account: FcmServiceAccount,
) {
  const key = yield* importServiceKey(account.private_key);
  const cached = yield* Ref.make<CachedToken>(Option.none());

  const fetchToken = Effect.fn("Fcm.fetchToken")(function* (now: number) {
    const assertion = yield* serviceAccountAssertion({ key, account, nowSeconds: now });
    const request = HttpClientRequest.post(account.token_uri ?? DEFAULT_TOKEN_URI).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bodyUrlParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    );
    const response = yield* client.execute(request).pipe(Effect.mapError(transportFailure));
    const body = yield* Effect.orElseSucceed(response.json, () => null);
    const decoded = decodeAccessToken(body);
    if (response.status !== 200 || Option.isNone(decoded)) {
      return yield* notAccepted({ status: response.status, detail: "oauth token" });
    }
    const expiresAt = now + decoded.value.expires_in;
    yield* Ref.set(cached, Option.some({ token: decoded.value.access_token, expiresAt }));
    return decoded.value.access_token;
  });

  const current = Effect.gen(function* () {
    const now = Math.floor((yield* Effect.clockWith((c) => c.currentTimeMillis)) / 1000);
    const stored = yield* Ref.get(cached);
    return Option.isSome(stored) && stored.value.expiresAt - REFRESH_MARGIN_SECONDS > now
      ? stored.value.token
      : yield* fetchToken(now);
  });
  return { current };
});

/** The accepted message's `name`, or `""` when the 2xx body lacks one. */
const acceptedName = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.map(
    Effect.orElseSucceed(response.json, () => null),
    (body) =>
      Option.getOrElse(
        Option.map(decodeMessageName(body), (m) => m.name),
        () => "",
      ),
  );

export const makeFcmPushSender = (
  config: FcmConfig,
): Effect.Effect<PushSenderService, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const tokens = yield* makeAccessTokens(client, Redacted.value(config.serviceAccount));
    const timeout = config.timeout ?? Duration.seconds(15);
    const base = Str.replace(trailingSlashes, "")(config.baseUrl ?? "https://fcm.googleapis.com");
    const url = `${base}/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`;

    const deliver = Effect.fn("FcmPushSender.deliver")(function* (message: OutboundPush) {
      const bearer = yield* tokens.current;
      const request = HttpClientRequest.post(url).pipe(
        HttpClientRequest.bearerToken(bearer),
        HttpClientRequest.acceptJson,
        HttpClientRequest.bodyJsonUnsafe(fcmMessage(message)),
      );
      const response = yield* client.execute(request).pipe(Effect.mapError(transportFailure));
      if (response.status >= 200 && response.status < 300) return yield* acceptedName(response);
      const body = yield* responseText(response);
      return yield* classifyFcmStatus({ status: response.status, body });
    });

    const send = Effect.fn("FcmPushSender.send")(function* (
      message: OutboundPush,
      opts: { readonly idempotencyKey: string },
    ) {
      const answer = yield* Effect.timeoutOption(deliver(message), timeout);
      if (Option.isNone(answer)) {
        return yield* PushNotAccepted.make({ cause: { timedOut: true } });
      }
      return {
        provider: FCM_PROVIDER,
        providerMessageId: answer.value === "" ? opts.idempotencyKey : answer.value,
      };
    });

    return PushSender.of({ enabled: true, vapidPublicKey: null, send });
  });

export const layerFcm = (
  config: FcmConfig,
): Layer.Layer<PushSender, never, HttpClient.HttpClient> =>
  Layer.effect(PushSender, makeFcmPushSender(config));
