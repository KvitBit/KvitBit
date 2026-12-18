/**
 * Better Auth configuration (http-mcp-contracts sections 2.1, 2.5-2.7, 6.2).
 *
 * `makeAuth` builds the instance apps/server mounts at `/api/auth/*`: email and password with
 * required verification, magic link, passkeys, `bearer` sessions for the mobile client, email
 * change and guarded account deletion, the `apiKey` plugin as storage for `kvb_` keys with none
 * of its routes exposed, and the OAuth 2.1 provider for MCP (opaque tokens, PKCE S256, required
 * `state` and `resource`, the `kvitbit:` scopes). Every row id is a UUIDv7. The bot-protected
 * endpoints of section 2.6 get an ALTCHA check, then a per-email rate limit, before anything else.
 *
 * Clients register through a Client ID Metadata Document (an HTTPS `client_id`, the preferred
 * path of section 6.2 step 4, `@better-auth/cimd`) or dynamic client registration.
 *
 * Not wired yet: the `expo` plugin of section 2.7 (`@better-auth/expo` is not a dependency).
 */
import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { type ClientMetadataResourceFetch, oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import {
  type BotScope,
  OAUTH_ACCESS_TOKEN_SECONDS,
  OAUTH_DEFAULT_SCOPE,
  OAUTH_GRANT_TYPES,
  OAUTH_PROVIDERS,
  OAUTH_REFRESH_REUSE_SECONDS,
  OAUTH_REFRESH_TOKEN_SECONDS,
  OAUTH_SCOPES_SUPPORTED,
  OAUTH_TOKEN_ENDPOINT_AUTH_METHODS,
} from "@kvitbit/api-contract";
import {
  account,
  apikey,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthClientResource,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
  passkey as passkeyTable,
  rateLimit,
  session,
  user,
  verification,
} from "@kvitbit/db/schema";
import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth, type User } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getAuthoritativeSessionFromCtx,
  getOAuthState,
  sensitiveSessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { parseSessionOutput } from "better-auth/db";
import { bearer, genericOAuth, magicLink } from "better-auth/plugins";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { BotProtection } from "../altcha";
import { API_KEY_PREFIX } from "./api-key";
import type { EmailRateLimiter } from "./email-rate-limit";
import { googleEmailAllowed } from "./google-email";
import { generateId } from "./ids";

/** The Better Auth tables of `@kvitbit/db`, keyed by the model names the adapter looks up. */
export const authTables = {
  user,
  session,
  account,
  verification,
  rateLimit,
  apikey,
  passkey: passkeyTable,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  oauthAccessToken,
  oauthResource,
  oauthClientResource,
  oauthClientAssertion,
} as const;

/** Better Auth paths that need a bot proof, and the scope each one signs (section 2.6). */
export const BOT_PROTECTED_PATHS: Readonly<Record<string, BotScope>> = {
  "/sign-up/email": "sign_up",
  "/sign-in/email": "sign_in",
  "/sign-in/magic-link": "magic_link",
  "/request-password-reset": "password_reset",
};

/** Header carrying the base64 ALTCHA payload. */
export const BOT_PROOF_HEADER = "x-altcha";

type Sender<Data> = (data: Data, request?: Request) => Promise<void>;
interface LinkData {
  readonly url: string;
  readonly token: string;
}

/** A before hook in Better Auth's native plugin form: dispatch keeps its return value. */
export type BeforeHook = NonNullable<NonNullable<BetterAuthPlugin["hooks"]>["before"]>[number];

type AfterHook = NonNullable<NonNullable<BetterAuthPlugin["hooks"]>["after"]>[number];

/** Account changes that always send a security email (ADR-0009). */
export type SecurityEvent = "password_changed" | "passkey_added" | "account_deleted";
export interface SecurityNotice {
  readonly event: SecurityEvent;
  readonly user: { readonly id: string; readonly email: string };
}

export interface OAuthPairCredentials {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
}

export interface ChatGptOAuthCredentials extends OAuthPairCredentials {
  /** Override for OpenAI's OIDC discovery URL (defaults to `https://auth.openai.com/.well-known/openid-configuration`). */
  readonly discoveryUrl?: string | undefined;
}

export interface AuthConfig {
  /** Public origin Better Auth runs under, e.g. `https://kvitbit.example`. */
  readonly baseURL: string;
  readonly secret: Redacted.Redacted<string>;
  readonly googleOAuth?: OAuthPairCredentials | undefined;
  readonly githubOAuth?: OAuthPairCredentials | undefined;
  readonly gitlabOAuth?: OAuthPairCredentials | undefined;
  readonly chatgptOAuth?: ChatGptOAuthCredentials | undefined;
  readonly lockSignInMethods?: (userId: string) => Promise<void>;
  readonly verifyGoogleInvitation?: (token: string, email: string) => Promise<boolean>;
  readonly verifyOAuthInvitation?: (token: string, email: string) => Promise<boolean>;
  /** A Drizzle Postgres database over the `@kvitbit/db` schema. */
  readonly db: Parameters<typeof drizzleAdapter>[0];
  /** Passkey relying party id: the host (section 2.7). */
  readonly rpID: string;
  readonly rpName?: string;
  /**
   * Origins allowed for cookie writes and passkey ceremonies (rule A5); the `baseURL` origin is
   * always trusted.
   */
  readonly trustedOrigins?: ReadonlyArray<string>;
  readonly sendVerificationEmail: Sender<LinkData & { readonly user: User }>;
  readonly sendResetPassword: Sender<LinkData & { readonly user: User }>;
  readonly sendMagicLink: Sender<LinkData & { readonly email: string }>;
  /** Sent to the current address when a verified user asks to change it (flow 1.8). */
  readonly sendChangeEmailConfirmation: Sender<
    LinkData & { readonly user: User; readonly newEmail: string }
  >;
  /**
   * Account deletion guard (flow 1.9): rejects (throw an `APIError`) while the user still owns a
   * Workspace. Runs before Better Auth deletes anything.
   */
  readonly beforeDeleteUser: (user: User, request?: Request) => Promise<void>;
  /**
   * Sent after a committed password change or reset, passkey registration or account deletion.
   * Failures are logged and never fail the auth response.
   */
  readonly sendSecurityNotice: (notice: SecurityNotice, request?: Request) => Promise<void>;
  /** OAuth sign-in and consent pages of the web app (flow 10.8). */
  readonly oauthLoginPage: string;
  readonly oauthConsentPage: string;
  /** The MCP resource URL (`https://<host>/mcp`) every token is bound to (RFC 8707). */
  readonly mcpResource: string;
  /**
   * Transport for fetching Client ID Metadata Documents. Defaults to the cimd package's Node
   * fetch, which resolves DNS once, refuses private addresses and never follows redirects.
   */
  readonly fetchClientMetadata?: ClientMetadataResourceFetch | undefined;
  /** Bot protection for `BOT_PROTECTED_PATHS`; a self-host opt-out passes `NoopBotProtection`. */
  readonly botProtection: BotProtection["Service"];
  /** Per-email limit for `BOT_PROTECTED_PATHS` (`makeEmailRateLimiter`). */
  readonly emailRateLimiter: EmailRateLimiter;
  /** Further before hooks (invitation lock, ...), run after the guards with native semantics. */
  readonly beforeHooks?: ReadonlyArray<BeforeHook> | undefined;
}

