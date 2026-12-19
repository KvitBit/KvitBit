/**
 * OAuth 2.1 workspace consent persistence and provider bridge (`auth.oauth_client`,
 * `auth.oauth_consent`, `auth.verification`, and Better Auth's `/api/auth/oauth2/consent`).
 */

import { generateId } from "@kvitbit/adapters/auth";
import { transactionWithRetry } from "@kvitbit/adapters/sql";
import {
  ALL_SCOPES,
  type Api,
  accessFromOAuthScopes,
  expandAccess,
  normalizeScopes,
  OAUTH_OFFLINE_ACCESS,
  OAuthScopeToken,
  type Principal,
  READ_SCOPES,
} from "@kvitbit/api-contract";
import {
  type Caller,
  Forbidden,
  Invalid,
  NotFound,
  type Role,
  type Scope,
  Unavailable,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpConfig, type HttpConfigValues } from "../http/config";
import { AuthServer } from "./AuthServer";
import { bindAuthLogging } from "./logging";
import { processWorkspaceConsent, verifyWorkspaceConsent } from "./oauthWorkspace";

const isOAuthScopeToken = Schema.is(OAuthScopeToken);

const MEMBER_WRITE_SCOPES: ReadonlyArray<Scope> = [
  "contacts:write",
  "catalog:write",
  "templates:write",
  "expenses:write",
  "documents:write",
  "share:write",
  "payments:write",
];

const grantableScopesForRole = (role: Role): ReadonlyArray<Scope> => {
  switch (role) {
    case "accountant":
      return READ_SCOPES;
    case "member":
      return normalizeScopes([...READ_SCOPES, ...MEMBER_WRITE_SCOPES]);
    case "admin":
    case "owner":
      return ALL_SCOPES;
  }
};

const maxAccessForRole = (role: Role): "read" | "read_write" =>
  role === "accountant" ? "read" : "read_write";

const toStringArray = (value: ReadonlyArray<string> | string | null): ReadonlyArray<string> => {
  if (Arr.isArray(value)) return Arr.filter(value, Predicate.isString);
  if (Predicate.isString(value) && Str.startsWith("{")(value) && Str.endsWith("}")(value)) {
    const inner = Str.slice(1, -1)(value);
    if (inner.length === 0) return [];
    return Arr.map(Str.split(inner, ","), (item) => Str.replace(/^"|"$/g, "")(item));
  }
  return [];
};

const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  hostname === "::1";

const parseUrl = Option.liftThrowable((value: string) => new URL(value));

const redirectUriMatches = (registered: ReadonlyArray<string>, candidate: string): boolean => {
  const candidateUrl = Option.getOrUndefined(parseUrl(candidate));
  if (candidateUrl === undefined) return false;
  for (const uri of registered) {
    if (uri === candidate) return true;
    const regUrl = Option.getOrUndefined(parseUrl(uri));
    // RFC 8252 / 6.2 step 4: loopback redirects may use any port.
    if (
      regUrl !== undefined &&
      isLoopbackHost(regUrl.hostname) &&
      isLoopbackHost(candidateUrl.hostname) &&
      regUrl.protocol === candidateUrl.protocol &&
      regUrl.hostname === candidateUrl.hostname &&
      regUrl.pathname === candidateUrl.pathname
    ) {
      return true;
    }
  }
  return false;
};

const decodeConsentBase64 = Option.liftThrowable((input: string) =>
  Buffer.from(input, "base64url").toString("utf8"),
);

/** Decodes `consentId` (either a raw query string or base64url-encoded query string). */
const decodeConsentQuery = (consentId: string): string => {
  if (Str.includes("client_id=")(consentId)) return consentId;
  return decodeConsentBase64(consentId).pipe(
    Option.filter(Str.includes("client_id=")),
    Option.getOrElse(() => consentId),
  );
};

const SCOPE_SEPARATOR = /\s+/;
const encodeProviderConsent = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ accept: Schema.Boolean, oauth_query: Schema.String })),
);
const decodeProviderCallback = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ url: Schema.URLFromString })),
);

const forwardProviderDecision = Fn.flow(
  processWorkspaceConsent<Response>,
  Effect.mapError(() => Unavailable.make({ dependency: "database" })),
);

