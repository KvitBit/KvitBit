/**
 * Firebase Cloud Messaging HTTP v1 transport. In GCP (Cloud Run / Compute Engine), OAuth access
 * tokens come from the instance metadata server via ADC. When a static service-account key is
 * supplied (local or non-GCP use), a JWT (RS256, WebCrypto) is exchanged instead. FCM delivers
 * to Android and to iOS apps that register an FCM token (APNs through Firebase).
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
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SynchronizedRef from "effect/SynchronizedRef";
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
  /** Static service-account key for local or non-GCP use; omit to use Cloud Run / GCE ADC. */
  readonly serviceAccount?: Redacted.Redacted<FcmServiceAccount>;
  /** Defaults to `https://fcm.googleapis.com`. */
  readonly baseUrl?: string;
  /** Metadata server token URL for ADC; defaults to `FCM_METADATA_TOKEN_URL`. */
  readonly metadataTokenUrl?: string;
  readonly timeout?: Duration.Input;
}

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
/** Metadata server endpoint for Cloud Run / GCE ADC tokens scoped to FCM. */
export const FCM_METADATA_TOKEN_URL = `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=${encodeURIComponent(SCOPE)}`;
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const TOKEN_LIFETIME_SECONDS = 3600;
const REFRESH_MARGIN_SECONDS = 300;
const METADATA_REFRESH_MARGIN_SECONDS = 60;
const pemArmor = /-----[A-Z ]+-----|\s+/g;
const trailingSlashes = /\/+$/;

const AccessToken = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.Finite,
});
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
  decodeFcmError(body).pipe(
    Option.flatMap((b) =>
      Option.orElse(
        Arr.findFirst(b.error.details ?? [], (d) => d.errorCode !== undefined).pipe(
          Option.flatMap((d) => Option.fromNullishOr(d.errorCode)),
        ),
        () => Option.fromNullishOr(b.error.status),
      ),
    ),
    Option.getOrUndefined,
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

interface StoredToken {
  readonly token: string;
  readonly refreshAt: number;
}
type CachedToken = Option.Option<StoredToken>;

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

const decodeTokenResponse = Effect.fn("Fcm.decodeTokenResponse")(function* (
  response: HttpClientResponse.HttpClientResponse,
  detail: string,
  now: number,
  refreshMarginSeconds: number,
) {
  const body = yield* Effect.orElseSucceed(response.json, () => null);
  const decoded = decodeAccessToken(body);
  if (response.status !== 200 || Option.isNone(decoded)) {
    return yield* notAccepted({ status: response.status, detail });
  }
  return {
    token: decoded.value.access_token,
    refreshAt: now + decoded.value.expires_in - refreshMarginSeconds,
  } satisfies StoredToken;
});

/** Shared token cache: concurrent callers share one refresh and 401s can invalidate. */
const makeCachedTokens = Effect.fn("Fcm.cachedTokens")(function* (
  fetchToken: (now: number) => Effect.Effect<StoredToken, PushSendError>,
) {
  const cached = yield* SynchronizedRef.make<CachedToken>(Option.none());

  const current = SynchronizedRef.modifyEffect(
    cached,
    Effect.fnUntraced(function* (stored) {
      const now = Math.floor((yield* Effect.clockWith((c) => c.currentTimeMillis)) / 1000);
      if (Option.isSome(stored) && stored.value.refreshAt > now) {
        return [stored.value.token, stored] as const;
      }
      const next = yield* fetchToken(now);
      return [next.token, Option.some(next)] as const;
    }),
  );

  const invalidate = (token: string) =>
    SynchronizedRef.update(
      cached,
      Option.filter((stored) => stored.token !== token),
    );

  return { current, invalidate };
});

/** OAuth access tokens via static service-account JWT (local / non-GCP use). */
const makeServiceAccountTokens = Effect.fn("Fcm.serviceAccountTokens")(function* (
  client: HttpClient.HttpClient,
  account: FcmServiceAccount,
) {
  const key = yield* importServiceKey(account.private_key);
  return yield* makeCachedTokens(
    Effect.fn("Fcm.fetchServiceAccountToken")(function* (now: number) {
      const assertion = yield* serviceAccountAssertion({ key, account, nowSeconds: now });
      const request = HttpClientRequest.post(account.token_uri ?? DEFAULT_TOKEN_URI).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bodyUrlParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
      );
      const response = yield* client.execute(request).pipe(Effect.mapError(transportFailure));
      return yield* decodeTokenResponse(response, "oauth token", now, REFRESH_MARGIN_SECONDS);
    }),
  );
});

/** OAuth access tokens via Cloud Run / GCE metadata server ADC. */
const makeMetadataTokens = (client: HttpClient.HttpClient, tokenUrl: string) =>
  makeCachedTokens(
    Effect.fn("Fcm.fetchMetadataToken")(function* (now: number) {
      const request = HttpClientRequest.get(tokenUrl).pipe(
        HttpClientRequest.setHeader("Metadata-Flavor", "Google"),
        HttpClientRequest.acceptJson,
      );
      const response = yield* client.execute(request).pipe(Effect.mapError(transportFailure));
      return yield* decodeTokenResponse(
        response,
        "metadata token",
        now,
        METADATA_REFRESH_MARGIN_SECONDS,
      );
    }),
  );

/** The accepted message's `name`, or `""` when the 2xx body lacks one. */
const acceptedName = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.orElseSucceed(() => null),
    Effect.map((body) =>
      decodeMessageName(body).pipe(
        Option.map((m) => m.name),
        Option.getOrElse(() => ""),
      ),
    ),
  );

interface AccessTokens {
  readonly current: Effect.Effect<string, PushSendError>;
  readonly invalidate: (token: string) => Effect.Effect<void>;
}

const makeTokensForConfig = (
  client: HttpClient.HttpClient,
  config: FcmConfig,
): Effect.Effect<AccessTokens> =>
  config.serviceAccount !== undefined
    ? makeServiceAccountTokens(client, Redacted.value(config.serviceAccount))
    : makeMetadataTokens(client, config.metadataTokenUrl ?? FCM_METADATA_TOKEN_URL);

const makeDeliver = (client: HttpClient.HttpClient, url: string, tokens: AccessTokens) =>
  Effect.fn("FcmPushSender.deliver")(function* (message: OutboundPush) {
    const bearer = yield* tokens.current;
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.bearerToken(bearer),
      HttpClientRequest.acceptJson,
      HttpClientRequest.bodyJsonUnsafe(fcmMessage(message)),
    );
    const response = yield* client.execute(request).pipe(Effect.mapError(transportFailure));
    if (response.status >= 200 && response.status < 300) return yield* acceptedName(response);
    if (response.status === 401) yield* tokens.invalidate(bearer);
    const body = yield* responseText(response);
    return yield* classifyFcmStatus({ status: response.status, body });
  });

export const makeFcmPushSender = (
  config: FcmConfig,
): Effect.Effect<PushSenderService, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const tokens = yield* makeTokensForConfig(client, config);
    const timeout = config.timeout ?? Duration.seconds(15);
    const base = Str.replace(trailingSlashes, "")(config.baseUrl ?? "https://fcm.googleapis.com");
    const deliver = makeDeliver(
      client,
      `${base}/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`,
      tokens,
    );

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

    return PushSender.of({
      enabled: true,
      transports: { fcm: true, webPush: false },
      vapidPublicKey: null,
      send,
    });
  });

export const layerFcm = (
  config: FcmConfig,
): Layer.Layer<PushSender, never, HttpClient.HttpClient> =>
  Layer.effect(PushSender, makeFcmPushSender(config));
