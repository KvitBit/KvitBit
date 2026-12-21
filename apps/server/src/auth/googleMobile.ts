import { AUTH_CLIENT_IP_HEADER, type Auth } from "@kvitbit/adapters/auth";
import { OAuthProviderId } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as SqlClient from "effect/sql/SqlClient";
import { fromAuthPromise, withDrizzleSqlContext } from "./drizzleBridge";

const googleBasePath = "/api/auth/google-mobile";
const oauthBasePath = "/api/auth/oauth-mobile";
const googleFinishPath = `${googleBasePath}/finish`;
const oauthFinishPath = `${oauthBasePath}/finish`;
const finishPathFor = (provider: OAuthProviderId) =>
  provider === "google" ? googleFinishPath : oauthFinishPath;
const isFinishPath = (pathname: string) =>
  pathname === googleFinishPath || pathname === oauthFinishPath;
const callbackPrefix = "/api/auth/callback/";
const key = /^[A-Za-z0-9_-]{43}$/u;
const encodeKey = Schema.encodeEffect(Schema.Uint8ArrayFromBase64Url);
const newKey = () => encodeKey(crypto.getRandomValues(new Uint8Array(32)));
const digest = (value: string) =>
  Effect.flatMap(
    fromAuthPromise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    (hash) => encodeKey(new Uint8Array(hash)),
  );

const isOAuthProvider = Schema.is(OAuthProviderId);

const prepareInput = Schema.Struct({
  provider: Schema.optionalKey(OAuthProviderId),
  challenge: Schema.String,
  mode: Schema.Literals(["signin", "signup"]),
  invitationToken: Schema.optionalKey(Schema.String),
});
const storedPrepare = Schema.Struct({
  provider: OAuthProviderId,
  challenge: Schema.String,
  mode: Schema.Literals(["signin", "signup"]),
  invitationToken: Schema.optionalKey(Schema.String),
});
const prepareJson = Schema.fromJsonString(storedPrepare);

const storedFlow = Schema.Struct({
  provider: OAuthProviderId,
  challenge: Schema.String,
});
const flowJson = Schema.fromJsonString(storedFlow);

const exchangeInput = Schema.Struct({ code: Schema.String, verifier: Schema.String });
const privateHeaders = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

const nativeCallbackFor = (provider: OAuthProviderId) => `kvitbit://auth/${provider}`;

const redirect = (location: string, upstream?: Response) => {
  const headers = new Headers({ ...privateHeaders, location });
  for (const cookie of upstream?.headers.getSetCookie() ?? []) {
    headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 303, headers });
};

const notFound = () => new Response(null, { status: 404, headers: privateHeaders });

const invalid = () => new Response(null, { status: 400, headers: privateHeaders });

const knownMobileErrors = new Set([
  "google_email_not_authoritative",
  "google_invitation_email_mismatch",
  "oauth_email_not_verified",
  "oauth_invitation_email_mismatch",
]);

const browserError = (provider: OAuthProviderId, error?: string | null) => {
  const code =
    error !== null && error !== undefined && knownMobileErrors.has(error) ? error : provider;
  return redirect(`${nativeCallbackFor(provider)}?error=${code}`);
};

const storeTicket = Effect.fn("OAuthMobile.storeTicket")(function* (
  sql: SqlClient.SqlClient,
  identifier: string,
  value: string,
  lifetimeSeconds: number,
) {
  const ticket = yield* newKey();
  const ticketHash = yield* digest(ticket);
  yield* sql`
    WITH expired AS (
      DELETE FROM auth_ceremonies WHERE kind = 'oauth_mobile' AND expires_at <= now()
    )
    INSERT INTO auth_ceremonies (id, kind, payload, expires_at)
    VALUES (${`${identifier}:${ticketHash}`}, 'oauth_mobile', ${value},
      now() + ${lifetimeSeconds} * interval '1 second')
  `;
  return ticket;
});

const consumeTicket = Effect.fn("OAuthMobile.consumeTicket")(function* (
  sql: SqlClient.SqlClient,
  ticket: string,
  identifier: string,
) {
  const ticketHash = yield* digest(ticket);
  const [ceremony] = yield* sql<{ readonly payload: string }>`
    DELETE FROM auth_ceremonies
    WHERE id = ${`${identifier}:${ticketHash}`}
      AND kind = 'oauth_mobile'
      AND expires_at > now()
    RETURNING payload
  `;
  if (ceremony !== undefined) return ceremony.payload;
  // Expand-phase fallback for pre-cutover in-flight mobile OAuth rows in auth.verification.
  const [legacy] = yield* sql<{ readonly value: string }>`
    DELETE FROM auth.verification
    WHERE id = ${`google-mobile:${ticketHash}`}
      AND identifier = ${identifier}
      AND expires_at > now()
    RETURNING value
  `;
  return legacy?.value;
});