interface ParsedConsentRequest {
  readonly oauthQuery: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly redirectHost: string;
  readonly requestedAccess: "read" | "read_write" | "custom";
  readonly requestedScopes: ReadonlyArray<Scope>;
  readonly offlineAccess: boolean;
}

const parseConsentRequest = (
  consentId: string,
  nowMs: number,
): ParsedConsentRequest | undefined => {
  const oauthQuery = decodeConsentQuery(consentId);
  const params = new URLSearchParams(oauthQuery);
  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  if (
    clientId === null ||
    clientId.length === 0 ||
    redirectUri === null ||
    redirectUri.length === 0
  )
    return undefined;
  const redirect = Option.getOrUndefined(parseUrl(redirectUri));
  if (redirect === undefined) return undefined;

  const expRaw = params.get("exp");
  if (expRaw !== null) {
    const expSec = Number(expRaw);
    if (!Number.isFinite(expSec) || expSec * 1000 <= nowMs) return undefined;
  }

  const rawScopes = Arr.filter(
    Arr.map(Str.split(params.get("scope") ?? "", SCOPE_SEPARATOR), Str.trim),
    (s) => s.length > 0,
  );
  const validTokens = Arr.filter(rawScopes, isOAuthScopeToken);
  const parsed = accessFromOAuthScopes(validTokens);
  if (parsed === undefined) return undefined;

  return {
    oauthQuery,
    clientId,
    redirectUri,
    redirectHost: redirect.host,
    requestedAccess: parsed.access.access,
    requestedScopes: parsed.access.scopes,
    offlineAccess: parsed.offlineAccess,
  };
};

const baseWireScopes = (
  access: "read" | "read_write" | "custom",
  scopes: ReadonlyArray<Scope>,
): ReadonlyArray<string> => {
  switch (access) {
    case "read":
      return ["kvitbit:read"];
    case "read_write":
      return ["kvitbit:write"];
    case "custom":
      return Arr.map(scopes, (s) => `kvitbit:${s}`);
  }
};

const wireScopesForGrant = (
  access: "read" | "read_write" | "custom",
  scopes: ReadonlyArray<Scope>,
  offlineAccess: boolean,
): ReadonlyArray<string> => {
  const base = baseWireScopes(access, scopes);
  return offlineAccess ? [...base, OAUTH_OFFLINE_ACCESS] : base;
};

const forwardHeaders = (request: HttpServerRequest.HttpServerRequest): Headers => {
  const headers = new Headers();
  headers.set("content-type", "application/json");
  if (request.headers["cookie"] !== undefined) headers.set("cookie", request.headers["cookie"]);
  if (request.headers["authorization"] !== undefined) {
    headers.set("authorization", request.headers["authorization"]);
  }
  if (request.headers["origin"] !== undefined) headers.set("origin", request.headers["origin"]);
  return headers;
};

const loadConsent = Effect.fnUntraced(function* (
  principal: Principal,
  visitorSecret: HttpConfigValues["visitorSecret"],
  consentId: string,
) {
  const nowMs = yield* Clock.currentTimeMillis;
  const parsed = parseConsentRequest(consentId, nowMs);
  const notFound = NotFound.make({ entity: "Workspace", id: consentId });
  if (parsed === undefined || principal.credential._tag !== "Session") {
    return yield* notFound;
  }
  const sessionId = principal.credential.sessionId;
  const decision = yield* verifyWorkspaceConsent(parsed.oauthQuery, visitorSecret, sessionId);
  if (decision === undefined) return yield* notFound;
  return { principal, sessionId, parsed, decision, notFound, nowMs };
});

const loadClient = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  parsed: ParsedConsentRequest,
  consentId: string,
) {
  const rows = yield* sql<{
    client_id: string;
    name: string | null;
    icon: string | null;
    disabled: boolean | null;
    redirect_uris: ReadonlyArray<string> | string | null;
  }>`
      select client_id, name, icon, disabled, redirect_uris
      from auth.oauth_client
      where client_id = ${parsed.clientId}
      limit 1`.pipe(Effect.mapError(() => Unavailable.make({ dependency: "database" })));
  const client = rows[0];
  if (
    client === undefined ||
    client.disabled === true ||
    !redirectUriMatches(toStringArray(client.redirect_uris), parsed.redirectUri)
  ) {
    return yield* NotFound.make({ entity: "Workspace", id: consentId });
  }
  return client;
});

