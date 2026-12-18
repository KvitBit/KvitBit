/** The one `HttpApi` (http-mcp-contracts section 3.1). */
import * as Arr from "effect/Array";
import * as HttpApi from "effect/http-api/HttpApi";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { OAUTH_SCOPES_SUPPORTED, type OAuthScopeToken } from "./access";
import { DeprecationHeaders } from "./deprecation";
import { REGISTRATION_CHECK, REGISTRATION_PATH, SANDBOX_CHECK } from "./docs/pages/developers";
import { describeApiErrors } from "./error-envelope";
import {
  MeGroup,
  MyWorkspacesGroup,
  OAuthConsentGroup,
  RegistryGroup,
  ThemesGroup,
} from "./groups/account";
import { AddressBooksGroup } from "./groups/addressBooks";
import { BankMovementsGroup } from "./groups/bankMovements";
import { CliAuthGroup } from "./groups/cliAuth";
import { DocumentsGroup, ShareLinksGroup } from "./groups/documents";
import { ImportsGroup } from "./groups/imports";
import { NotificationsGroup, WorkspaceNotificationsGroup } from "./groups/notifications";
import {
  BotProtectionGroup,
  ConfigGroup,
  InvitationsGroup,
  PublicShareGroup,
} from "./groups/public";
import {
  ContactsGroup,
  ExpensesGroup,
  PaymentsGroup,
  PriceListGroup,
  ReportsGroup,
  TemplatesGroup,
} from "./groups/records";
import { SyncGroup } from "./groups/sync";
import { TaxProfileGroup } from "./groups/taxProfile";
import {
  ApiKeysGroup,
  BrandingGroup,
  ConnectedAppsGroup,
  TeamGroup,
  WorkspaceGroup,
} from "./groups/workspace";
import { EndpointBodyLimit, EndpointRateLimit } from "./http";
import { RATE_LIMITS, rateLimitText, restQuotaGuide } from "./rateLimits";
import { SchemaErrors } from "./security";
import { REST_API_POLICY_PATH, REST_API_POLICY_TITLE, restApiPolicy } from "./versioning";
import { addWebhooksToOpenApi } from "./webhooks";

export const API_PREFIX = "/api/v1";

/** Parse options for request payloads and queries: unknown fields are rejected. */
export const STRICT_REQUEST = { onExcessProperty: "error" } as const;

const describeScope = (scope: OAuthScopeToken) => {
  switch (scope) {
    case "offline_access":
      return "Request a refresh token.";
    case "kvitbit:read":
      return "Read all workspace areas.";
    case "kvitbit:write":
      return "Read and write all workspace areas.";
    default: {
      const [, area, level] = Str.split(scope, ":");
      return level === "read" ? `Read ${area}.` : `Read and write ${area}.`;
    }
  }
};

// MCP tokens are not REST credentials. Publish the scheme without applying it to REST operations.
const mcpOAuth = {
  type: "oauth2",
  description: "OAuth 2.1 with PKCE for the /mcp endpoint only.",
  "x-registration-url": REGISTRATION_PATH,
  flows: {
    authorizationCode: {
      authorizationUrl: "/api/auth/oauth2/authorize",
      tokenUrl: "/api/auth/oauth2/token",
      scopes: Rec.fromEntries(
        Arr.map(OAUTH_SCOPES_SUPPORTED, (scope) => [scope, describeScope(scope)]),
      ),
    },
  },
};

const restLimits = [
  RATE_LIMITS.apiKey,
  RATE_LIMITS.session,
  RATE_LIMITS.publicMetadata,
  RATE_LIMITS.botChallenge,
  RATE_LIMITS.cliAuthStart,
  RATE_LIMITS.cliAuthPoll,
  RATE_LIMITS.invitationPeek,
  RATE_LIMITS.shareLink,
  RATE_LIMITS.registry,
  RATE_LIMITS.themeResolve,
  RATE_LIMITS.previewPdf,
] as const;

const rateLimitDescription = Arr.join(
  [
    `Rate-limited REST responses include \`RateLimit\` (for example, \`"api-key";a=${RATE_LIMITS.apiKey.max - 1};w=${RATE_LIMITS.apiKey.windowSeconds}\`) and \`RateLimit-Policy\` (for example, \`"api-key";q=${RATE_LIMITS.apiKey.max};w=${RATE_LIMITS.apiKey.windowSeconds}\`).`,
    `Limits: ${Arr.join(
      Arr.map(restLimits, (limit) => `${limit.applies}: ${rateLimitText(limit)} per ${limit.per}.`),
      " ",
    )}`,
    restQuotaGuide,
  ],
  " ",
);