/**
 * The `apiKey` plugin with the Kvitbit columns of `auth.apikey` (Workspace binding, creator,
 * access mode, scopes) added to its schema. The plugin never writes them, and its routes are
 * disabled, so declaring them only keeps Better Auth's schema check (`validateSchema`) on.
 */
const apiKeyPlugin = () => {
  const plugin = apiKey({ defaultPrefix: API_KEY_PREFIX, enableMetadata: true });
  return {
    ...plugin,
    schema: {
      ...plugin.schema,
      apikey: {
        ...plugin.schema.apikey,
        fields: {
          ...plugin.schema.apikey.fields,
          workspaceId: { type: "string", required: true, input: false } as const,
          createdBy: { type: "string", required: true, input: false } as const,
          access: { type: "string", required: true, input: false } as const,
          scopes: { type: "string[]", required: true, input: false } as const,
        },
      },
    },
  };
};

/**
 * Every route the `apiKey` plugin registers. Better Auth has no switch for them, so they are
 * all disabled: apps/server issues and checks keys itself (`./api-key`), and the plugin only
 * contributes its schema.
 */
export const API_KEY_PLUGIN_PATHS: ReadonlyArray<string> = Arr.map(
  Rec.values(apiKeyPlugin().endpoints),
  (endpoint) => endpoint.path,
);

const failureOf = <E>(exit: Exit.Exit<unknown, E>): E | undefined => {
  if (Exit.isSuccess(exit)) return undefined;
  return Arr.findFirst(exit.cause.reasons, (reason) => reason._tag === "Fail").pipe(
    Option.map((reason) => reason.error),
    Option.getOrUndefined,
  );
};

const unavailable = (what: string) =>
  new APIError(
    "SERVICE_UNAVAILABLE",
    { _tag: "Unavailable", code: "Unavailable", message: `${what} is unavailable.` },
    { "Retry-After": "5" },
  );

const isBotProtected = (ctx: { readonly path?: string }) =>
  ctx.path !== undefined && ctx.path in BOT_PROTECTED_PATHS;

// Better Auth requires a Promise and handles rejected APIErrors itself.
const runAuthPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

const isNonEmptyString = Schema.is(Schema.NonEmptyString);
const isString = Schema.is(Schema.String);

const metadataUrl = (input: string | URL | Request): string => {
  if (isString(input)) return input;
  return input instanceof URL ? input.href : input.url;
};

/**
 * 5 per minute per email across the bot-protected paths, after the proof passed; 429
 * `RateLimited` with `Retry-After`.
 */
export const emailRateLimitHook = (limiter: EmailRateLimiter): BeforeHook => ({
  matcher: isBotProtected,
  handler: createAuthMiddleware((ctx) =>
    runAuthPromise(
      Effect.gen(function* () {
        const email: unknown = ctx.body?.email;
        if (!isNonEmptyString(email)) return;
        const exit = yield* Effect.exit(limiter.consume(email));
        if (Exit.isFailure(exit)) return yield* Effect.fail(unavailable("Rate limiting"));
        if (exit.value.allowed) return;
        const seconds = exit.value.retryAfterSeconds;
        return yield* Effect.fail(
          new APIError(
            "TOO_MANY_REQUESTS",
            { _tag: "RateLimited", code: "RateLimited", retryAfterSeconds: seconds },
            { "Retry-After": String(seconds) },
          ),
        );
      }),
    ),
  ),
});

/**
 * Verifies the `x-altcha` proof for `BOT_PROTECTED_PATHS` before Better Auth runs any side
 * effect. A bad proof answers 400 `InvalidBotProof`; a store outage answers 503 with
 * `Retry-After: 5` and never fails open (rules B2, B3, B6).
 */
export const botProtectionHook = (botProtection: BotProtection["Service"]): BeforeHook => ({
  matcher: isBotProtected,
  handler: createAuthMiddleware((ctx) =>
    runAuthPromise(
      Effect.gen(function* () {
        const scope = BOT_PROTECTED_PATHS[ctx.path];
        if (scope === undefined) return;
        const payload = ctx.headers?.get(BOT_PROOF_HEADER) ?? "";
        const exit = yield* Effect.exit(botProtection.verify(scope, payload));
        if (Exit.isSuccess(exit)) return;
        if (failureOf(exit)?._tag === "InvalidBotProof") {
          return yield* Effect.fail(
            new APIError("BAD_REQUEST", {
              _tag: "InvalidBotProof",
              code: "InvalidBotProof",
              message: "Bot protection proof is missing, expired or invalid.",
            }),
          );
        }
        return yield* Effect.fail(unavailable("Bot protection"));
      }),
    ),
  ),
});

const invalidRequest = (description: string) =>
  new APIError("BAD_REQUEST", { error: "invalid_request", error_description: description });

const isObject = Schema.is(Schema.ObjectKeyword);
const decodeAuthorizeParams = Schema.decodeUnknownOption(
  Schema.Struct({
    state: Schema.optionalKey(Schema.Unknown),
    resource: Schema.optionalKey(Schema.Unknown),
  }),
);

const acceptsClientAuth = Schema.is(Schema.Literals(OAUTH_TOKEN_ENDPOINT_AUTH_METHODS));

const clientAuthDescription = `token_endpoint_auth_method must be one of ${Arr.join(OAUTH_TOKEN_ENDPOINT_AUTH_METHODS, ", ")}`;

/**
 * Section 6.2 step 5: an authorization request needs a non-empty `state` and
 * `resource=<mcpResource>`. The provider treats both as optional, so this hook enforces them.
 */
