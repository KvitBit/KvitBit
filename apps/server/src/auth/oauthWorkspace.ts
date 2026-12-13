import { AsyncLocalStorage } from "node:async_hooks";
import {
  type ClientDiscovery,
  getOAuthProviderState,
  type OAuthOptions,
  verifyOAuthQueryParams,
} from "@better-auth/oauth-provider";
import { type AuthConfig, authOptions, generateId } from "@kvitbit/adapters/auth";
import {
  ALL_SCOPES,
  accessFromOAuthScopes,
  OAuthScopeToken,
  READ_SCOPES,
} from "@kvitbit/api-contract";
import { EmailNotAccepted, EmailOutcomeUnknown, EmailRejected } from "@kvitbit/domain/ports";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import {
  AuthCallbackError,
  fromAuthPromise,
  makeAuthEffectRunner,
  withDrizzleSqlContext,
} from "./drizzleBridge";

type ConsentDecision =
  | { readonly accept: false }
  | {
      readonly accept: true;
      readonly grantId: string;
      readonly userId: string;
      readonly sessionId: string;
      readonly scopes: ReadonlyArray<string>;
    };

const decisionContext = new AsyncLocalStorage<ConsentDecision>();
interface TokenRequest {
  grantId?: string;
  refreshDigest?: string;
}
const tokenContext = new AsyncLocalStorage<TokenRequest>();

const runWorkspaceConsent = <A>(decision: ConsentDecision, callback: () => PromiseLike<A>) =>
  withDrizzleSqlContext(() => decisionContext.run(decision, callback));

export const processWorkspaceConsent: {
  <A>(
    callback: () => PromiseLike<A>,
  ): (decision: ConsentDecision) => ReturnType<typeof runWorkspaceConsent<A>>;
  <A>(
    decision: ConsentDecision,
    callback: () => PromiseLike<A>,
  ): ReturnType<typeof runWorkspaceConsent<A>>;
} = Fn.dual(2, runWorkspaceConsent);

/** A validated, session-bound provider request has one durable decision. */
export const verifyWorkspaceConsent = Effect.fn("verifyWorkspaceConsent")(function* (
  query: string,
  secret: Redacted.Redacted<string>,
  sessionId: string,
) {
  const params = new URLSearchParams(query);
  const signature = params.get("sig");
  if (
    signature === null ||
    params.get("ba_pl") !== sessionId ||
    !(yield* withDrizzleSqlContext(() =>
      verifyOAuthQueryParams(query, Redacted.value(secret)),
    ).pipe(Effect.orDie))
  ) {
    return;
  }
  return {
    id: `oauth-consent:${Buffer.from(Str.replace(/ /g, "+")(signature), "base64").toString("hex")}`,
    expiresAt: DateTime.toDateUtc(DateTime.makeUnsafe(Number(params.get("exp")) * 1000)),
  };
});

const invalidConsent = () => new APIError("BAD_REQUEST", { error: "invalid_request" });

const isOAuthScope = Schema.is(OAuthScopeToken);

const TokenBinding = Schema.Struct({
  referenceId: Schema.String,
  clientId: Schema.String,
  userId: Schema.String,
  scopes: Schema.Array(Schema.String),
});
const tokenBinding = Schema.is(TokenBinding);
const isString = Schema.is(Schema.String);
const isDeliveryError = Schema.is(
  Schema.Union([EmailRejected, EmailNotAccepted, EmailOutcomeUnknown]),
);
const isResponse = Schema.is(Schema.instanceOf(Response));

const oauthRedirect = Schema.is(
  Schema.Struct({ redirect: Schema.Literal(true), url: Schema.String }),
);

const consentRedirect = (page: URL, url: string) => {
  if (!URL.canParse(url, page.href)) return;
  const redirect = new URL(url, page);
  if (
    redirect.origin !== page.origin ||
    redirect.pathname !== page.pathname ||
    !redirect.searchParams.has("sig")
  ) {
    return;
  }
  const signedQuery = Str.slice(1)(redirect.search);
  const query = new URLSearchParams({ consent_id: Buffer.from(signedQuery).toString("base64url") });
  return `${page.pathname}?${query}`;
};