type LoadedConsent = Effect.Success<ReturnType<typeof loadConsent>>;
type ProviderDecision = Parameters<typeof processWorkspaceConsent>[0];
type OauthConsentPayload = HttpApiEndpoint.Request<
  typeof Api.groups.oauthConsent.endpoints.decide
>["payload"];

const approveConsent = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  workspaces: Workspaces["Service"],
  caller: Caller,
  consent: LoadedConsent,
  payload: Extract<OauthConsentPayload, { _tag: "Approve" }>,
) {
  const { principal, sessionId, parsed, notFound, nowMs } = consent;
  // Membership removal and role changes take this same workspace lock.
  const openWorkspaces = yield* sql`
      select id from workspaces
      where id = ${payload.workspace} and closed_at is null
      for update
    `;
  if (openWorkspaces.length === 0) return yield* notFound;
  const member = yield* workspaces.enter(caller, payload.workspace, {
    scopes: "all",
    channel: principal.channel,
  });
  const expanded = expandAccess(payload.grant);
  const requestedSet = new Set(parsed.requestedScopes);
  const offerable = Arr.filter(grantableScopesForRole(member.role), (scope) =>
    requestedSet.has(scope),
  );
  if (
    expanded.scopes.length === 0 ||
    Arr.some(expanded.scopes, (scope) => !offerable.includes(scope))
  ) {
    return yield* Forbidden.make({ action: "grant.create" });
  }

  const wireScopes = wireScopesForGrant(expanded.access, expanded.scopes, parsed.offlineAccess);
  const referenceId = generateId();
  const now = DateTime.toDateUtc(DateTime.makeUnsafe(nowMs));
  const grants = yield* sql<{ id: string }>`
  insert into auth.oauth_consent as existing
    (id, reference_id, client_id, user_id, workspace_id, access, granted_scopes, scopes, created_at, updated_at)
  select ${referenceId}, ${referenceId}, ${parsed.clientId}, ${principal.userId},
    w.id, ${expanded.access}::access_mode, ${[...expanded.scopes]}::text[],
    ${[...wireScopes]}::text[], ${now}, ${now}
  from workspaces w where w.id = ${payload.workspace}::uuid and w.closed_at is null
  on conflict (client_id, user_id, workspace_id) do update set
    reference_id = existing.id,
    access = excluded.access,
    granted_scopes = excluded.granted_scopes,
    scopes = excluded.scopes,
    updated_at = excluded.updated_at
  returning id`;
  const grant = grants[0];
  if (grant === undefined) return yield* notFound;
  return {
    accept: true,
    grantId: grant.id,
    userId: principal.userId,
    sessionId,
    scopes: wireScopes,
  } satisfies ProviderDecision;
});

const replyToConsent = Effect.fnUntraced(function* (
  auth: AuthServer["Service"],
  appOrigin: string,
  request: HttpServerRequest.HttpServerRequest,
  consent: LoadedConsent,
  providerDecision: ProviderDecision,
) {
  const { parsed, notFound } = consent;
  const { accept } = providerDecision;
  const providerBody = yield* encodeProviderConsent({
    accept,
    oauth_query: parsed.oauthQuery,
  }).pipe(Effect.orDie);
  const runAuth = yield* bindAuthLogging;
  const response = yield* forwardProviderDecision(providerDecision, () =>
    runAuth(() =>
      auth.handler(
        new Request(`${appOrigin}/api/auth/oauth2/consent`, {
          method: "POST",
          headers: forwardHeaders(request),
          body: providerBody,
        }),
      ),
    ),
  );
  if (response.status >= 500) return yield* Unavailable.make({ dependency: "database" });
  if (!response.ok) return yield* notFound;

  const { url: callback } = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: () => notFound,
  }).pipe(
    Effect.flatMap(decodeProviderCallback),
    Effect.mapError(() => notFound),
  );
  if (
    accept
      ? !callback.searchParams.has("code")
      : callback.searchParams.get("error") !== "access_denied"
  ) {
    return yield* Invalid.make({
      issues: [{ path: ["consentId"], code: "request.malformed" }],
    });
  }
  return { redirectTo: callback.href };
});