const prepare = Effect.fn("OAuthMobile.prepare")(function* (
  sql: SqlClient.SqlClient,
  enabledProviders: ReadonlySet<OAuthProviderId>,
  request: Request,
  forcedProvider?: OAuthProviderId,
) {
  const input = yield* fromAuthPromise(() => request.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(prepareInput)),
    Effect.option,
  );
  if (input._tag === "None" || !key.test(input.value.challenge)) return invalid();
  const provider = forcedProvider ?? input.value.provider ?? "google";
  if (!enabledProviders.has(provider)) return invalid();
  const value = yield* Schema.encodeEffect(prepareJson)({
    provider,
    challenge: input.value.challenge,
    mode: input.value.mode,
    ...(input.value.invitationToken === undefined
      ? undefined
      : { invitationToken: input.value.invitationToken }),
  });
  const ticket = yield* storeTicket(sql, "google-mobile:prepare", value, 60);
  return Response.json({ ticket }, { headers: privateHeaders });
});

const socialRequestBody = Schema.fromJsonString(
  Schema.Struct({
    provider: OAuthProviderId,
    callbackURL: Schema.String,
    errorCallbackURL: Schema.String,
    requestSignUp: Schema.Boolean,
    additionalData: Schema.optionalKey(Schema.Struct({ invitationToken: Schema.String })),
  }),
);

const start = Effect.fn("OAuthMobile.start")(function* (
  auth: Pick<Auth, "handler">,
  sql: SqlClient.SqlClient,
  origin: string,
  request: Request,
  url: URL,
  fallbackProvider: OAuthProviderId,
) {
  const ticket = url.searchParams.get("ticket");
  if (ticket === null || !key.test(ticket)) return browserError(fallbackProvider);
  const stored = yield* consumeTicket(sql, ticket, "google-mobile:prepare");
  if (stored === undefined) return browserError(fallbackProvider);
  const { provider, challenge, mode, invitationToken } =
    yield* Schema.decodeEffect(prepareJson)(stored);
  const finish = new URL(finishPathFor(provider), origin);
  const flowValue = yield* Schema.encodeEffect(flowJson)({ provider, challenge });
  const flow = yield* storeTicket(sql, "google-mobile:flow", flowValue, 600);
  finish.searchParams.set("flow", flow);
  const headers = new Headers({ origin, "content-type": "application/json" });
  for (const name of ["accept-language", AUTH_CLIENT_IP_HEADER]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const body = yield* Schema.encodeEffect(socialRequestBody)({
    provider,
    callbackURL: finish.href,
    errorCallbackURL: finish.href,
    requestSignUp: mode === "signup",
    ...(invitationToken === undefined ? undefined : { additionalData: { invitationToken } }),
  });
  const response = yield* withDrizzleSqlContext(() =>
    auth.handler(
      new Request(new URL("/api/auth/sign-in/social", origin).href, {
        method: "POST",
        headers,
        body,
      }),
    ),
  );
  const location = response.headers.get("location");
  if (!response.ok || location === null) return browserError(provider);
  return redirect(location, response);
});

const providerFromCallbackPath = (pathname: string): OAuthProviderId | undefined => {
  if (!Str.startsWith(callbackPrefix)(pathname)) return undefined;
  const candidate = Str.slice(callbackPrefix.length)(pathname);
  return isOAuthProvider(candidate) ? candidate : undefined;
};

const webErrorRedirect = (provider: OAuthProviderId, response: Response) =>
  redirect(
    provider === "google"
      ? "/sign-in?googleAuth=failed"
      : `/sign-in?oauthAuth=failed&provider=${provider}`,
    response,
  );

const complete = Effect.fn("OAuthMobile.complete")(function* (
  auth: Pick<Auth, "handler">,
  sql: SqlClient.SqlClient,
  origin: string,
  request: Request,
  provider: OAuthProviderId,
) {
  const response = yield* withDrizzleSqlContext(() => auth.handler(request));
  const location = response.headers.get("location");
  if (location === null) return response;
  const destination = new URL(location, origin);
  if (destination.origin !== origin) return response;
  if (destination.pathname === "/api/auth/error" && destination.searchParams.has("error")) {
    return webErrorRedirect(provider, response);
  }
  if (!isFinishPath(destination.pathname)) return response;
  const flow = destination.searchParams.get("flow");
  if (flow === null || !key.test(flow)) return browserError(provider);
  const stored = yield* consumeTicket(sql, flow, "google-mobile:flow");
  if (stored === undefined) return browserError(provider);
  const { challenge } = yield* Schema.decodeEffect(flowJson)(stored);
  const error = destination.searchParams.get("error");
  if (error !== null) return browserError(provider, error);
  // Better Auth emits a fresh bearer only after a successful callback.
  const token = response.headers.get("set-auth-token");
  if (token === null || token === "") return browserError(provider);
  const code = yield* storeTicket(sql, `google-mobile:exchange:${challenge}`, token, 60);
  return redirect(`${nativeCallbackFor(provider)}?code=${code}`);
});

const exchange = Effect.fn("OAuthMobile.exchange")(function* (
  sql: SqlClient.SqlClient,
  request: Request,
) {
  const parsed = yield* fromAuthPromise(() => request.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(exchangeInput)),
    Effect.option,
  );
  if (parsed._tag === "None") return invalid();
  const { code, verifier } = parsed.value;
  if (!(key.test(code) && key.test(verifier))) return invalid();
  const challenge = yield* digest(verifier);
  const token = yield* consumeTicket(sql, code, `google-mobile:exchange:${challenge}`);
  if (token === undefined) return invalid();
  return Response.json({}, { headers: { ...privateHeaders, "set-auth-token": token } });
});