const exposeConsentId = Effect.fn("exposeOAuthConsentId")(function* (
  response: Response,
  page: URL,
) {
  const location = response.headers.get("location");
  if (location !== null) {
    const redirect = consentRedirect(page, location);
    if (redirect === undefined) return response;
    const headers = new Headers(response.headers);
    headers.set("location", redirect);
    return new Response(response.body, { status: response.status, headers });
  }

  const contentType = response.headers.get("content-type");
  if (!response.ok || contentType === null || !Str.includes("application/json")(contentType)) {
    return response;
  }
  const body = yield* fromAuthPromise(() => response.clone().text()).pipe(
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))),
    Effect.orElseSucceed(() => undefined),
  );
  if (!oauthRedirect(body)) return response;
  const redirect = consentRedirect(page, body.url);
  if (redirect === undefined) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json({ ...body, url: redirect }, { status: response.status, headers });
});

const scopeAliasesForGrant = <T>(client: T): T => {
  if (decisionContext.getStore()?.accept !== true && tokenContext.getStore() === undefined)
    return client;
  if (!(Predicate.isObject(client) && "scopes" in client && Arr.isArray(client["scopes"]))) {
    return client;
  }

  const raw = Arr.filter(client["scopes"], isOAuthScope);
  const expanded = accessFromOAuthScopes(raw)?.access.scopes ?? [];
  const scopes = new Set<string>(raw);
  for (const scope of expanded) scopes.add(`kvitbit:${scope}`);
  if (Arr.every(READ_SCOPES, (scope) => expanded.includes(scope))) scopes.add("kvitbit:read");
  if (Arr.every(ALL_SCOPES, (scope) => expanded.includes(scope))) scopes.add("kvitbit:write");
  return { ...client, scopes: [...scopes] };
};

class OAuthProviderConfigurationError extends Schema.TaggedError<
  OAuthProviderConfigurationError,
  { readonly brand: unique symbol }
>()("OAuthProviderConfigurationError", { component: Schema.String }) {}

class OAuthProviderServerFailure extends Schema.TaggedError<
  OAuthProviderServerFailure,
  { readonly brand: unique symbol }
>()("OAuthProviderServerFailure", { response: Schema.instanceOf(Response) }) {}

class OAuthRefreshReplayMissing extends Schema.TaggedError<
  OAuthRefreshReplayMissing,
  { readonly brand: unique symbol }
>()("MissingReplay", {}) {}

type WorkspaceAuthOptions = ReturnType<typeof authOptions>;
type AuthEffectRunner = Effect.Success<typeof makeAuthEffectRunner>;
type AuthAdapter = ReturnType<WorkspaceAuthOptions["database"]>;
type Auth = Pick<ReturnType<typeof betterAuth<WorkspaceAuthOptions>>, "handler">;
type AuthRow = Parameters<AuthAdapter["create"]>[0]["data"];
type AuthCreateInput<T extends AuthRow> = Omit<Parameters<AuthAdapter["create"]>[0], "data"> & {
  data: Omit<T, "id">;
};

export const makeWorkspaceAuth = (sql: SqlClient.SqlClient) =>
  Effect.fn("makeWorkspaceAuth")(function* (
    config: AuthConfig,
    databaseHooks: NonNullable<BetterAuthOptions["databaseHooks"]>,
    hooks: NonNullable<BetterAuthOptions["hooks"]>,
  ) {
    const runAuthEffect = yield* makeAuthEffectRunner;
    const options = workspaceAuthOptions(config, runAuthEffect);
    yield* configureWorkspaceProvider(options, config.oauthConsentPage, runAuthEffect);
    const serverOptions: WorkspaceAuthOptions &
      Pick<BetterAuthOptions, "databaseHooks" | "hooks" | "logger" | "onAPIError"> = {
      ...options,
      databaseHooks,
      hooks,
      logger: { disabled: true },
      onAPIError: { throw: true },
      database: (initOptions) =>
        workspaceAuthAdapter(options.database(initOptions), sql, runAuthEffect),
    };
    const auth = betterAuth<WorkspaceAuthOptions>(serverOptions);
    const consentPage = new URL(config.oauthConsentPage, config.baseURL);
    const handler = (request: Request) =>
      runAuthEffect(
        handleOAuth(request, auth, consentPage, sql).pipe(
          Effect.catch(({ cause }) => recoverAuthFailure(cause)),
        ),
      );
    return { ...auth, fetch: handler, handler };
  });