const makeGetConsent = (
  sql: SqlClient.SqlClient,
  workspaces: Workspaces["Service"],
  config: HttpConfigValues,
) =>
  Effect.fn("OauthConsentService.getConsent")(function* (
    caller: Caller,
    principal: Principal,
    consentId: string,
  ) {
    const { parsed, decision, notFound } = yield* loadConsent(
      principal,
      config.visitorSecret,
      consentId,
    );
    const used = yield* sql`select id from auth.verification where id = ${decision.id}`.pipe(
      Effect.mapError(() => Unavailable.make({ dependency: "database" })),
    );
    if (used.length > 0) return yield* notFound;

    const client = yield* loadClient(sql, parsed, consentId);
    const mine = yield* workspaces.listMine(caller);

    const requestedSet = new Set(parsed.requestedScopes);
    const consentWorkspaces = Arr.map(mine, (ws) => {
      const grantable = grantableScopesForRole(ws.role);
      const offerable = Arr.filter(grantable, (scope) => requestedSet.has(scope));
      return {
        id: ws.id,
        name: ws.name,
        role: ws.role,
        maxAccess: maxAccessForRole(ws.role),
        grantableScopes: [...grantable],
        offerableScopes: offerable,
      };
    });

    return {
      client: {
        id: client.client_id,
        name: client.name ?? client.client_id,
        redirectHost: parsed.redirectHost,
        logoUri: client.icon ?? null,
      },
      requestedAccess: parsed.requestedAccess,
      requestedScopes: [...parsed.requestedScopes],
      workspaces: consentWorkspaces,
    };
  });

const makeDecide = (
  sql: SqlClient.SqlClient,
  workspaces: Workspaces["Service"],
  auth: AuthServer["Service"],
  config: HttpConfigValues,
) =>
  Effect.fn("OauthConsentService.decide")(function* (params: {
    readonly caller: Caller;
    readonly principal: Principal;
    readonly request: HttpServerRequest.HttpServerRequest;
    readonly consentId: string;
    readonly payload: OauthConsentPayload;
  }) {
    const { caller, principal, request, consentId, payload } = params;
    const consent = yield* loadConsent(principal, config.visitorSecret, consentId);
    yield* loadClient(sql, consent.parsed, consentId);

    return yield* transactionWithRetry(
      Effect.gen(function* () {
        const { decision, notFound } = consent;
        const claimed = yield* sql`
          insert into auth.verification (id, identifier, value, expires_at)
          values (${decision.id}, ${decision.id}, '', ${decision.expiresAt})
          on conflict (id) do nothing
          returning id`;
        if (claimed.length === 0) return yield* notFound;
        const providerDecision =
          payload._tag === "Approve"
            ? yield* approveConsent(sql, workspaces, caller, consent, payload)
            : ({ accept: false } as const);
        return yield* replyToConsent(auth, config.appOrigin, request, consent, providerDecision);
      }),
    ).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchTag("SqlError", () => Unavailable.make({ dependency: "database" })),
    );
  });

export interface OauthConsentServiceApi {
  readonly getConsent: ReturnType<typeof makeGetConsent>;
  readonly decide: ReturnType<typeof makeDecide>;
}

export class OauthConsentService extends Context.Service<
  OauthConsentService,
  OauthConsentServiceApi
>()("@kvitbit/server/auth/oauthConsentService") {}

export const OauthConsentServiceLive: Layer.Layer<
  OauthConsentService,
  never,
  SqlClient.SqlClient | Workspaces | AuthServer | HttpConfig
> = Layer.effect(
  OauthConsentService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const workspaces = yield* Workspaces;
    const auth = yield* AuthServer;
    const config = yield* HttpConfig;
    return OauthConsentService.of({
      getConsent: makeGetConsent(sql, workspaces, config),
      decide: makeDecide(sql, workspaces, auth, config),
    });
  }),
);