export const oauthAuthorizeHook = (mcpResource: string): BeforeHook => ({
  matcher: (ctx) => ctx.path === "/oauth2/authorize",
  handler: createAuthMiddleware((ctx) =>
    runAuthPromise(
      Effect.gen(function* () {
        const raw = ctx.method === "POST" && isObject(ctx.body) ? ctx.body : ctx.query;
        const params = decodeAuthorizeParams(raw).pipe(Option.getOrUndefined);
        if (!isNonEmptyString(params?.state)) {
          return yield* Effect.fail(invalidRequest("state is required"));
        }
        const resource = params?.resource;
        const resources = Arr.isArray(resource) ? resource : [resource];
        if (resources.length !== 1 || resources[0] !== mcpResource) {
          return yield* Effect.fail(invalidRequest(`resource must be ${mcpResource}`));
        }
      }),
    ),
  ),
});

/** Dynamic registration may only ask for the advertised client authentication methods. */
export const oauthRegisterHook: BeforeHook = {
  matcher: (ctx) => ctx.path === "/oauth2/register",
  handler: createAuthMiddleware((ctx) => {
    const method: unknown = ctx.body?.token_endpoint_auth_method;
    return runAuthPromise(
      method === undefined || acceptsClientAuth(method)
        ? Effect.void
        : Effect.fail(
            new APIError("BAD_REQUEST", {
              error: "invalid_client_metadata",
              error_description: clientAuthDescription,
            }),
          ),
    );
  }),
};

/** The cimd plugin's metadata document size limit (`MAX_RESPONSE_BYTES` in @better-auth/cimd). */
export const CLIENT_METADATA_MAX_BYTES = 5120;

/**
 * Most the metadata guard reads of a body without `Content-Length`: the larger of the cimd
 * plugin's 5 KiB document limit and the provider's 64 KiB JWKS limit, so every resource the
 * shared transport serves fits and the consumers' own (smaller) limits still decide.
 */
export const CLIENT_METADATA_GUARD_MAX_BYTES = 64 * 1024;

const refuseMetadata = (status: number, description: string) =>
  Response.json({ error: "invalid_client_metadata", error_description: description }, { status });

const abortError = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("The operation was aborted.", "AbortError");

/**
 * Reads at most `limit` bytes; undefined (stream cancelled) when the body is longer. Rejects
 * with the abort reason when `signal` aborts before or during the read, never returning a
 * partial body.
 */
const readBounded = Effect.fn("readBounded")(function* (
  body: ReadableStream<Uint8Array>,
  limit: number,
  signal: AbortSignal | null | undefined,
) {
  // A custom stream's cancel may take arbitrarily long. Start it without delaying the response.
  if (signal?.aborted === true) {
    const reason = abortError(signal);
    body.cancel(reason).catch(() => undefined);
    return yield* Effect.die(reason);
  }
  const reader = body.getReader();
  const readChunk = Effect.tryPromise({
    try: () => reader.read(),
    catch: (cause) => ({ cause }),
  }).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
  const read = Effect.gen(function* () {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    let chunk = yield* readChunk;
    while (!chunk.done) {
      const { value } = chunk;
      size += value.byteLength;
      if (size > limit) {
        reader.cancel().catch(() => undefined);
        return;
      }
      chunks.push(value);
      chunk = yield* readChunk;
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const bytesRead of chunks) {
      bytes.set(bytesRead, offset);
      offset += bytesRead.byteLength;
    }
    return bytes;
  });
  if (signal === null || signal === undefined) return yield* read;
  const aborted = Effect.callback<never>((resume) => {
    const onAbort = () => {
      const reason = abortError(signal);
      resume(Effect.die(reason));
      reader.cancel(reason).catch(() => undefined);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    return Effect.sync(() => signal.removeEventListener("abort", onAbort));
  });
  const bytes = yield* Effect.raceFirst(read, aborted);
  if (signal.aborted) return yield* Effect.die(abortError(signal));
  return bytes;
});

/**
 * The same response over a body whose `cancel()` returns at once while the original stream's
 * cleanup runs detached. Consumers that `await body.cancel()` before rejecting (the cimd
 * resolver's declared-size check) then settle even when a transport's cleanup stalls. Reads
 * stay on demand.
 */
const withDetachedCleanup = (response: Response): Response => {
  const original = response.body;
  if (original === null) return response;
  const reader = original.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        return reader.read().then(({ done, value }) => {
          if (done) controller.close();
          else controller.enqueue(value);
        });
      },
      cancel(reason) {
        reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};

const decodeClientMetadata = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      client_id: Schema.optionalKey(Schema.Unknown),
      token_endpoint_auth_method: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);

const hasUnsupportedClientAuth = (
  bytes: Uint8Array,
  input: Parameters<ClientMetadataResourceFetch>[0],
) => {
  const document = decodeClientMetadata(new TextDecoder().decode(bytes));
  const url = metadataUrl(input);
  if (Option.isNone(document)) return false;
  const { client_id: clientId, token_endpoint_auth_method: method } = document.value;
  return clientId === url && method !== undefined && !acceptsClientAuth(method);
};

/**
 * Wraps the Client ID Metadata Document transport so a document asking for a client
 * authentication method outside `OAUTH_TOKEN_ENDPOINT_AUTH_METHODS` is refused. The cimd plugin
 * validates against the provider's built-in methods (which include `private_key_jwt`), and both
 * client creation and later revalidation fetch through this transport, so filtering here covers
 * both.
 *
 * Responses the consumers reject on their own pass through untouched, so their checks see the
 * original: anything but a plain 200 and a redirected response (both refused without touching
 * the body). A body whose declared `Content-Length` exceeds `CLIENT_METADATA_MAX_BYTES` goes on
 * unread, over a body with detached cleanup: the resolver refuses such a document from the
 * header alone, and a JWKS reader applies its own larger limit. Other bodies are read up to that
 * bound (a longer stream is cancelled and refused) and handed on as a new response with the
 * original status and headers, so the plugin's 5 KiB document limit and the provider's JWKS
 * limit still apply to them. Aborting the fetch signal aborts the read.
 */
