/**
 * Postgres persistence repository for `user_preferences` (account-level locale & theme settings
 * with optimistic concurrency revisions). Keeps SQL out of the HTTP `me` group.
 */

import {
  type AccountPreferences,
  DEFAULT_THEME_STYLE,
  type ThemeContrast,
  type ThemeMode,
  type ThemePreference,
  ThemeSource,
  type ThemeStyle,
} from "@kvitbit/api-contract";
import { Conflict, type Locale } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export type StoredUserPreferences = Omit<AccountPreferences, "resolvedTheme">;

export interface UserPreferencesPatch {
  readonly locale?: Locale | null | undefined;
  readonly theme?: ThemePreference | undefined;
}

interface UserPreferencesRow {
  readonly locale: Locale | null;
  readonly theme_mode: ThemeMode;
  readonly theme_style: ThemeStyle;
  readonly theme_contrast: ThemeContrast;
  readonly dynamic_color: boolean;
  readonly theme_source: unknown;
  readonly revision: number;
}

const DEFAULT_THEME_PREFERENCE: ThemePreference = {
  mode: "system",
  style: DEFAULT_THEME_STYLE,
  contrast: "standard",
  dynamicColor: true,
  source: null,
};

const DEFAULT_PREFERENCES: StoredUserPreferences = {
  locale: null,
  theme: DEFAULT_THEME_PREFERENCE,
  revision: 1,
};

const encodeStoredSource = Schema.encodeEffect(Schema.fromJsonString(ThemeSource));
const decodeStoredSource = Schema.decodeUnknownOption(Schema.NullOr(ThemeSource));
const isConflict = Schema.is(Conflict);

const rowToStoredPreferences = (row: UserPreferencesRow | undefined): StoredUserPreferences => {
  if (row === undefined) return DEFAULT_PREFERENCES;
  const decodedSource = decodeStoredSource(row.theme_source);
  return {
    locale: row.locale,
    theme: {
      mode: row.theme_mode,
      style: row.theme_style,
      contrast: row.theme_contrast,
      dynamicColor: row.dynamic_color,
      source: Option.getOrElse(decodedSource, () => null),
    },
    revision: row.revision,
  };
};

const storedThemeSource = (source: ThemePreference["source"]) =>
  source === null ? Effect.succeed(null) : encodeStoredSource(source).pipe(Effect.orDie);

const readRow = (sql: SqlClient.SqlClient, userId: string) =>
  sql<UserPreferencesRow>`
    select
      locale,
      theme_mode,
      theme_style,
      theme_contrast,
      dynamic_color,
      theme_source,
      revision
    from user_preferences
    where user_id = ${userId}
  `.pipe(Effect.map((rows) => rows[0]));

const insertPreferences = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  userId: string,
  now: Date,
  patch: UserPreferencesPatch,
  expectedRevision: number,
) {
  if (expectedRevision !== 1) {
    return yield* Conflict.make({
      reason: "revision_changed",
      currentRevision: 1,
    });
  }
  const nextLocale = patch.locale ?? null;
  const nextTheme = patch.theme ?? DEFAULT_THEME_PREFERENCE;
  const themeSourceJson = yield* storedThemeSource(nextTheme.source);
  const inserted = yield* sql<UserPreferencesRow>`
    insert into user_preferences (
      user_id,
      locale,
      theme_mode,
      theme_style,
      theme_contrast,
      dynamic_color,
      theme_source,
      revision,
      updated_at
    ) values (
      ${userId},
      ${nextLocale},
      ${nextTheme.mode},
      ${nextTheme.style},
      ${nextTheme.contrast},
      ${nextTheme.dynamicColor},
      ${themeSourceJson}::jsonb,
      2,
      ${now}
    )
    on conflict (user_id) do nothing
    returning
      locale,
      theme_mode,
      theme_style,
      theme_contrast,
      dynamic_color,
      theme_source,
      revision
  `;
  const row = inserted[0];
  if (row === undefined) {
    const current = yield* readRow(sql, userId);
    return yield* Conflict.make({
      reason: "revision_changed",
      currentRevision: current?.revision ?? 1,
    });
  }
  return row;
});

const updatePreferences = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  userId: string,
  now: Date,
  patch: UserPreferencesPatch,
  expectedRevision: number,
  existing: UserPreferencesRow,
) {
  if (existing.revision !== expectedRevision) {
    return yield* Conflict.make({
      reason: "revision_changed",
      currentRevision: existing.revision,
    });
  }

  const current = rowToStoredPreferences(existing);
  const nextLocale = patch.locale === undefined ? current.locale : patch.locale;
  const nextTheme = patch.theme ?? current.theme;
  const themeSourceJson = yield* storedThemeSource(nextTheme.source);

  const updated = yield* sql<UserPreferencesRow>`
    update user_preferences
    set
      locale = ${nextLocale},
      theme_mode = ${nextTheme.mode},
      theme_style = ${nextTheme.style},
      theme_contrast = ${nextTheme.contrast},
      dynamic_color = ${nextTheme.dynamicColor},
      theme_source = ${themeSourceJson}::jsonb,
      revision = revision + 1,
      updated_at = ${now}
    where user_id = ${userId}
      and revision = ${expectedRevision}
    returning
      locale,
      theme_mode,
      theme_style,
      theme_contrast,
      dynamic_color,
      theme_source,
      revision
  `;
  const row = updated[0];
  if (row === undefined) {
    const latest = yield* readRow(sql, userId);
    return yield* Conflict.make({
      reason: "revision_changed",
      currentRevision: latest?.revision ?? existing.revision,
    });
  }
  return row;
});

const savePreferences = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  userId: string,
  now: Date,
  patch: UserPreferencesPatch,
  expectedRevision: number,
) {
  const locked = yield* sql<UserPreferencesRow>`
    select
      locale,
      theme_mode,
      theme_style,
      theme_contrast,
      dynamic_color,
      theme_source,
      revision
    from user_preferences
    where user_id = ${userId}
    for update
  `;
  const existing = locked[0];
  return yield* existing === undefined
    ? insertPreferences(sql, userId, now, patch, expectedRevision)
    : updatePreferences(sql, userId, now, patch, expectedRevision, existing);
});

export class UserPreferencesRepo extends Context.Service<
  UserPreferencesRepo,
  {
    readonly get: (userId: string) => Effect.Effect<StoredUserPreferences>;
    readonly save: (input: {
      readonly userId: string;
      readonly now: Date;
      readonly patch: UserPreferencesPatch;
      readonly expectedRevision: number;
    }) => Effect.Effect<StoredUserPreferences, Conflict>;
  }
>()("@kvitbit/server/persistence/repos/userPreferences/UserPreferencesRepo") {}

export const UserPreferencesRepoSql = Layer.effect(
  UserPreferencesRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return UserPreferencesRepo.of({
      get: Effect.fn("UserPreferencesRepo.get")((userId) =>
        readRow(sql, userId).pipe(Effect.map(rowToStoredPreferences), Effect.orDie),
      ),
      save: Effect.fn("UserPreferencesRepo.save")(({ userId, now, patch, expectedRevision }) =>
        sql.withTransaction(savePreferences(sql, userId, now, patch, expectedRevision)).pipe(
          Effect.map(rowToStoredPreferences),
          Effect.catchIf(
            (error) => !isConflict(error),
            (error) => Effect.die(error),
          ),
        ),
      ),
    });
  }),
);
