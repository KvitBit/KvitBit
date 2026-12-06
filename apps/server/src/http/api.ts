/** The `Api` HttpApi at `/api/v1` with every group, its middleware and `openapi.json`. */
import { Api } from "@kvitbit/api-contract";
import * as Digest from "effect/crypto/Digest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiScalar from "effect/http-api/HttpApiScalar";
import * as Layer from "effect/Layer";
import { DeprecationHeadersLive } from "./edge/deprecation";
import { EdgeMiddlewareLive } from "./edge/middleware";
import { SchemaErrorsLive } from "./edge/response";
import { AddressBooksGroupLive } from "./groups/addressBooks";
import { ApiKeysGroupLive } from "./groups/apiKeys";
import { BotProtectionGroupLive } from "./groups/botProtection";
import { BrandingGroupLive } from "./groups/branding";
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
import { TeamGroupLive } from "./groups/team";
import { TemplatesGroupLive } from "./groups/templates";
import { ThemesGroupLive } from "./groups/themes";
import { WorkspaceGroupLive } from "./groups/workspace";
import { WorkspaceNotificationsGroupLive } from "./groups/workspaceNotifications";

const ApiGroupsLive = Layer.mergeAll(
  ConfigGroupLive,
  BotProtectionGroupLive,
  PublicShareGroupLive,
  InvitationsGroupLive,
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
  DocumentsGroupLive,
  ShareLinksGroupLive,
  PaymentsGroupLive,
  ExpensesGroupLive,
  TemplatesGroupLive,
  ReportsGroupLive,
  ImportsGroupLive,
  AddressBooksGroupLive,
  WorkspaceNotificationsGroupLive,
).pipe(Layer.provide([DeprecationHeadersLive, EdgeMiddlewareLive, SchemaErrorsLive]));

/** Registers the HttpApi, OpenAPI document, and public API reference. */
export const ApiRoutesLive = Layer.merge(
  HttpApiBuilder.layer(Api, { openapiPath: "/api/v1/openapi.json" }).pipe(
    Layer.provide(ApiGroupsLive),
  ),
  HttpApiScalar.layer(Api, { path: "/api/v1/docs" }),
).pipe(HttpRouter.provideRequest(Digest.layerWebCrypto));
