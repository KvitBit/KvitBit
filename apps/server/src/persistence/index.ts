/**
 * Core persistence over Postgres: the SQL `CoreStore`, one SQL layer per `CoreRepos` port and
 * the `UserDirectory` over Better Auth's user table. Everything requires only `SqlClient`;
 * provide `PgDatabaseLive` in production and `PgliteTestDatabase` in tests.
 */
import type {
  AddressBooksRepo,
  ContactsBackendRepo,
  CoreRepos,
  UserDirectory,
} from "@kvitbit/core";
import type { CoreStore } from "@kvitbit/core/ports";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import { CoreStoreSql } from "./CoreStoreSql";
import { AddressBooksRepoSql, ContactsBackendRepoSql } from "./repos/addressBooks";
import { ContactsRepoSql } from "./repos/contacts";
import { DeliveriesRepoSql } from "./repos/deliveries";
import { DocumentsRepoSql } from "./repos/documents";
import { ExpensesRepoSql } from "./repos/expenses";
import { ExportsRepoSql } from "./repos/exports";
import { FxFixingCacheSql } from "./repos/fxcache";
import { NotificationsRepoSql } from "./repos/notifications";
import { NumberingSeriesRepoSql } from "./repos/numbering";
import { PaymentsRepoSql } from "./repos/payments";
import { PriceListRepoSql } from "./repos/pricelist";
import { RecurringRepoSql } from "./repos/recurring";
import { ShareLinksRepoSql } from "./repos/sharelinks";
import { UserDirectorySql } from "./repos/userDirectory";
import { WorkspacesRepoSql } from "./repos/workspaces";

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
);

/** The SQL `CoreStore`, every repository port, the BYO address book repos and the `UserDirectory`. */
export const PersistenceLive: Layer.Layer<
  CoreStore | CoreRepos | AddressBooksRepo | ContactsBackendRepo | UserDirectory,
  never,
  SqlClient.SqlClient
> = Layer.mergeAll(
  CoreStoreSql,
  CoreReposSql,
  AddressBooksRepoSql,
  ContactsBackendRepoSql,
  UserDirectorySql,
);