// Static text: the OpenAPI document carries no origin, so links stay relative.
const onboardingDescription = Arr.join(
  [
    "Kvitbit is a free personal project. Registration is self-serve: there are no pricing tiers, no sales form, and no paid plan.",
    "To get an API key: [sign up](/sign-up), confirm your email address if Kvitbit sends a link, create a workspace (the app opens `/onboarding`), then, as a workspace owner or admin in a signed-in session, create a scoped key in Workspace Settings → API keys (`/w/<workspace-slug>/settings/api-keys`). Choose `read`, `read_write`, or `custom` access; scopes take the form `<area>:read` or `<area>:write`.",
    "The app sends `POST /api/v1/workspaces/{workspaceId}/api-keys` with your session.",
    "Authenticate workspace requests with `Authorization: Bearer <key>`, where the key has the form `kvb_<key id>_<secret>`.",
    REGISTRATION_CHECK,
    "There is no hosted write sandbox API: API keys and OAuth grants on a hosted instance always act on a real workspace. To test safely, run a local Docker sandbox with `docker compose` as described in the [developer guide](/developers.md#local-sandbox).",
    SANDBOX_CHECK,
  ],
  " ",
);

const AnnotatedBrandingGroup = BrandingGroup.add(
  BrandingGroup.endpoints.previewPdf.annotate(EndpointRateLimit, "previewPdf"),
  BrandingGroup.endpoints.updateBranding.annotate(EndpointBodyLimit, "theme"),
);

const AnnotatedContactsGroup = ContactsGroup.add(
  ContactsGroup.endpoints.fromIco.annotate(EndpointRateLimit, "registry"),
);

const AnnotatedReportsGroup = ReportsGroup.add(
  ReportsGroup.endpoints.taxExportPreview.annotate(EndpointBodyLimit, "taxExport"),
  ReportsGroup.endpoints.taxExport.annotate(EndpointBodyLimit, "taxExport"),
);

export class Api extends HttpApi.make("kvitbit")
  // public
  .add(ConfigGroup, BotProtectionGroup, PublicShareGroup, InvitationsGroup, CliAuthGroup)
  // account (session only, except registry and themes)
  .add(MeGroup, MyWorkspacesGroup, OAuthConsentGroup, RegistryGroup, ThemesGroup)
  .add(NotificationsGroup)
  .add(WorkspaceNotificationsGroup)
  // workspace (session or API Key, then Workspaces.enter)
  .add(WorkspaceGroup, TeamGroup, AnnotatedBrandingGroup, ApiKeysGroup, ConnectedAppsGroup)
  .add(AnnotatedContactsGroup, PriceListGroup, DocumentsGroup, ShareLinksGroup)
  .add(
    PaymentsGroup,
    BankMovementsGroup,
    ExpensesGroup,
    TemplatesGroup,
    AnnotatedReportsGroup,
    ImportsGroup,
  )
  .add(AddressBooksGroup, SyncGroup, TaxProfileGroup)
  .prefix(API_PREFIX)
  .middleware(SchemaErrors)
  // Register the response hook before any middleware can fail the request.
  .middleware(DeprecationHeaders)
  // Strict request bodies and query strings (section 3.2). Scoped to requests: headers keep
  // Schema defaults (they carry undeclared transport headers) and responses are not affected.
  // Limits: a payload whose domain schema is open (OpenStruct or a branded Unknown, such as
  // ContactInput or PriceListItemInput) accepts unknown fields until domain closes it, and an
  // endpoint without a query schema does not decode its query string at all.
  .annotate(HttpApi.PayloadParseOptions, STRICT_REQUEST)
  .annotate(HttpApi.QueryParseOptions, STRICT_REQUEST)
  .annotate(OpenApi.Title, "Kvitbit API Documentation")
  .annotate(
    OpenApi.Description,
    Arr.join(
      [
        onboardingDescription,
        ...restApiPolicy,
        `[${REST_API_POLICY_TITLE}](${REST_API_POLICY_PATH})`,
        rateLimitDescription,
      ],
      "\n\n",
    ),
  )
  .annotate(OpenApi.Servers, [
    { url: "/", description: "Current Kvitbit instance" },
    {
      url: "http://localhost:8080",
      description: "Local Docker sandbox after setup. Use local credentials only.",
    },
  ])
  .annotate(OpenApi.Version, "1.0.0")
  .annotate(OpenApi.Transform, (spec) => {
    const document = addWebhooksToOpenApi(describeApiErrors(spec));
    const components = document["components"];
    return {
      ...document,
      components: {
        ...components,
        securitySchemes: { ...components["securitySchemes"], mcpOAuth },
      },
    };
  }) {}