export const guardClientMetadataFetch = (
  inner: ClientMetadataResourceFetch,
): ClientMetadataResourceFetch => {
  const fetchMetadata = Effect.fn("guardClientMetadataFetch")(function* (
    ...[input, init]: Parameters<ClientMetadataResourceFetch>
  ) {
    const response = yield* Effect.suspend(() => {
      const raw = inner(input, init);
      return Predicate.isPromiseLike(raw) ? Effect.promise(() => raw) : Effect.succeed(raw);
    });
    if (response.status !== 200 || response.redirected || response.body === null) {
      return response;
    }
    const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(declared) && declared > CLIENT_METADATA_MAX_BYTES) {
      return withDetachedCleanup(response);
    }
    const bytes = yield* readBounded(response.body, CLIENT_METADATA_GUARD_MAX_BYTES, init?.signal);
    if (bytes === undefined) {
      return refuseMetadata(413, `Response exceeds ${CLIENT_METADATA_GUARD_MAX_BYTES} bytes`);
    }
    if (hasUnsupportedClientAuth(bytes, input)) return refuseMetadata(400, clientAuthDescription);
    return new Response(bytes, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  });
  return (input, init) => runAuthPromise(fetchMetadata(input, init));
};

// The auth change already committed, so a failed notice is logged and never fails the response.
const logNoticeFailure = (event: SecurityEvent | undefined) => (cause: unknown) =>
  Effect.logError("auth security notice failed", { event, cause });

const notifySecurity = (
  config: AuthConfig,
  notice: SecurityNotice,
  request?: Request,
): Promise<void> =>
  runAuthPromise(
    Effect.tryPromise({
      try: () => config.sendSecurityNotice(notice, request),
      catch: (cause) => ({ cause }),
    }).pipe(Effect.catch(({ cause }) => logNoticeFailure(notice.event)(cause))),
  );

const ChangedPassword = Schema.Struct({
  user: Schema.Struct({ id: Schema.String, email: Schema.String }),
});
const RegisteredPasskey = Schema.Struct({ userId: Schema.String });
const decodeReturned = Schema.decodeUnknownOption(
  Schema.Union([RegisteredPasskey, ChangedPassword]),
);
type FindUser = (id: string) => Promise<SecurityNotice["user"] | null>;

const securityNoticeOf = Effect.fn("securityNoticeOf")(function* (
  path: string,
  returned: typeof ChangedPassword.Type | typeof RegisteredPasskey.Type,
  findUser: FindUser,
) {
  let notice: SecurityNotice | undefined;
  // Branch on the path: `createSession` makes the passkey response carry a `user` too.
  if (path === "/change-password") {
    if ("user" in returned) notice = { event: "password_changed", user: returned.user };
    return notice;
  }
  if (!("userId" in returned)) return notice;
  const owner = yield* Effect.tryPromise({
    try: () => findUser(returned.userId),
    catch: (cause) => ({ cause }),
  });
  if (owner !== null) notice = { event: "passkey_added", user: owner };
  return notice;
});

/** Security emails for a successful `/change-password` or `/passkey/verify-registration`. */
export const securityNoticeHook = (config: AuthConfig): AfterHook => ({
  matcher: (ctx) => ctx.path === "/change-password" || ctx.path === "/passkey/verify-registration",
  handler: createAuthMiddleware((ctx) =>
    decodeReturned(ctx.context.returned).pipe(
      Option.match({
        onNone: () => Effect.succeed<SecurityNotice | undefined>(undefined),
        onSome: (returned) =>
          securityNoticeOf(ctx.path, returned, (id) =>
            ctx.context.internalAdapter.findUserById(id),
          ),
      }),
      Effect.flatMap((notice) =>
        notice === undefined
          ? Effect.void
          : Effect.promise(() => notifySecurity(config, notice, ctx.request)),
      ),
      Effect.catch(({ cause }) => logNoticeFailure(undefined)(cause)),
      runAuthPromise,
    ),
  ),
});

/** Verified users whose reset just committed, keyed by the request `onPasswordReset` saw. */
type CommittedResets = WeakMap<Request, User>;

const startResetSession = Effect.fn("startResetSession")(function* (
  ctx: Parameters<typeof getAuthoritativeSessionFromCtx>[0],
  resetUser: User,
) {
  const created = yield* Effect.tryPromise({
    try: () => ctx.context.internalAdapter.createSession(resetUser.id),
    catch: (cause) => ({ cause }),
  });
  yield* Effect.tryPromise({
    try: () => setSessionCookie(ctx, { session: created, user: resetUser }),
    catch: (cause) => ({ cause }),
  });
  return created.token;
});

/**
 * Signs the user in after a committed `/reset-password` (flow 1.6). Better Auth's endpoint
 * creates no session and, with `revokeSessionsOnPasswordReset`, has already revoked every other
 * one, so the fresh session is the only survivor. Only verified users get one (rule A7); a
 * failure here is logged and leaves the plain `{ status: true }` response, as the reset itself
 * already committed.
 */
export const resetSignInHook = (resets: CommittedResets): AfterHook => ({
  matcher: (ctx) => ctx.path === "/reset-password",
  handler: createAuthMiddleware((ctx) => {
    const { request } = ctx;
    const resetUser = request === undefined ? undefined : resets.get(request);
    if (request !== undefined) resets.delete(request);
    return runAuthPromise(
      resetUser === undefined
        ? Effect.void
        : startResetSession(ctx, resetUser).pipe(
            Effect.map((token) => ({ status: true, token })),
            Effect.catch(({ cause }) =>
              Effect.logError("auth sign-in after password reset failed", { cause }),
            ),
          ),
    );
  }),
});

/** Sent by the web sign-in screen on each request that starts a sign-in on a shared device. */
export const SHARED_DEVICE_HEADER = "x-kvitbit-shared-device";

/** POST requests that start a sign-in; one without the header clears a stale marker. */
const SIGN_IN_START_PATHS: ReadonlySet<string> = new Set([
  "/sign-in/email",
  "/sign-in/magic-link",
  "/sign-in/social",
  "/sign-in/oauth2",
  "/passkey/verify-authentication",
  "/sign-up/email",
]);

/** Starts whose session begins on a later redirect request, so they leave the marker. */
const REDIRECT_START_PATHS: ReadonlySet<string> = new Set([
  "/sign-in/magic-link",
  "/sign-in/social",
  "/sign-in/oauth2",
]);

const isSignInStart = (path: string | undefined) =>
  path !== undefined && SIGN_IN_START_PATHS.has(path);

/** The redirect requests that finish a marked start; only these honour the marker. */
const isRedirectCompletion = (path: string | undefined) =>
  path === "/magic-link/verify" ||
  (path !== undefined &&
    (Str.startsWith("/callback/")(path) || Str.startsWith("/oauth2/callback/")(path)));

// Outlives the magic link (5 min) and the OAuth state (10 min) it carries the choice across.
const SHARED_DEVICE_MARKER_SECONDS = 600;

type EndpointContext = Parameters<typeof setSessionCookie>[0];
type NewSession = Parameters<typeof setSessionCookie>[1];

