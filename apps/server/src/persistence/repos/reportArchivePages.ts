import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlConnection from "effect/sql/SqlConnection";
import type * as SqlError from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";

const ARCHIVE_PAGE_SIZE = 128;
type ArchiveTable = "documents" | "payments" | "expenses" | "attachments";

const readArchivePage = <Row extends { readonly id: string }, A, E, R>(
  sql: SqlClient.SqlClient,
  columns: Statement.Fragment,
  source: Statement.Fragment,
  project: (rows: ReadonlyArray<Row>) => Effect.Effect<ReadonlyArray<A>, E, R>,
  lastId: string,
  after: string | null,
) =>
  sql
    .withTransaction(
      Effect.gen(function* () {
        const cursor = after === null ? sql`` : sql`and id > ${after}::uuid`;
        const rows = yield* sql<Row>`
                    select ${columns} ${source} and id <= ${lastId}::uuid ${cursor}
                    order by id limit ${ARCHIVE_PAGE_SIZE}
                  `;
        const end = rows.at(-1);
        if (end === undefined) return [[], Option.none()] as const;
        const projected = yield* project(rows);
        // Report filters can discard the entire page. Advance by the selected IDs.
        const next =
          rows.length === ARCHIVE_PAGE_SIZE && end.id !== lastId
            ? Option.some(end.id)
            : Option.none();
        return [[projected], next] as const;
      }),
    )
    .pipe(
      Effect.provideService(
        SqlClient.BeginTransaction,
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      ),
    );

/** Bound the scan at its first pull and release the transaction before emitting a page. */
export const archivePages: {
  <Row extends { readonly id: string }, A, E, R>(
    workspaceId: WorkspaceId,
    table: ArchiveTable,
    columns: Statement.Fragment,
    project: (rows: ReadonlyArray<Row>) => Effect.Effect<ReadonlyArray<A>, E, R>,
    filter?: Statement.Statement<SqlConnection.Row>,
  ): (sql: SqlClient.SqlClient) => Stream.Stream<ReadonlyArray<A>, E | SqlError.SqlError, R>;
  <Row extends { readonly id: string }, A, E, R>(
    sql: SqlClient.SqlClient,
    workspaceId: WorkspaceId,
    table: ArchiveTable,
    columns: Statement.Fragment,
    project: (rows: ReadonlyArray<Row>) => Effect.Effect<ReadonlyArray<A>, E, R>,
    filter?: Statement.Statement<SqlConnection.Row>,
  ): Stream.Stream<ReadonlyArray<A>, E | SqlError.SqlError, R>;
} = Fn.dual(
  // An explicit filter gives the data-last call the same arity as a data-first call without one.
  (args) => Predicate.isFunction(args[0]),
  <Row extends { readonly id: string }, A, E, R>(
    sql: SqlClient.SqlClient,
    workspaceId: WorkspaceId,
    table: ArchiveTable,
    columns: Statement.Fragment,
    project: (rows: ReadonlyArray<Row>) => Effect.Effect<ReadonlyArray<A>, E, R>,
    filter = sql`true`,
  ) => {
    const source = sql`from ${sql(table)} where workspace_id = ${workspaceId} and (${filter})`;
    return sql<{
      readonly id: string;
    }>`select id ${source} order by id desc limit 1`.pipe(
      Effect.map(([last]) =>
        last === undefined
          ? Stream.empty
          : Stream.paginate<string | null, ReadonlyArray<A>, E | SqlError.SqlError, R>(
              null,
              (after) => readArchivePage(sql, columns, source, project, last.id, after),
            ),
      ),
      Stream.unwrap,
    );
  },
);