export const makeOAuthMobileHandler =
  ({
    auth,
    sql,
    origin,
    enabledProviders,
  }: {
    readonly auth: Pick<Auth, "handler">;
    readonly sql: SqlClient.SqlClient;
    readonly origin: string;
    readonly enabledProviders: ReadonlySet<OAuthProviderId>;
  }) =>
  (request: Request): Effect.Effect<Response> => {
    const url = new URL(request.url);
    const operation = routeOAuthMobile(auth, sql, origin, enabledProviders, request, url);
    return Effect.orElseSucceed(
      operation,
      () => new Response(null, { status: 503, headers: privateHeaders }),
    );
  };

/** Backwards-compatible alias kept for existing server imports. */
export const makeGoogleMobileHandler = ({
  auth,
  sql,
  origin,
}: {
  readonly auth: Pick<Auth, "handler">;
  readonly sql: SqlClient.SqlClient;
  readonly origin: string;
}) =>
  makeOAuthMobileHandler({
    auth,
    sql,
    origin,
    enabledProviders: new Set<OAuthProviderId>(["google"]),
  });

function routeOAuthMobile(
  auth: Pick<Auth, "handler">,
  sql: SqlClient.SqlClient,
  origin: string,
  enabledProviders: ReadonlySet<OAuthProviderId>,
  request: Request,
  url: URL,
) {
  const callbackProvider = providerFromCallbackPath(url.pathname);
  if (isEnabledCallback(callbackProvider, enabledProviders, request.method)) {
    return complete(auth, sql, origin, request, callbackProvider);
  }
  if (request.method === "GET") return routeOAuthGet(auth, sql, origin, request, url);
  if (request.method === "POST") return routeOAuthPost(sql, enabledProviders, request, url);
  return Effect.succeed(notFound());
}

function isEnabledCallback(
  provider: OAuthProviderId | undefined,
  enabledProviders: ReadonlySet<OAuthProviderId>,
  method: string,
): provider is OAuthProviderId {
  return method === "GET" && provider !== undefined && enabledProviders.has(provider);
}

function requestedProvider(url: URL): OAuthProviderId {
  const requested = url.searchParams.get("provider");
  return requested !== null && isOAuthProvider(requested) ? requested : "google";
}

function routeOAuthGet(
  auth: Pick<Auth, "handler">,
  sql: SqlClient.SqlClient,
  origin: string,
  request: Request,
  url: URL,
) {
  if (url.pathname === `${googleBasePath}/start`) {
    return start(auth, sql, origin, request, url, "google");
  }
  if (url.pathname === `${oauthBasePath}/start`) {
    return start(auth, sql, origin, request, url, requestedProvider(url));
  }
  return Effect.succeed(notFound());
}

function routeOAuthPost(
  sql: SqlClient.SqlClient,
  enabledProviders: ReadonlySet<OAuthProviderId>,
  request: Request,
  url: URL,
) {
  if (url.pathname === `${googleBasePath}/prepare`) {
    return prepare(sql, enabledProviders, request, "google");
  }
  if (url.pathname === `${oauthBasePath}/prepare`) {
    return prepare(sql, enabledProviders, request);
  }
  if (
    url.pathname === `${googleBasePath}/exchange` ||
    url.pathname === `${oauthBasePath}/exchange`
  ) {
    return exchange(sql, request);
  }
  return Effect.succeed(notFound());
}