const authPromise = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => ({ cause }) });

const markerCookie = (ctx: EndpointContext) =>
  ctx.context.createAuthCookie("shared_device", { maxAge: SHARED_DEVICE_MARKER_SECONDS });

const headerMarked = (ctx: EndpointContext) => ctx.headers?.get(SHARED_DEVICE_HEADER) === "1";

/** Per-request facts, keyed by the `Request` that every hook context of a request shares. */
interface SharedDeviceRequests {
  /** Carried a valid marker cookie, as read by `readSharedDeviceMarker`. */
  readonly marked: WeakSet<Request>;
  /** Created a session row marked shared-device. */
  readonly created: WeakSet<Request>;
}

/**
 * Reads the signed marker once, before the endpoint runs. Database hooks can't: a session made
 * in an after hook (`resetSignInHook`) gets Better Auth's dispatch context, with no cookie getter.
 */
const readSharedDeviceMarker = (requests: SharedDeviceRequests): BeforeHook => ({
  matcher: (ctx) => ctx.request !== undefined,
  handler: createAuthMiddleware((ctx) => {
    const { request } = ctx;
    return runAuthPromise(
      authPromise(() => ctx.getSignedCookie(markerCookie(ctx).name, ctx.context.secret)).pipe(
        Effect.flatMap((value) =>
          Effect.sync(() => {
            if (value === "1" && request !== undefined) requests.marked.add(request);
          }),
        ),
      ),
    );
  }),
});

/** Drops queued `Set-Cookie` entries for `names` from the response being built. */
const dropSetCookies = (headers: Headers | undefined, names: ReadonlyArray<string>) => {
  if (headers === undefined) return;
  const kept = Arr.filter(
    headers.getSetCookie(),
    (entry) => !Arr.some(names, (name) => Str.startsWith(`${name}=`)(entry)),
  );
  headers.delete("set-cookie");
  for (const entry of kept) headers.append("set-cookie", entry);
};

/**
 * Re-issues a session's cookie with the requested `dontRemember` setting, dropping any earlier
 * queued session cookies so a shared-device session stays session-only and a personal sign-in
 * clears a stale `dont_remember` cookie left by an un-signed-out shared session.
 */
const reissueSessionCookie = (
  ctx: EndpointContext,
  fresh: NewSession,
  queued: Headers | undefined,
  dontRemember: boolean,
) => {
  const cookies = ctx.context.authCookies;
  dropSetCookies(queued, [
    cookies.sessionToken.name,
    cookies.sessionData.name,
    cookies.dontRememberToken.name,
  ]);
  return authPromise(() => setSessionCookie(ctx, fresh, dontRemember));
};

const hasDontRememberCookie = (ctx: EndpointContext, queued: Headers | undefined): boolean => {
  const name = ctx.context.authCookies.dontRememberToken.name;
  const reqCookie = ctx.request?.headers.get("cookie") ?? "";
  if (Str.includes(`${name}=`)(reqCookie)) return true;
  const entries = queued?.getSetCookie() ?? [];
  return Arr.some(entries, (entry) => Str.startsWith(`${name}=`)(entry));
};

const sharedSession = (ctx: EndpointContext) =>
  ctx.context.session?.session["sharedDevice"] === true;

/**
 * A new session is shared-device when its sign-in sent the header, when it finishes a redirect
 * sign-in whose start left the marker, or when it replaces a shared session (change-password).
 */
const isSharedSignIn = (ctx: EndpointContext, requests: SharedDeviceRequests) => {
  const { request } = ctx;
  const marked =
    request !== undefined && requests.marked.has(request) && isRedirectCompletion(ctx.path);
  return marked || headerMarked(ctx) || sharedSession(ctx);
};

/**
 * Marks a new session row shared-device. It gets Better Auth's don't-remember lifetime (one day),
 * which `dont_remember` and `keepSharedDeviceExpiry` keep refreshes from extending.
 */
const markSharedDeviceSession =
  (requests: SharedDeviceRequests) => (ctx: EndpointContext | null | undefined) =>
    runAuthPromise(
      Effect.gen(function* () {
        if (ctx === null || ctx === undefined || !isSharedSignIn(ctx, requests)) return;
        if (ctx.request !== undefined) requests.created.add(ctx.request);
        const now = yield* DateTime.now;
        return {
          data: {
            sharedDevice: true,
            expiresAt: now.pipe(DateTime.add({ days: 1 }), DateTime.toDateUtc),
          },
        };
      }),
    );

/** Keeps a shared session's expiry when a refresh (one without `dont_remember`) extends it. */
const keepSharedDeviceExpiry = (
  update: { readonly expiresAt?: Date | undefined },
  ctx: EndpointContext | null | undefined,
) =>
  runAuthPromise(
    Effect.sync(() => {
      const current = ctx?.context.session?.session;
      if (update.expiresAt === undefined || current?.["sharedDevice"] !== true) return;
      return { data: { expiresAt: current.expiresAt } };
    }),
  );

const updateSharedDeviceMarker = Effect.fn("updateSharedDeviceMarker")(function* (
  ctx: EndpointContext,
  createdShared: boolean,
  marked: boolean,
  failed: boolean,
) {
  const marker = markerCookie(ctx);
  const redirectStart = ctx.path !== undefined && REDIRECT_START_PATHS.has(ctx.path);
  // A failed start leaves nothing to finish.
  if (redirectStart && headerMarked(ctx) && !failed) {
    yield* authPromise(() =>
      ctx.setSignedCookie(marker.name, "1", ctx.context.secret, marker.attributes),
    );
    return;
  }
  // A created session consumes the marker; a start without the header clears a stale one.
  if (marked && (createdShared || isSignInStart(ctx.path))) {
    ctx.setCookie(marker.name, "", { ...marker.attributes, maxAge: 0 });
  }
});

/**
 * Gives shared-device sessions a session-only cookie and carries the shared-device choice
 * across redirect sign-ins (magic link, OAuth), whose session starts on a later request without
 * the header. A failure rejects the request rather than leave a persistent cookie behind.
 */
