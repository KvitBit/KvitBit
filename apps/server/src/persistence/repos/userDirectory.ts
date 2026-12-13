/**
 * `UserDirectory` over Better Auth's `auth.user` table: Member names and emails. A deleted account
 * (tombstoned, http-mcp-contracts G10) is hidden at once, so it is left out like an unknown id.
 * `locale` is `user_preferences.locale` (Member Alert email language, ADR-0009).
 */
import { UserDirectory } from "@kvitbit/core";
import { Locale, UserId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { unavailable } from "../errors";

const isLocale = Schema.is(Locale);

export const UserDirectorySql: Layer.Layer<UserDirectory, never, SqlClient.SqlClient> =
  Layer.effect(
    UserDirectory,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return {
        lookup: Effect.fn("UserDirectory.lookup")((ids) =>
          ids.length === 0
            ? Effect.succeed([])
            : sql<{
                id: string;
                name: string;
                email: string;
                locale: string | null;
              }>`
                    select u.id, u.name, u.email, p.locale from auth."user" u
                    left join user_preferences p on p.user_id = u.id
                    where u.id in ${sql.in([...new Set(ids)])} and u.deleted_at is null`.pipe(
                unavailable,
                Effect.map((rows) =>
                  Arr.map(rows, (row) => ({
                    userId: UserId.make(row.id),
                    name: row.name,
                    email: row.email,
                    locale: isLocale(row.locale) ? row.locale : null,
                  })),
                ),
              ),
        ),
      };
    }),
  );
