/**
 * Core persistence over Postgres: the SQL `CoreStore`, one SQL layer per `CoreRepos` port and
 * the `UserDirectory` over Better Auth's user table. Everything requires only `SqlClient`;
 * provide `PgDatabaseLive` in production and `PgliteTestDatabase` in tests.
 */
import type {
  CoreRepos,
  PersonalWebhooksRepo,
  PushDevicesRepo,
  SystemNoticesRepo,
  UserDirectory,
  WebhooksRepo,
} from "@kvitbit/core";
import type { CoreStore } from "@kvitbit/core/ports";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import { CoreStoreSql } from "./CoreStoreSql";
import { AddressBooksRepoSql, ContactsBackendRepoSql } from "./repos/addressBooks";
import { BankMovementsRepoSql } from "./repos/bankMovements";
import { ContactsRepoSql } from "./repos/contacts";
import { CredentialsRepoSql } from "./repos/credentials";
import { DeliveriesRepoSql } from "./repos/deliveries";
import { DocumentsRepoSql } from "./repos/documents";
import { ExpensesRepoSql } from "./repos/expenses";
import { ExportsRepoSql } from "./repos/exports";
import { FxFixingCacheSql } from "./repos/fxcache";
import { type McpSessionsRepo, McpSessionsRepoSql } from "./repos/mcpSessions";
import { NotificationSettingsRepoSql } from "./repos/notificationSettings";
import { NotificationsRepoSql } from "./repos/notifications";
import { NumberingSeriesRepoSql } from "./repos/numbering";
import { PaymentsRepoSql } from "./repos/payments";
import { PersonalWebhooksRepoSql } from "./repos/personalWebhooks";
import { PriceListRepoSql } from "./repos/pricelist";
import { PushDevicesRepoSql } from "./repos/pushDevices";
import { RecurringRepoSql } from "./repos/recurring";
import { ShareLinksRepoSql } from "./repos/sharelinks";
import { SystemNoticesRepoSql } from "./repos/systemNotices";
import { TaxProfilesRepoSql } from "./repos/taxProfiles";
import { UserDirectorySql } from "./repos/userDirectory";
import { WorkspacesRepoSql } from "./repos/workspaces";
import { WebhooksRepoSql } from "./repos/workspaceWebhooks";

export { PgDatabaseLive, PgliteTestDatabase, PgWorkerDatabaseLive } from "./database";

/** Every `CoreRepos` port over Postgres. */
const CoreReposSql: Layer.Layer<CoreRepos, never, SqlClient.SqlClient> = Layer.mergeAll(
  WorkspacesRepoSql,
  ContactsRepoSql,
  PriceListRepoSql,
  NumberingSeriesRepoSql,
  DocumentsRepoSql,
  DeliveriesRepoSql,
  PaymentsRepoSql,
  ShareLinksRepoSql,
  ExpensesRepoSql,
  RecurringRepoSql,
  ExportsRepoSql,
  FxFixingCacheSql,
  NotificationsRepoSql,
  NotificationSettingsRepoSql,
  AddressBooksRepoSql,
  ContactsBackendRepoSql,
  TaxProfilesRepoSql,
  BankMovementsRepoSql,
  CredentialsRepoSql,
);

export { CredentialsRepoSql } from "./repos/credentials";
export { McpSessionsRepo, McpSessionsRepoSql } from "./repos/mcpSessions";
export { PersonalWebhooksRepoSql } from "./repos/personalWebhooks";
export { PushDevicesRepoSql } from "./repos/pushDevices";
export { SystemNoticesRepoSql } from "./repos/systemNotices";
export { WebhooksRepoSql } from "./repos/workspaceWebhooks";

/** The SQL `CoreStore`, every repository port, push/webhook registries, MCP sessions and `UserDirectory`. */
export const PersistenceLive: Layer.Layer<
  | CoreStore
  | CoreRepos
  | PushDevicesRepo
  | SystemNoticesRepo
  | WebhooksRepo
  | PersonalWebhooksRepo
  | McpSessionsRepo
  | UserDirectory,
  never,
  SqlClient.SqlClient
> = Layer.mergeAll(
  CoreStoreSql,
  CoreReposSql,
  PushDevicesRepoSql,
  SystemNoticesRepoSql,
  WebhooksRepoSql,
  PersonalWebhooksRepoSql,
  McpSessionsRepoSql,
  UserDirectorySql,
);