const workspaceAuthOptions = (config: AuthConfig, runAuthEffect: AuthEffectRunner) => {
  const options = authOptions({
    ...config,
    beforeHooks: [
      ...(config.beforeHooks ?? []),
      {
        matcher: (ctx) => ctx.path === "/oauth2/consent",
        handler: createAuthMiddleware(() => runAuthEffect(authorizeConsent())),
      },
    ],
  });

  // Provider continuations carry the authorization parameters in `query` even
  // when the incoming sign-in or consent request was a POST.
  const guards = options.plugins[0].hooks;
  guards.before = Arr.map(guards.before, (hook) => ({
    ...hook,
    handler: Object.assign((ctx: Parameters<typeof hook.handler>[0]) => {
      const continuation = { ...ctx, method: "GET" };
      return hook.handler("authorizeSettings" in ctx ? continuation : ctx);
    }, hook.handler),
  }));
  return options;
};

const authorizeConsent = Effect.fn("authorizeWorkspaceConsent")(function* () {
  // The provider's earlier hook verifies the signed query before populating this state.
  const decision = decisionContext.getStore();
  const state = yield* fromAuthPromise(getOAuthProviderState);
  if (decision === undefined || state?.query === undefined)
    return yield* Effect.fail(invalidConsent());
  if (decision.accept) {
    const query = new URLSearchParams(state.query);
    query.set("scope", Arr.join(decision.scopes, " "));
    state.query = query.toString();
  }
});

const configureWorkspaceProvider = Effect.fnUntraced(function* (
  options: WorkspaceAuthOptions,
  consentPage: string,
  runAuthEffect: AuthEffectRunner,
) {
  const provider = Option.getOrUndefined(
    Arr.findFirst(options.plugins, (plugin) => plugin.id === "oauth-provider"),
  );
  if (provider === undefined || !("options" in provider) || !("schema" in provider)) {
    return yield* OAuthProviderConfigurationError.make({ component: "oauth-provider" });
  }

  const providerOptions: OAuthOptions<string[]> = provider.options;
  providerOptions.postLogin = {
    page: consentPage,
    shouldRedirect: () => false,
    consentReferenceId: ({ user, session }) => runAuthEffect(consentReferenceId(user, session)),
  };

  // This plugin initializes after CIMD registers its client discovery.
  const edgeHooks = Option.getOrUndefined(
    Arr.findFirst(options.plugins, (plugin) => plugin.id === "kvitbit-edge-hooks"),
  );
  if (edgeHooks === undefined)
    return yield* OAuthProviderConfigurationError.make({ component: "kvitbit-edge-hooks" });
  Object.assign(edgeHooks, {
    init: () => configureClientDiscovery(providerOptions, runAuthEffect),
  });

  if (!("oauthAccessToken" in provider.schema && "oauthRefreshToken" in provider.schema)) {
    return yield* OAuthProviderConfigurationError.make({ component: "token-schemas" });
  }
  // For tokens the provider's grant reference is the consent foreign key.
  Object.assign(provider.schema.oauthAccessToken.fields.referenceId, { fieldName: "consentId" });
  Object.assign(provider.schema.oauthRefreshToken.fields.referenceId, { fieldName: "consentId" });
});

const consentReferenceId = (user: { id: string }, session: { id: string }) =>
  Effect.suspend(() => {
    const decision = decisionContext.getStore();
    // An ordinary authorization request always needs the user's workspace selection.
    if (decision?.accept !== true) return Effect.sync(generateId);
    if (user.id !== decision.userId || session.id !== decision.sessionId) {
      return Effect.fail(invalidConsent());
    }
    return Effect.succeed(decision.grantId);
  });

