import type { Auth } from "@kvitbit/adapters/auth";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { fromAuthPromise, withDrizzleSqlContext } from "./drizzleBridge";

const basePath = "/api/auth/google-mobile";
const callbackPath = "/api/auth/callback/google";
const finishPath = `${basePath}/finish`;
const nativeCallback = "kvitbit://auth/google";
const key = /^[A-Za-z0-9_-]{43}$/u;
const encodeKey = Schema.encodeEffect(Schema.Uint8ArrayFromBase64Url);
const newKey = () => encodeKey(crypto.getRandomValues(new Uint8Array(32)));
const digest = (value: string) =>
  Effect.flatMap(
    fromAuthPromise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    (hash) => encodeKey(new Uint8Array(hash)),
  );

const prepareInput = Schema.Struct({
  challenge: Schema.String,
  mode: Schema.Literals(["signin", "signup"]),
  invitationToken: Schema.optionalKey(Schema.String),
});
const prepareJson = Schema.fromJsonString(prepareInput);
const exchangeInput = Schema.Struct({ code: Schema.String, verifier: Schema.String });
const privateHeaders = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

const redirect = (location: string, upstream?: Response) => {
  const headers = new Headers({ ...privateHeaders, location });
  for (const cookie of upstream?.headers.getSetCookie() ?? []) {
    headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 303, headers });
};

const invalid = () => new Response(null, { status: 400, headers: privateHeaders });
const browserError = (error?: string | null) => {
  const code =
    error === "google_email_not_authoritative" || error === "google_invitation_email_mismatch"
      ? error
      : "google";
  return redirect(`${nativeCallback}?error=${code}`);
};

const storeTicket = Effect.fn("GoogleMobile.storeTicket")(function* (
  sql: SqlClient.SqlClient,
  identifier: string,
  value: string,
  lifetimeSeconds: number,
) {
  const ticket = yield* newKey();
  const ticketHash = yield* digest(ticket);
  yield* sql`
    WITH expired AS (
      DELETE FROM auth.verification WHERE expires_at <= now() AND id LIKE 'google-mobile:%'
    )
    INSERT INTO auth.verification (id, identifier, value, expires_at)
    VALUES (${`google-mobile:${ticketHash}`}, ${identifier}, ${value},
      now() + ${lifetimeSeconds} * interval '1 second')
  `;
  return ticket;
});

const consumeTicket = Effect.fn("GoogleMobile.consumeTicket")(function* (
  sql: SqlClient.SqlClient,
  ticket: string,
  identifier: string,
) {
  const ticketHash = yield* digest(ticket);
  const [row] = yield* sql<{ readonly value: string }>`
    DELETE FROM auth.verification
    WHERE id = ${`google-mobile:${ticketHash}`}
      AND identifier = ${identifier}
      AND expires_at > now()
    RETURNING value
  `;
  return row?.value;
});

const prepare = Effect.fn("GoogleMobile.prepare")(function* (
  sql: SqlClient.SqlClient,
  request: Request,
) {
  const input = yield* fromAuthPromise(() => request.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(prepareInput)),
    Effect.option,
  );
  if (input._tag === "None" || !key.test(input.value.challenge)) return invalid();
  const value = yield* Schema.encodeEffect(prepareJson)(input.value);
  const ticket = yield* storeTicket(sql, "google-mobile:prepare", value, 60);
  return Response.json({ ticket }, { headers: privateHeaders });
});

const socialRequestBody = Schema.fromJsonString(
  Schema.Struct({
    provider: Schema.Literal("google"),
    callbackURL: Schema.String,
    errorCallbackURL: Schema.String,
    requestSignUp: Schema.Boolean,
    additionalData: Schema.optionalKey(Schema.Struct({ invitationToken: Schema.String })),
  }),
);

const start = Effect.fn("GoogleMobile.start")(function* (
  auth: Pick<Auth, "handler">,
  sql: SqlClient.SqlClient,
  origin: string,
  request: Request,
  url: URL,
) {
  const ticket = url.searchParams.get("ticket");
  if (ticket === null || !key.test(ticket)) return browserError();
  const stored = yield* consumeTicket(sql, ticket, "google-mobile:prepare");
  if (stored === undefined) return browserError();
  const { challenge, mode, invitationToken } = yield* Schema.decodeEffect(prepareJson)(stored);
  const finish = new URL(finishPath, origin);
  const flow = yield* storeTicket(sql, "google-mobile:flow", challenge, 600);
  finish.searchParams.set("flow", flow);
  const headers = new Headers({ origin, "content-type": "application/json" });
  for (const name of ["accept-language", "x-forwarded-for"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const body = yield* Schema.encodeEffect(socialRequestBody)({
    provider: "google",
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
  if (!response.ok || location === null) return browserError();
  return redirect(location, response);
});

const complete = Effect.fn("GoogleMobile.complete")(function* (
  auth: Pick<Auth, "handler">,
  sql: SqlClient.SqlClient,
  origin: string,
  request: Request,
) {
  const response = yield* withDrizzleSqlContext(() => auth.handler(request));
  const location = response.headers.get("location");
  if (location === null) return response;
  const destination = new URL(location, origin);
  if (destination.origin !== origin) return response;
  if (destination.pathname === "/api/auth/error" && destination.searchParams.has("error")) {
    return redirect("/sign-in?googleAuth=failed", response);
  }
  if (destination.pathname !== finishPath) return response;
  const flow = destination.searchParams.get("flow");
  if (flow === null || !key.test(flow)) return browserError();
  const challenge = yield* consumeTicket(sql, flow, "google-mobile:flow");
  if (challenge === undefined) return browserError();
  const error = destination.searchParams.get("error");
  if (error !== null) return browserError(error);
  // Better Auth emits a fresh bearer only after a successful callback.
  const token = response.headers.get("set-auth-token");
  if (token === null || token === "") return browserError();
  const code = yield* storeTicket(sql, `google-mobile:exchange:${challenge}`, token, 60);
  return redirect(`${nativeCallback}?code=${code}`);
});

const exchange = Effect.fn("GoogleMobile.exchange")(function* (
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

export const makeGoogleMobileHandler =
  ({
    auth,
    sql,
    origin,
  }: {
    readonly auth: Pick<Auth, "handler">;
    readonly sql: SqlClient.SqlClient;
    readonly origin: string;
  }) =>
  (request: Request): Effect.Effect<Response> => {
    const url = new URL(request.url);
    const operation = routeGoogleMobile(auth, sql, origin, request, url);
    return Effect.orElseSucceed(
      operation,
      () => new Response(null, { status: 503, headers: privateHeaders }),
    );
  };

function routeGoogleMobile(
  auth: Pick<Auth, "handler">,
  sql: SqlClient.SqlClient,
  origin: string,
  request: Request,
  url: URL,
) {
  if (request.method === "GET") {
    if (url.pathname === callbackPath) return complete(auth, sql, origin, request);
    if (url.pathname === `${basePath}/start`) return start(auth, sql, origin, request, url);
  }
  if (request.method === "POST") {
    if (url.pathname === `${basePath}/prepare`) return prepare(sql, request);
    if (url.pathname === `${basePath}/exchange`) return exchange(sql, request);
  }
  return Effect.succeed(invalid());
}
