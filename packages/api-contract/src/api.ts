/** The one `HttpApi` (http-mcp-contracts section 3.1). */
import * as Arr from "effect/Array";
import * as HttpApi from "effect/http-api/HttpApi";
import * as OpenApi from "effect/http-api/OpenApi";
import { DeprecationHeaders } from "./deprecation";
import {
  MeGroup,
  MyWorkspacesGroup,
  OAuthConsentGroup,
  RegistryGroup,
  ThemesGroup,
} from "./groups/account";
import { AddressBooksGroup } from "./groups/addressBooks";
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

export class Api extends HttpApi.make("kvitbit")
  // public
  .add(ConfigGroup, BotProtectionGroup, PublicShareGroup, InvitationsGroup)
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
  .annotate(OpenApi.Title, "kvitbit API")
  .annotate(
    OpenApi.Description,
    Arr.join([...restApiPolicy, `[${REST_API_POLICY_TITLE}](${REST_API_POLICY_PATH})`], "\n\n"),
  )
  .annotate(OpenApi.Version, "1.0.0") {}
