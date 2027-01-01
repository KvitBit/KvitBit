/** Daily upkeep of import sessions: expiry, the purge, and workers whose start or retry was lost. */
import type { ImportSessionWake } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { DbRow } from "../../persistence/table";
import { toSession } from "./model";
import { makeSessionStore, orUnavailable, SESSION_COLUMNS, type SessionStore } from "./store";

/** Longer than any wait between two steps of a live worker. */
const STALLED_HOURS = 1;

/** Keys a new worker, unless the session moved on since it was listed. */
const rewake = Effect.fn("ImportSessions.rewake")(function* (store: SessionStore, id: string) {
  return yield* store.sql
    .withTransaction(
      Effect.gen(function* () {
        const [row] =
          yield* store.sql<DbRow>`select ${store.sql.unsafe(SESSION_COLUMNS)} from import_sessions
 where id=${id} and state in ('running','checking','abandoning')
 and active_at<now()-${`${STALLED_HOURS} hours`}::interval for update`;
        if (row === undefined) return null;
        const { state } = toSession(row);
        return yield* store.advance(id, { state, wake: true, revise: false });
      }),
    )
    .pipe(orUnavailable);
});

/**
 * Expires sessions nobody returned to and purges those closed 30 days ago (rule I7). Answers the
 * wakes of working sessions that went silent, which the caller starts.
 */
export const maintainImportSessions = Effect.fn("ImportSessions.maintain")(function* (
  sql: SqlClient.SqlClient,
) {
  const store = makeSessionStore(sql);
  yield* store.expire();
  yield* sql`delete from import_sessions where closed_at<now()-interval '30 days'`.pipe(
    orUnavailable,
  );
  const stalled = yield* sql<{ readonly id: string }>`select id from import_sessions
 where state in ('running','checking','abandoning')
 and active_at<now()-${`${STALLED_HOURS} hours`}::interval order by active_at,id`.pipe(
    orUnavailable,
  );
  const woken = yield* Effect.forEach(stalled, ({ id }) => rewake(store, id), { concurrency: 1 });
  return Arr.flatMap(
    woken,
    (session): ReadonlyArray<ImportSessionWake> =>
      session === null
        ? []
        : [{ workspaceId: session.workspaceId, sessionId: session.id, wake: session.wake }],
  );
});
