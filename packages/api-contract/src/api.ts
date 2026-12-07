/** The one `HttpApi` (http-mcp-contracts section 3.1). */
import * as Arr from "effect/Array";
import * as HttpApi from "effect/http-api/HttpApi";
import * as OpenApi from "effect/http-api/OpenApi";
import { DeprecationHeaders } from "./deprecation";
import { describeApiErrors } from "./error-envelope";
import {
  MeGroup,
  MyWorkspacesGroup,
  OAuthConsentGroup,
  RegistryGroup,
  ThemesGroup,
} from "./groups/account";
import { AddressBooksGroup } from "./groups/addressBooks";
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
import {
  ApiKeysGroup,
  BrandingGroup,
  ConnectedAppsGroup,
  TeamGroup,
  WorkspaceGroup,
} from "./groups/workspace";
import { SchemaErrors } from "./security";
import { REST_API_POLICY_PATH, REST_API_POLICY_TITLE, restApiPolicy } from "./versioning";

export const API_PREFIX = "/api/v1";

/** Parse options for request payloads and queries: unknown fields are rejected. */
export const STRICT_REQUEST = { onExcessProperty: "error" } as const;

const rateLimitDescription = Arr.join(
  [
    'Rate-limited REST responses include `RateLimit` (for example, `"api-key";a=599;w=60`) and `RateLimit-Policy` (for example, `"api-key";q=600;w=60`).',
    "The REST tiers allow 600 requests per minute per API key and 1,200 per signed-in user. Public config, OpenAPI and API docs share 120 requests per minute per IP. Public challenges and invitation previews allow 30 requests per minute per IP, and public share links allow 120 per minute per IP. Registry requests, theme resolution, and branding PDF previews allow 20, 60, and 30 requests per minute per user, respectively.",
    "The headers report the tightest applicable quota. On HTTP 429 they identify the policy that rejected the request, and `Retry-After` gives the wait in seconds.",
  ],
  " ",
);

// Static text: the OpenAPI document carries no origin, so links stay relative.
const onboardingDescription = Arr.join(
  [
    "Kvitbit is a free personal project. Registration is self-serve: there are no pricing tiers, no sales form, and no paid plan.",
    "To get an API key: sign up at `/sign-up`, confirm your email address if Kvitbit sends a link, create a workspace (the app opens `/onboarding`), then, as a workspace owner or admin in a signed-in session, create a scoped key in Workspace Settings → API keys (`/w/<workspace-slug>/settings/api-keys`). Choose `read`, `read_write`, or `custom` access; scopes take the form `<area>:read` or `<area>:write`.",
    "Authenticate workspace requests with `Authorization: Bearer <key>`, where the key has the form `kvb_<key id>_<secret>`.",
    "There is no hosted write sandbox API: API keys and OAuth grants on a hosted instance always act on a real workspace. To test safely, run a local Docker sandbox with `docker compose` as described in the [developer guide](/developers.md#local-sandbox).",
  ],
  " ",
);

export class Api extends HttpApi.make("kvitbit")
  // public
  .add(ConfigGroup, BotProtectionGroup, PublicShareGroup, InvitationsGroup, CliAuthGroup)
  // account (session only, except registry and themes)
  .add(MeGroup, MyWorkspacesGroup, OAuthConsentGroup, RegistryGroup, ThemesGroup)
  .add(NotificationsGroup)
  .add(WorkspaceNotificationsGroup)
  // workspace (session or API Key, then Workspaces.enter)
  .add(WorkspaceGroup, TeamGroup, BrandingGroup, ApiKeysGroup, ConnectedAppsGroup)
  .add(ContactsGroup, PriceListGroup, DocumentsGroup, ShareLinksGroup)
  .add(PaymentsGroup, ExpensesGroup, TemplatesGroup, ReportsGroup, ImportsGroup)
  .add(AddressBooksGroup)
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
  .annotate(OpenApi.Version, "1.0.0")
  .annotate(OpenApi.Transform, describeApiErrors) {}
