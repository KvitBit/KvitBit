/**
 * Test harness for the HTTP edge: `HttpRoutesLive` behind `HttpRouter.toWebHandler` on TestCore
 * (memory persistence and fakes). Credentials come from `FakePrincipalResolver` unless a test
 * provides the real one:
 *
 * - `Authorization: Bearer session:<userId>` -> mobile session principal;
 * - cookie `__Secure-kvitbit.session_token=session:<userId>` -> web session principal;
 * - `Authorization: Bearer kvb_key:<userId>:<workspaceId>:<scope,scope>` -> API Key principal.
 *
 * `harness.run` runs an effect against the same TestCore and database (SqlClient).
 *
 * Users are registered with `harness.addUser`; `harness.createWorkspace` creates a Workspace
 * owned by a user directly in core (as its Account caller).
 */
import { BunHttpServer } from "@effect/platform-bun";
import { type BotProtection, NoopBotProtection } from "@kvitbit/adapters/altcha";
import {
  DEV_PUSH_TOKEN_KEY,
  layerDisabledPush,
  layerPushTokenCipher,
} from "@kvitbit/adapters/push";
import {
  DEV_WEBHOOK_SECRET_KEY,
  generateWebhookSecret,
  layerDisabledWebhooks,
  layerWebhookSecretCipher,
} from "@kvitbit/adapters/webhook";
import { ApiKeyId, type Principal, SESSION_COOKIE, Unauthorized } from "@kvitbit/api-contract";
import {
  type AddressBooks,
  PersonalWebhooksLive,
  PushDevicesLive,
  WebhookSecretGenerator,
  WebhooksLive,
} from "@kvitbit/core";
import {
  PersonalWebhooksRepoMemory,
  TestCore,
  type TestCoreOptions,
  WebhooksRepoMemory,
} from "@kvitbit/core/testing";
import {
  Caller,
  type NewWorkspace,
  Scope,
  UserId,
  WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import type { EmailSender, PushSender, WebhookSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import {
  AuthServerLive,
  type AuthServerOverrides,
  makeAuthServerLayer,
} from "../../src/auth/AuthServerLive";
import { PrincipalResolver } from "../../src/auth/PrincipalResolver";
import { PrincipalResolverLive } from "../../src/auth/PrincipalResolverLive";
import { HttpConfigTest, HttpRoutesLive, RateLimiterMemory } from "../../src/http";
import { OriginGuardLive } from "../../src/http/edge/originGuard";
import { acceptLanguageLocale, bearerToken } from "../../src/http/edge/request";
import { McpConfigTest, McpRoutesLive } from "../../src/mcp";
import { McpSessionsRepoSql, PushDevicesRepoSql } from "../../src/persistence";
import {
  DocumentProjectionReplayMemory,
  ServerDocumentProjectionsLive,
} from "../../src/projections/documents";
import { type Analytics, AnalyticsNoop } from "../../src/runtime/analytics";
import { TestDatabase } from "./database";

export const ORIGIN = "https://kvitbit.test";
export const TEST_NOW = Date.UTC(2026, 10, 23, 9, 0, 0);

export interface TestUser {
  readonly id: UserId;
  readonly email: string;
  readonly name: string;
}

const cookieValue = (header: string | null, name: string) => {
  if (header === null) return;
  return Fn.pipe(
    header,
    Str.split(";"),
    Arr.map(Str.trim),
    Arr.findFirst(Str.startsWith(`${name}=`)),
    Option.map(Str.slice(name.length + 1)),
    Option.getOrUndefined,
  );
};

/** Resolves the fake credentials described above against `users`. */
const FakePrincipalResolver = (users: Map<string, TestUser>) =>
  Layer.succeed(
    PrincipalResolver,
    PrincipalResolver.of({
      fromApiRequest: (request) =>
        Effect.gen(function* () {
          const locale =
            acceptLanguageLocale(request.headers.get("accept-language") ?? undefined) ?? "cs";
          const bearer = bearerToken(request.headers.get("authorization") ?? undefined);
          const cookie = cookieValue(request.headers.get("cookie"), SESSION_COOKIE);
          const value = bearer ?? cookie;
          if (value === undefined) return yield* Unauthorized.make({ reason: "missing" });
          const [kind, userId = "", workspaceId = "", ...scopes] = Str.split(":")(value);
          const user = users.get(userId);
          if (user === undefined) return yield* Unauthorized.make({ reason: "invalid" });
          if (kind === "session") {
            return {
              userId: user.id,
              email: user.email,
              channel: bearer === undefined ? "web" : "mobile",
              locale,
              credential: {
                _tag: "Session",
                sessionId: `s-${userId}`,
                authenticatedAt: DateTime.formatIso(DateTime.makeUnsafe(TEST_NOW)),
              },
            } satisfies Principal;
          }
          if (kind === "kvb_key" && bearer !== undefined) {
            return {
              userId: user.id,
              email: user.email,
              channel: "api",
              locale,
              credential: {
                _tag: "ApiKey",
                keyId: ApiKeyId.make("01900000-0000-7000-8000-0000000000aa"),
                keyName: "test key",
                workspaceId: WorkspaceId.make(workspaceId),
                scopes: Fn.pipe(
                  Arr.join(scopes, ":"),
                  Str.split(","),
                  Arr.filter(Schema.is(Scope)),
                ),
              },
            } satisfies Principal;
          }
          return yield* Unauthorized.make({ reason: "invalid" });
        }),
      fromMcpBearer: () => Effect.fail(Unauthorized.make({ reason: "invalid" })),
    }),
  );

export interface HarnessOptions extends TestCoreOptions {
  readonly withMcp?: boolean;
  /** Replace the fake resolver (e.g. `"live"` for `PrincipalResolverLive`, or a custom layer). */
  readonly principalResolver?: "live" | Layer.Layer<PrincipalResolver>;
  readonly botProtection?:
    | Layer.Layer<BotProtection>
    | Layer.Layer<BotProtection, never, import("effect/sql").SqlClient.SqlClient>;
  readonly authOverrides?: AuthServerOverrides;
  readonly authEmailSender?: Layer.Layer<EmailSender>;
  readonly logger?: Layer.Layer<never>;
  readonly config?: Parameters<typeof HttpConfigTest>[0];
  readonly analytics?: Layer.Layer<Analytics>;
  readonly feedbackFetch?: typeof globalThis.fetch;
  /** Push transport; defaults to `disabled`, as in an unconfigured deployment. */
  readonly pushSender?: Layer.Layer<PushSender>;
  /** Default: disabled (no webhook POSTs). */
  readonly webhookSender?: Layer.Layer<WebhookSender>;
  /** Replaces the HTTP layer's `AddressBooks` (default: the core service over the fake remote book). */
  readonly addressBooks?: Layer.Layer<AddressBooks>;
}

export const makeHarness = (options: HarnessOptions = {}) => {
  const users = new Map<string, TestUser>();
  const memoMap = Layer.makeMemoMapUnsafe();
  // TestCore on memory ports, plus a migrated PGlite database (SqlClient) for the edge's own
  // tables (auth.*, user_preferences, rate limits). Both are memoized, so the web handler and
  // `run` share one instance.
  const configLayer = HttpConfigTest(options.config);
  const projectedTestCore = ServerDocumentProjectionsLive.pipe(
    Layer.provide(DocumentProjectionReplayMemory),
    Layer.provideMerge(TestCore(options)),
  );
  const dbAndCore = Layer.mergeAll(
    projectedTestCore,
    TestDatabase,
    configLayer,
    options.analytics ?? AnalyticsNoop,
  ).pipe(Layer.provideMerge(TestClock.layer()));
  const botLayer = (options.botProtection ?? NoopBotProtection).pipe(Layer.provide(dbAndCore));
  // Layer.fresh avoids sharing memoMap instances with TestCore's default disabled push/webhook wiring.
  const pushLayer = Layer.fresh(PushDevicesLive).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        PushDevicesRepoSql,
        options.pushSender ?? layerDisabledPush,
        layerPushTokenCipher(DEV_PUSH_TOKEN_KEY),
      ),
    ),
    Layer.provide(dbAndCore),
  );
  // Memory repo: TestCore keeps Workspaces in memory, so the SQL table's FK has no parent row.
  const webhookPorts = Layer.mergeAll(
    Layer.fresh(WebhooksRepoMemory),
    Layer.fresh(PersonalWebhooksRepoMemory),
    options.webhookSender ?? layerDisabledWebhooks,
    layerWebhookSecretCipher(DEV_WEBHOOK_SECRET_KEY),
    Layer.succeed(WebhookSecretGenerator, { generate: generateWebhookSecret }),
  );
  const webhookLayer = Layer.mergeAll(
    Layer.fresh(WebhooksLive),
    Layer.fresh(PersonalWebhooksLive),
  ).pipe(Layer.provideMerge(webhookPorts), Layer.provide(dbAndCore));
  const mcpSessionsLayer = McpSessionsRepoSql.pipe(Layer.provide(dbAndCore));
  const baseCore = Layer.mergeAll(dbAndCore, botLayer, pushLayer, webhookLayer, mcpSessionsLayer);
  const authLayer = (
    options.authOverrides === undefined
      ? AuthServerLive
      : makeAuthServerLayer(options.authOverrides)
  ).pipe(Layer.provide(options.authEmailSender ?? Layer.empty), Layer.provide(baseCore));
  const core = Layer.merge(baseCore, authLayer);
  const resolverLayer =
    options.principalResolver === "live"
      ? PrincipalResolverLive.pipe(Layer.provide(core))
      : (options.principalResolver ?? FakePrincipalResolver(users));
  const routes =
    options.withMcp === true
      ? Layer.merge(
          HttpRoutesLive,
          McpRoutesLive.pipe(Layer.provide(McpConfigTest({ appOrigin: ORIGIN }))),
        )
      : HttpRoutesLive;
  const app = routes.pipe(
    Layer.provide(OriginGuardLive),
    Layer.provide([
      core,
      resolverLayer,
      RateLimiterMemory,
      options.addressBooks ?? Layer.empty,
      BunHttpServer.layerHttpServices,
      options.feedbackFetch === undefined
        ? Layer.empty
        : Layer.succeed(FetchHttpClient.Fetch, options.feedbackFetch),
    ]),
    Layer.provideMerge(options.logger ?? Layer.empty),
  );
  const web = HttpRouter.toWebHandler(app, {
    memoMap,
    disableLogger: true,
    routerConfig: { maxParamLength: 2048 },
  });
  const runtime = ManagedRuntime.make(core, { memoMap });

  const fetch = (path: string, init: RequestInit = {}) =>
    web.handler(new Request(`${ORIGIN}${path}`, init));

  const addUser = (name: string): TestUser => {
    const id = UserId.make(
      `01900000-0000-7000-8000-${Str.padStart(12, "0")(String(users.size + 1))}`,
    );
    const user = { id, name, email: `${Str.toLowerCase(name)}@example.cz` };
    users.set(id, user);
    return user;
  };

  /** Creates a Workspace owned by `user` (as its Account caller) and returns the owner caller. */
  const createWorkspace = (user: TestUser, input: NewWorkspace = { name: "Alfa s.r.o." }) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const ws = yield* Workspaces;
        return yield* ws.create(
          Caller.account({ userId: user.id, email: user.email, locale: "cs", channel: "web" }),
          input,
        );
      }),
    );

  const dispose = () => web.dispose().then(() => runtime.dispose());

  return { fetch, addUser, createWorkspace, run: runtime.runPromise, runtime, dispose };
};

export type Harness = ReturnType<typeof makeHarness>;

/** Request headers for a user's credential. */
export const as = {
  mobile: (user: TestUser): Record<string, string> => ({
    authorization: `Bearer session:${user.id}`,
  }),
  web: (user: TestUser): Record<string, string> => ({
    cookie: `${SESSION_COOKIE}=session:${user.id}`,
    origin: ORIGIN,
  }),
  apiKey: (
    user: TestUser,
    workspaceId: string,
    scopes: ReadonlyArray<string>,
  ): Record<string, string> => ({
    authorization: `Bearer kvb_key:${user.id}:${workspaceId}:${Arr.join(scopes, ",")}`,
  }),
};

const encodeJsonBody = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));

export const json = <Body>(body: Body): RequestInit => {
  // JSON serialization calls a top-level toJSON with the empty key and omits unrepresentable values.
  const wrapped = Option.getOrThrowWith(
    encodeJsonBody({ "": body }),
    () => new TypeError("Expected a JSON body"),
  );
  return {
    body: wrapped === "{}" ? undefined : Str.slice('{"":'.length, -1)(wrapped),
    headers: { "content-type": "application/json" },
  };
};