const configureClientDiscovery = (
  providerOptions: OAuthOptions<string[]>,
  runAuthEffect: AuthEffectRunner,
) => {
  for (const { clientDiscovery } of providerOptions.extensions ?? []) {
    const discoveries = Arr.isArray(clientDiscovery) ? clientDiscovery : [clientDiscovery];
    for (const discovery of discoveries) {
      if (discovery === undefined) continue;
      wrapDiscoveredClientResolver(discovery, runAuthEffect);
    }
  }
};

const wrapDiscoveredClientResolver = (
  discovery: ClientDiscovery,
  runAuthEffect: AuthEffectRunner,
) => {
  const resolve = discovery.resolve;
  discovery.resolve = (...args) =>
    runAuthEffect(
      Effect.try({
        try: () => ({ result: resolve(...args) }),
        catch: (cause) => AuthCallbackError.make({ cause }),
      }).pipe(
        Effect.flatMap(({ result }) => {
          if (Predicate.isPromiseLike(result)) return fromAuthPromise(() => result);
          return Effect.succeed(result);
        }),
        Effect.map(scopeAliasesForGrant),
      ),
    );
};

const workspaceAuthAdapter = (
  adapter: AuthAdapter,
  sql: SqlClient.SqlClient,
  runAuthEffect: AuthEffectRunner,
): AuthAdapter => ({
  ...adapter,
  findOne: <T>(input: Parameters<AuthAdapter["findOne"]>[0]) =>
    runAuthEffect(findOAuthRow<T>(adapter, sql, input)),
  deleteMany: (input) => deleteOAuthRows(adapter, runAuthEffect, input),
  create: <T extends AuthRow, R = T>(input: AuthCreateInput<T>) =>
    createOAuthRow<T, R>(adapter, sql, runAuthEffect, input),
});

const findOAuthRow = Effect.fn("oauth.findOne")(function* <T>(
  adapter: AuthAdapter,
  sql: SqlClient.SqlClient,
  input: Parameters<AuthAdapter["findOne"]>[0],
) {
  const tokenRequest = tokenContext.getStore();
  const refreshDigest =
    tokenRequest !== undefined && input.model === "oauthRefreshToken"
      ? Option.map(
          Arr.findFirst(input.where, ({ field }) => field === "token"),
          ({ value }) => value,
        )
      : Option.none();
  const digest = refreshDigest.pipe(Option.filter(isString), Option.getOrUndefined);
  if (digest !== undefined) {
    // The second request must see the completed rotation and its replay response.
    yield* sql`
      select 1 from pg_advisory_xact_lock(hashtextextended(${`oauth-refresh:${digest}`}, 0))
    `;
  }
  const row = yield* withDrizzleSqlContext(() => adapter.findOne<T>(input));
  if (input.model === "oauthClient") return scopeAliasesForGrant(row);

  if (tokenRequest !== undefined && digest !== undefined) {
    if (!(tokenBinding(row) && (yield* activeGrant(sql, row)))) return null;
    tokenRequest.grantId = row.referenceId;
    tokenRequest.refreshDigest = digest;
  }
  return row;
});

const isOAuthTokenModel = (model: string) =>
  model === "oauthAccessToken" || model === "oauthRefreshToken";

const deleteOAuthRows = (
  adapter: AuthAdapter,
  runAuthEffect: AuthEffectRunner,
  input: Parameters<AuthAdapter["deleteMany"]>[0],
) => {
  if (
    isOAuthTokenModel(input.model) &&
    Arr.some(input.where, ({ field }) => field === "clientId") &&
    Arr.some(input.where, ({ field }) => field === "userId")
  ) {
    // The provider's refresh reuse cleanup otherwise targets every workspace for this client and user.
    const grantId = tokenContext.getStore()?.grantId;
    if (grantId === undefined) return runAuthEffect(Effect.succeed(0));
    return adapter.deleteMany({
      ...input,
      where: [...input.where, { field: "referenceId", value: grantId }],
    });
  }
  return adapter.deleteMany(input);
};