const sharedDeviceHook = (requests: SharedDeviceRequests): AfterHook => ({
  matcher: (ctx) => isSignInStart(ctx.path) || ctx.context.newSession !== null,
  handler: createAuthMiddleware((ctx) => {
    const { request } = ctx;
    const createdShared = request !== undefined && requests.created.has(request);
    const marked = request !== undefined && requests.marked.has(request);
    const fresh = ctx.context.newSession;
    const failed = ctx.context.returned instanceof APIError;
    return runAuthPromise(
      Effect.gen(function* () {
        if (fresh !== null) {
          if (fresh.session["sharedDevice"] === true) {
            yield* reissueSessionCookie(ctx, fresh, ctx.context.responseHeaders, true);
          } else if (hasDontRememberCookie(ctx, ctx.context.responseHeaders)) {
            yield* reissueSessionCookie(ctx, fresh, ctx.context.responseHeaders, false);
          }
        }
        yield* updateSharedDeviceMarker(ctx, createdShared, marked, failed);
      }),
    );
  }),
});

const OPENAI_DISCOVERY_URL = "https://auth.openai.com/.well-known/openid-configuration";
const MANAGED_OAUTH_PROVIDERS = new Set<string>(OAUTH_PROVIDERS);

const enabledOAuthProviderSet = (config: AuthConfig): ReadonlySet<string> => {
  const enabled = new Set<string>();
  if (config.googleOAuth !== undefined) enabled.add("google");
  if (config.githubOAuth !== undefined) enabled.add("github");
  if (config.gitlabOAuth !== undefined) enabled.add("gitlab");
  if (config.chatgptOAuth !== undefined) enabled.add("chatgpt");
  return enabled;
};

const configuredSocialProviders = (
  config: AuthConfig,
): NonNullable<BetterAuthOptions["socialProviders"]> => {
  const providers: NonNullable<BetterAuthOptions["socialProviders"]> = {};
  if (config.googleOAuth !== undefined) {
    providers.google = {
      clientId: config.googleOAuth.clientId,
      clientSecret: Redacted.value(config.googleOAuth.clientSecret),
    };
  }
  if (config.githubOAuth !== undefined) {
    providers.github = {
      clientId: config.githubOAuth.clientId,
      clientSecret: Redacted.value(config.githubOAuth.clientSecret),
    };
  }
  if (config.gitlabOAuth !== undefined) {
    providers.gitlab = {
      clientId: config.gitlabOAuth.clientId,
      clientSecret: Redacted.value(config.gitlabOAuth.clientSecret),
    };
  }
  return providers;
};

const chatgptOAuthPlugin = (config: AuthConfig) => {
  const creds = config.chatgptOAuth;
  if (creds === undefined) return [];
  return [
    genericOAuth({
      config: [
        {
          providerId: "chatgpt",
          discoveryUrl: creds.discoveryUrl ?? OPENAI_DISCOVERY_URL,
          clientId: creds.clientId,
          clientSecret: Redacted.value(creds.clientSecret),
          scopes: ["openid", "profile", "email"],
          pkce: true,
          requireIdTokenVerification: true,
        },
      ],
    }),
  ];
};

type ValidateUserInfo = NonNullable<NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]>;
type ValidateUserInfoInput = Parameters<ValidateUserInfo>[0];
type OAuthSource = NonNullable<ValidateUserInfoInput["source"]["oauth"]>;

const verifyInvitationToken = Effect.fn("verifyInvitationToken")(function* (
  config: AuthConfig,
  token: string | undefined,
  email: string,
  mismatchError: string,
) {
  const verify = config.verifyOAuthInvitation ?? config.verifyGoogleInvitation;
  if (
    verify !== undefined &&
    token !== undefined &&
    (yield* Effect.promise(() => verify(token, email)))
  ) {
    return;
  }
  return { error: mismatchError };
});

const validateGoogleUserInfo = Effect.fn("validateGoogleUserInfo")(function* (
  config: AuthConfig,
  candidate: ValidateUserInfoInput["user"],
  oauth: OAuthSource,
  action: ValidateUserInfoInput["source"]["action"],
) {
  const email = candidate.email;
  if (oauth.profile?.["email_verified"] !== true || !isNonEmptyString(email)) {
    return { error: "google_email_not_verified" };
  }
  const state = yield* Effect.promise(getOAuthState);
  const rawToken = state?.["invitationToken"];
  const hostedDomain = oauth.profile["hd"];
  const allowed = googleEmailAllowed({
    email,
    hostedDomain: isNonEmptyString(hostedDomain) ? hostedDomain : undefined,
    confirmingInvitation: rawToken !== undefined,
    signingInWithLinkedAccount: action === "sign-in",
    linkingFromSession: state?.link !== undefined,
  });
  if (!allowed) return { error: "google_email_not_authoritative" };
  if (rawToken === undefined) return;
  return yield* verifyInvitationToken(
    config,
    isNonEmptyString(rawToken) ? rawToken : undefined,
    email,
    "google_invitation_email_mismatch",
  );
});

const validateStandardOAuthUserInfo = Effect.fn("validateStandardOAuthUserInfo")(function* (
  config: AuthConfig,
  candidate: ValidateUserInfoInput["user"],
) {
  const email = candidate.email;
  if (candidate.emailVerified !== true || !isNonEmptyString(email)) {
    return { error: "oauth_email_not_verified" };
  }
  const state = yield* Effect.promise(getOAuthState);
  const rawToken = state?.["invitationToken"];
  if (rawToken === undefined) return;
  return yield* verifyInvitationToken(
    config,
    isNonEmptyString(rawToken) ? rawToken : undefined,
    email,
    "oauth_invitation_email_mismatch",
  );
});

const validateOAuthUserInfo =
  (config: AuthConfig): ValidateUserInfo =>
  ({ user: candidate, source }) =>
    runAuthPromise(
      Effect.gen(function* () {
        const oauth = source.oauth;
        if (oauth === undefined) return;
        if (oauth.providerId === "google") {
          return yield* validateGoogleUserInfo(config, candidate, oauth, source.action);
        }
        if (MANAGED_OAUTH_PROVIDERS.has(oauth.providerId)) {
          return yield* validateStandardOAuthUserInfo(config, candidate);
        }
      }),
    );

const sessionBearer = bearer();
const [authorizeBearer] = sessionBearer.hooks.before;

const readDeletionSession = Effect.fn("readDeletionSession")(function* (
  ctx: Parameters<typeof getAuthoritativeSessionFromCtx>[0],
) {
  // Before hooks run against the original headers until all hooks return.
  const bearerContext =
    authorizeBearer === undefined
      ? undefined
      : yield* Effect.promise(() => authorizeBearer.handler({ ...ctx, returnHeaders: false }));
  return yield* Effect.promise(() =>
    getAuthoritativeSessionFromCtx({
      ...ctx,
      headers: bearerContext?.context.headers ?? ctx.headers,
    }),
  );
});

