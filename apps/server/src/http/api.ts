/**
 * The `Api` HttpApi at `/api/v1` with every group, its middleware, `openapi.json` and the
 * webhook payload JSON Schema.
 */
import {
  API_PREFIX,
  Api,
  makeApiErrorBody,
  RATE_LIMITS,
  webhooksJsonSchema,
} from "@kvitbit/api-contract";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiScalar from "effect/http-api/HttpApiScalar";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Layer from "effect/Layer";
import type * as Types from "effect/Types";
import { ApiKeysServiceLive } from "../auth/apiKeysService";
import { CliAuthServiceLive } from "../auth/cliAuthService";
import { MeServiceLive } from "../auth/meService";
import { OauthConsentServiceLive } from "../auth/oauthConsentService";
import { apiDocsRoute, openApiPaths, webhooksSchemaRoute } from "./apiPaths";
import { HttpConfig } from "./config";
import { apiRouteEntries, registerMethodNotAllowed } from "./edge/apiErrors";
import { DeprecationHeadersLive } from "./edge/deprecation";
import { EdgeMiddlewareLive } from "./edge/middleware";
import { RateLimiter } from "./edge/RateLimiter";
import { consumeRestRateLimit } from "./edge/rateLimitHeaders";
import { clientIp } from "./edge/request";
import { SchemaErrorsLive } from "./edge/response";
import { AddressBooksGroupLive } from "./groups/addressBooks";
import { ApiKeysGroupLive } from "./groups/apiKeys";
import { BankMovementsGroupLive } from "./groups/bankMovements";
import { BotProtectionGroupLive } from "./groups/botProtection";
import { BrandingGroupLive } from "./groups/branding";
import { CliAuthGroupLive } from "./groups/cliAuth";
import { ConfigGroupLive } from "./groups/config";
import { ConnectedAppsGroupLive } from "./groups/connectedApps";
import { ContactsGroupLive } from "./groups/contacts";
import { DocumentsGroupLive } from "./groups/documents";
import { ExpensesGroupLive } from "./groups/expenses";
import { ImportsGroupLive } from "./groups/imports";
import { InvitationsGroupLive } from "./groups/invitations";
import { MeGroupLive } from "./groups/me";
import { MyWorkspacesGroupLive } from "./groups/myWorkspaces";
import { NotificationsGroupLive } from "./groups/notifications";
import { OauthConsentGroupLive } from "./groups/oauthConsent";
import { PaymentsGroupLive } from "./groups/payments";
import { PriceListGroupLive } from "./groups/priceList";
import { PublicShareGroupLive } from "./groups/publicShare";
import { RegistryGroupLive } from "./groups/registry";
import { ReportsGroupLive } from "./groups/reports";
import { ShareLinksGroupLive } from "./groups/shareLinks";
import { SyncGroupLive } from "./groups/sync";
import { TaxProfileGroupLive } from "./groups/taxProfile";
import { TeamGroupLive } from "./groups/team";
import { TemplatesGroupLive } from "./groups/templates";
import { ThemesGroupLive } from "./groups/themes";
import { WorkspaceGroupLive } from "./groups/workspace";
import { WorkspaceNotificationsGroupLive } from "./groups/workspaceNotifications";
import { WorkspaceWebhooksGroupLive } from "./groups/workspaceWebhooks";

const ApiGroupsLive = Layer.mergeAll(
  ConfigGroupLive,
  BotProtectionGroupLive,
  PublicShareGroupLive,
  InvitationsGroupLive,
  CliAuthGroupLive,
  MeGroupLive,
  MyWorkspacesGroupLive,
  NotificationsGroupLive,
  OauthConsentGroupLive,
  RegistryGroupLive,
  ThemesGroupLive,
  WorkspaceGroupLive,
  TeamGroupLive,
  BrandingGroupLive,
  ApiKeysGroupLive,
  ConnectedAppsGroupLive,
  ContactsGroupLive,
  PriceListGroupLive,
  SyncGroupLive,
  DocumentsGroupLive,
  ShareLinksGroupLive,
  PaymentsGroupLive,
  BankMovementsGroupLive,
  ExpensesGroupLive,
  TemplatesGroupLive,
  ReportsGroupLive,
  ImportsGroupLive,
  AddressBooksGroupLive,
  TaxProfileGroupLive,
  WorkspaceNotificationsGroupLive,
  WorkspaceWebhooksGroupLive,
).pipe(
  Layer.provide([
    DeprecationHeadersLive,
    EdgeMiddlewareLive,
    SchemaErrorsLive,
    ApiKeysServiceLive,
    CliAuthServiceLive,
    MeServiceLive,
    OauthConsentServiceLive,
  ]),
);

const metadataPaths = new Set<string>([
  `${API_PREFIX}/config`,
  ...openApiPaths,
  apiDocsRoute[1],
  webhooksSchemaRoute[1],
]);

const OpenApiRoutesLive = HttpRouter.use(
  Effect.fn("mountOpenApiRoutes")(function* (router: HttpRouter.HttpRouter) {
    const document = yield* Effect.cached(
      Effect.sync(() => Api.pipe(OpenApi.fromApi, HttpServerResponse.jsonUnsafe)),
    );
    for (const path of openApiPaths) yield* router.add("GET", path, document);
  }),
);

const webhooksSchemaResponse = HttpServerResponse.jsonUnsafe(webhooksJsonSchema, {
  contentType: "application/schema+json",
});

/** `webhooks.schema.json`: static like `openapi.json`, built once. */
const WebhooksSchemaRouteLive = HttpRouter.use((router) =>
  router.add(...webhooksSchemaRoute, Effect.succeed(webhooksSchemaResponse)),
);

const PublicMetadataLimitLive = HttpRouter.middleware(
  Effect.gen(function* () {
    const config = yield* HttpConfig;
    const limiter = yield* RateLimiter;
    const policy = { name: "public-metadata", rule: RATE_LIMITS.publicMetadata };

    return Effect.fnUntraced(function* (
      handle: Effect.Effect<HttpServerResponse.HttpServerResponse, Types.unhandled>,
    ) {
      const { route } = yield* HttpRouter.RouteContext;
      if (!metadataPaths.has(route.path)) return yield* handle;
      const request = yield* HttpServerRequest.HttpServerRequest;

      return yield* consumeRestRateLimit(limiter, policy, clientIp(request, config)).pipe(
        Effect.matchEffect({
          onSuccess: () => handle,
          onFailure: ({ retryAfterSeconds }) =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe(
                makeApiErrorBody(429, { _tag: "RateLimited", retryAfterSeconds }),
                { status: 429, headers: { "retry-after": String(retryAfterSeconds) } },
              ),
            ),
        }),
      );
    });
  }),
).layer;

const ApiMethodNotAllowedLive = HttpRouter.use((router) =>
  registerMethodNotAllowed(router, apiRouteEntries),
);

/** Registers the HttpApi, OpenAPI document, webhook JSON Schema and public API reference. */
export const ApiRoutesLive = Layer.mergeAll(
  HttpApiBuilder.layer(Api).pipe(Layer.provide(ApiGroupsLive)),
  HttpApiScalar.layer(Api, { path: apiDocsRoute[1] }),
  OpenApiRoutesLive,
  WebhooksSchemaRouteLive,
  ApiMethodNotAllowedLive,
).pipe(Layer.provide(PublicMetadataLimitLive), HttpRouter.provideRequest(Digest.layerWebCrypto));