const createOAuthRow = <T extends AuthRow, R>(
  adapter: AuthAdapter,
  sql: SqlClient.SqlClient,
  runAuthEffect: AuthEffectRunner,
  input: AuthCreateInput<T>,
) => {
  if (input.model === "rateLimit" && tokenContext.getStore() !== undefined) {
    // Better Auth retries a duplicate cold-bucket insert. Roll back only the insert
    // so its retry can read and increment the winning row in the same transaction.
    return runAuthEffect(
      sql.withTransaction(withDrizzleSqlContext(() => adapter.create<T, R>(input))),
    );
  }
  if (!isOAuthTokenModel(input.model)) return adapter.create<T, R>(input);

  return runAuthEffect(
    sql.withTransaction(
      Effect.gen(function* () {
        if (!(tokenBinding(input.data) && (yield* activeGrant(sql, input.data)))) {
          return yield* Effect.fail(new APIError("BAD_REQUEST", { error: "invalid_grant" }));
        }
        return yield* withDrizzleSqlContext(() => adapter.create<T, R>(input));
      }),
    ),
  );
};

const activeGrant = (sql: SqlClient.SqlClient, binding: typeof TokenBinding.Type) =>
  sql<{ id: string }>`
    select c.id from auth.oauth_consent c
    join workspaces w on w.id = c.workspace_id
    join auth."user" u on u.id = c.user_id
    where c.id = ${binding.referenceId}
      and c.client_id = ${binding.clientId}
      and c.user_id = ${binding.userId}
      and c.scopes @> ${[...binding.scopes]}::text[]
      and w.closed_at is null
      and u.deleted_at is null
    for share of c`.pipe(Effect.map((rows) => rows.length > 0));

const handleOAuth = Effect.fn("oauth.handle")(function* (
  request: Request,
  auth: Auth,
  consentPage: URL,
  sql: SqlClient.SqlClient,
) {
  const path = new URL(request.url).pathname;
  if (
    request.method !== "POST" ||
    (path !== "/api/auth/oauth2/token" && path !== "/api/auth/oauth2/revoke")
  ) {
    const response = yield* withDrizzleSqlContext(() => auth.handler(request));
    return yield* exposeConsentId(response, consentPage);
  }

  const tokenRequest: TokenRequest = {};
  return yield* sql.withTransaction(handleToken(request, auth, path, sql, tokenRequest)).pipe(
    Effect.provideService(SqlClient.BeginTransaction, "BEGIN ISOLATION LEVEL READ COMMITTED"),
    Effect.catch((error) => {
      if (error._tag === "OAuthProviderServerFailure") return Effect.succeed(error.response);
      if (error._tag === "AuthCallbackError") return recoverAuthFailure(error.cause);
      return Effect.succeed(
        Response.json(
          { error: "server_error" },
          { status: 500, headers: { "cache-control": "no-store", pragma: "no-cache" } },
        ),
      );
    }),
  );
});

const handleToken = Effect.fnUntraced(function* (
  request: Request,
  auth: Auth,
  path: string,
  sql: SqlClient.SqlClient,
  tokenRequest: TokenRequest,
) {
  const response = yield* withDrizzleSqlContext(() =>
    tokenContext.run(tokenRequest, () => auth.handler(request)),
  );
  // Provider 4xx responses can intentionally revoke a token family.
  if (response.status >= 500) return yield* OAuthProviderServerFailure.make({ response });
  if (
    response.ok &&
    path === "/api/auth/oauth2/token" &&
    tokenRequest.refreshDigest !== undefined
  ) {
    // Better Auth can swallow a replay-write failure and return success.
    const persisted = yield* sql`
      select 1 from auth.oauth_refresh_token
      where token = ${tokenRequest.refreshDigest} and rotation_replay_response is not null
    `;
    if (persisted.length === 0) return yield* OAuthRefreshReplayMissing.make();
  }
  return response;
});

const recoverAuthFailure = Effect.fn("oauth.recoverAuthFailure")(function* (cause: unknown) {
  if (isResponse(cause)) return cause;
  if (!isDeliveryError(cause)) yield* Effect.logError("Authentication request failed");
  return new Response(null, { status: 500, statusText: "Internal Server Error" });
});