const browserOAuthOnly: BeforeHook = {
  matcher: (ctx) =>
    (ctx.path === "/sign-in/social" || ctx.path === "/link-social") &&
    isString(ctx.body?.provider) &&
    MANAGED_OAUTH_PROVIDERS.has(ctx.body.provider) &&
    ctx.body.idToken !== undefined,
  handler: createAuthMiddleware((ctx) =>
    runAuthPromise(
      Effect.fail(
        new APIError("BAD_REQUEST", {
          code:
            ctx.body?.provider === "google"
              ? "GOOGLE_REDIRECT_REQUIRED"
              : "OAUTH_REDIRECT_REQUIRED",
        }),
      ),
    ),
  ),
};

const unlinkAccountPath = "/unlink-account";
const deletePasskeyPath = "/passkey/delete-passkey";

const lastSignInMethod = () =>
  new APIError("BAD_REQUEST", {
    code: "FAILED_TO_UNLINK_LAST_ACCOUNT",
  });

const checkSignInMethodDeletion = Effect.fn("checkSignInMethodDeletion")(function* (
  ctx: Parameters<typeof getAuthoritativeSessionFromCtx>[0],
  userId: string,
  enabledProviders: ReadonlySet<string>,
) {
  const accounts = yield* Effect.promise(() => ctx.context.internalAdapter.findAccounts(userId));
  const unlinkingAccount = ctx.path === unlinkAccountPath;
  const removedAccountId = unlinkingAccount ? ctx.body?.accountId : undefined;
  if (unlinkingAccount) {
    const decision = checkUnlinkTarget(accounts, removedAccountId);
    if (decision === "missing") return;
    if (decision === "refuse") return yield* Effect.fail(lastSignInMethod());
  }
  if (
    Arr.some(accounts, (entry) => isBackupSignInAccount(entry, removedAccountId, enabledProviders))
  ) {
    return;
  }

  const passkeys = yield* Effect.promise(() =>
    ctx.context.adapter.findMany<{ id: string }>({
      model: "passkey",
      where: [{ field: "userId", value: userId }],
    }),
  );
  const removedPasskey = unlinkingAccount ? undefined : ctx.body?.id;
  if (Arr.every(passkeys, (key) => key.id === removedPasskey))
    return yield* Effect.fail(lastSignInMethod());
});

function isBackupSignInAccount(
  entry: {
    readonly id: string;
    readonly providerId: string;
    readonly password?: string | null | undefined;
  },
  removedAccountId: string | undefined,
  enabledProviders: ReadonlySet<string>,
): boolean {
  if (entry.providerId === "credential") return Boolean(entry.password);
  return entry.id !== removedAccountId && enabledProviders.has(entry.providerId);
}

function checkUnlinkTarget(
  accounts: ReadonlyArray<{ readonly id: string; readonly providerId: string }>,
  removedAccountId: string | undefined,
): "ok" | "missing" | "refuse" {
  const target = Arr.findFirst(accounts, (entry) => entry.id === removedAccountId);
  if (Option.isNone(target)) return "missing";
  return MANAGED_OAUTH_PROVIDERS.has(target.value.providerId) ? "ok" : "refuse";
}

const signInMethodGuard = (config: AuthConfig): BeforeHook => {
  const enabledProviders = enabledOAuthProviderSet(config);
  return {
    matcher: (ctx) => ctx.path === unlinkAccountPath || ctx.path === deletePasskeyPath,
    handler: createAuthMiddleware((ctx) =>
      runAuthPromise(
        Effect.gen(function* () {
          const activeSession = yield* readDeletionSession(ctx);
          if (activeSession === null) {
            return yield* Effect.fail(new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED" }));
          }
          const userId = activeSession.user.id;
          const lock = config.lockSignInMethods;
          if (lock !== undefined) yield* Effect.promise(() => lock(userId));
          yield* checkSignInMethodDeletion(ctx, userId, enabledProviders);
        }),
      ),
    ),
  };
};

const trustedOriginsFor = (config: AuthConfig): Array<string> => {
  const origins = [new URL(config.baseURL).origin];
  if (config.trustedOrigins !== undefined) origins.push(...config.trustedOrigins);
  return origins;
};

const makeEdgeGuards = (config: AuthConfig) =>
  ({
    id: "kvitbit-edge-guards",
    hooks: {
      before: [
        // Proof first: a request without a valid proof never touches the email allowance, so
        // bots cannot spend a victim's quota (rule B2).
        botProtectionHook(config.botProtection),
        emailRateLimitHook(config.emailRateLimiter),
        oauthAuthorizeHook(config.mcpResource),
        oauthRegisterHook,
        browserOAuthOnly,
        signInMethodGuard(config),
      ],
    },
  }) satisfies BetterAuthPlugin;

const makeExtraHooks = (config: AuthConfig, resets: CommittedResets) =>
  ({
    id: "kvitbit-edge-hooks",
    hooks: {
      before: [...(config.beforeHooks ?? [])],
      after: [securityNoticeHook(config), resetSignInHook(resets)],
    },
  }) satisfies BetterAuthPlugin;

/** Its own plugin: the OAuth workspace instance replaces `kvitbit-edge-hooks.init`. */
const makeSharedDevicePlugin = () => {
  const requests: SharedDeviceRequests = { marked: new WeakSet(), created: new WeakSet() };
  return {
    id: "kvitbit-shared-device",
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            create: { before: (_session, ctx) => markSharedDeviceSession(requests)(ctx) },
            update: { before: (update, ctx) => keepSharedDeviceExpiry(update, ctx) },
          },
        },
      },
    }),
    hooks: {
      before: [readSharedDeviceMarker(requests)],
      after: [sharedDeviceHook(requests)],
    },
  } satisfies BetterAuthPlugin;
};

/** Set by the HTTP adapter after resolving the client IP. */
export const AUTH_CLIENT_IP_HEADER = "x-kvitbit-client-ip";

/**
 * Shared freshness window (5 minutes, rule A6). Drives Better Auth's `session.freshAge` for
 * sensitive account operations and Kvitbit's `/api/v1` danger-action middleware.
 */
export const FRESH_SESSION_MAX_AGE_SECONDS = 5 * 60;

/** Matches Better Auth's `freshSessionMiddleware` check (`freshAgeSeconds === 0` disables it). */
export const isSessionFresh = (input: {
  readonly authenticatedAtMs: number;
  readonly nowMs: number;
  readonly freshAgeSeconds?: number;
}): boolean => {
  const freshAgeSeconds = input.freshAgeSeconds ?? FRESH_SESSION_MAX_AGE_SECONDS;
  return freshAgeSeconds === 0 || input.nowMs - input.authenticatedAtMs < freshAgeSeconds * 1000;
};

/** The Better Auth options `makeAuth` passes; exported for inspection in tests. */
export const authOptions = (config: AuthConfig) => {
  const guards = makeEdgeGuards(config);
  const resets: CommittedResets = new WeakMap();
  const extraHooks = makeExtraHooks(config, resets);
  return {
    appName: "Kvitbit",
    baseURL: config.baseURL,
    secret: Redacted.value(config.secret),
    trustedOrigins: trustedOriginsFor(config),
    database: drizzleAdapter(config.db, { provider: "pg", schema: authTables }),
    advanced: {
      // Cookie `__Secure-kvitbit.session_token` (section 2.1).
      cookiePrefix: "kvitbit",
      ipAddress: { ipAddressHeaders: [AUTH_CLIENT_IP_HEADER] },
      database: { generateId: () => generateId() },
    },
    socialProviders: configuredSocialProviders(config),
    session: {
      freshAge: FRESH_SESSION_MAX_AGE_SECONDS,
      additionalFields: {
        // Signed in with "This is a shared device": session-only cookie, reported to the client.
        sharedDevice: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },
    account: {
      accountLinking: { allowUnlinkingAll: true },
    },
    disabledPaths: [...API_KEY_PLUGIN_PATHS],
    emailAndPassword: {
      enabled: true,
      // No session until the address is verified (rule A7).
      requireEmailVerification: true,
      sendResetPassword: (data, request) => config.sendResetPassword(data, request),
      // Revokes every other session when a reset commits; `resetSignInHook` then adds this one.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: (data, request) => {
        if (request !== undefined && data.user.emailVerified) resets.set(request, data.user);
        return notifySecurity(config, { event: "password_changed", user: data.user }, request);
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: (data, request) => config.sendVerificationEmail(data, request),
    },
    user: {
      validateUserInfo: validateOAuthUserInfo(config),
      changeEmail: {
        enabled: true,
        sendChangeEmailConfirmation: (data, request) =>
          config.sendChangeEmailConfirmation(data, request),
      },
      deleteUser: {
        enabled: true,
        beforeDelete: (deleted, request) => config.beforeDeleteUser(deleted, request),
        afterDelete: (deleted, request) =>
          notifySecurity(config, { event: "account_deleted", user: deleted }, request),
      },
    },
    // Section 2.5: 20 per minute per IP on the bot-protected endpoints (the per-email limit is
    // `emailRateLimitHook`); Better Auth's defaults elsewhere.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: Rec.map(BOT_PROTECTED_PATHS, () => ({ window: 60, max: 20 })),
    },
    plugins: [
      guards,
      ...chatgptOAuthPlugin(config),
      magicLink({ sendMagicLink: (data) => config.sendMagicLink(data) }),
      // No `origin` override: the plugin checks the ceremony origin against `trustedOrigins`.
      // Require a discoverable credential so Google Password Manager and iCloud Keychain offer
      // synced passkeys instead of falling back to cross-platform security keys.
      passkey({
        rpID: config.rpID,
        rpName: config.rpName ?? "Kvitbit",
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "preferred",
        },
      }),
      sessionBearer,
      apiKeyPlugin(),
      oauthProvider({
        scopes: [...OAUTH_SCOPES_SUPPORTED],
        clientRegistrationDefaultScopes: [OAUTH_DEFAULT_SCOPE],
        clientRegistrationAllowedScopes: [...OAUTH_SCOPES_SUPPORTED],
        resources: [config.mcpResource],
        clientRegistrationDefaultResources: [config.mcpResource],
        grantTypes: [...OAUTH_GRANT_TYPES],
        advertisedMetadata: {
          token_endpoint_auth_methods_supported: [...OAUTH_TOKEN_ENDPOINT_AUTH_METHODS],
        },
        loginPage: config.oauthLoginPage,
        consentPage: config.oauthConsentPage,
        // Opaque access tokens checked against their row on every MCP call (section 6.2).
        disableJwtPlugin: true,
        // MCP clients register themselves (RFC 7591); they are public clients with PKCE.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationRequirePKCE: true,
        accessTokenExpiresIn: OAUTH_ACCESS_TOKEN_SECONDS,
        refreshTokenExpiresIn: OAUTH_REFRESH_TOKEN_SECONDS,
        refreshTokenReuseInterval: OAUTH_REFRESH_REUSE_SECONDS,
      }),
      cimd({
        fetchClientMetadataResource: guardClientMetadataFetch(
          config.fetchClientMetadata ?? fetchClientMetadataResource,
        ),
        metadataProfile: "mcp-2026-07-28",
      }),
      extraHooks,
      activeSessionsListPlugin(),
      // After `extraHooks`, so it sees every session cookie queued before it.
      makeSharedDevicePlugin(),
    ],
  } satisfies BetterAuthOptions;
};

/** Builds the Better Auth instance. Construction touches no database. */
export const makeAuth = (config: AuthConfig) => betterAuth(authOptions(config));

export type Auth = ReturnType<typeof makeAuth>;

/**
 * Overrides Better Auth's `GET /list-sessions` so viewing active sessions works on any valid
 * session (matching `/revoke-session` and `/revoke-other-sessions`), instead of rejecting
 * sessions older than `freshAge` with 403 `SESSION_NOT_FRESH`.
 */
function activeSessionsListPlugin() {
  return {
    id: "kvitbit-active-sessions",
    endpoints: {
      listSessions: createAuthEndpoint(
        "/list-sessions",
        {
          method: "GET",
          use: [sensitiveSessionMiddleware],
          requireHeaders: true,
        },
        (ctx) =>
          runAuthPromise(
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const nowMs = DateTime.toEpochMillis(now);
              const sessions = yield* Effect.tryPromise({
                try: () =>
                  ctx.context.internalAdapter.listSessions(ctx.context.session.user.id, {
                    onlyActiveSessions: true,
                  }),
                catch: (cause) => ({ cause }),
              }).pipe(
                Effect.catch(({ cause }) =>
                  Effect.andThen(
                    Effect.logError("auth list-sessions failed", { cause }),
                    Effect.fail(new APIError("INTERNAL_SERVER_ERROR")),
                  ),
                ),
              );
              const active = Arr.filter(sessions, (entry) => entry.expiresAt.getTime() > nowMs);
              return Arr.map(active, (entry) => parseSessionOutput(ctx.context.options, entry));
            }),
          ),
      ),
    },
  } satisfies BetterAuthPlugin;
}
