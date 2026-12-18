/**
 * Account preferences persistence (`user_preferences`) with optimistic revision concurrency
 * and Material 3 theme resolution.
 */

import {
  type AccountPreferences,
  type Api,
  DEFAULT_THEME_STYLE,
  type ThemeContrast,
  type ThemeMode,
  type ThemePreference,
  ThemeSource,
  type ThemeStyle,
} from "@kvitbit/api-contract";
import { Conflict, type Invalid, type Locale } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { resolveTheme } from "../http/groups/workspace/themeResolver";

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

const DEFAULT_PREFERENCES: Omit<AccountPreferences, "resolvedTheme"> = {
  locale: null,
  theme: DEFAULT_THEME_PREFERENCE,
  revision: 1,
};

const encodeStoredSource = Schema.encodeEffect(Schema.fromJsonString(ThemeSource));
const isConflict = Schema.is(Conflict);
const decodeStoredSource = Schema.decodeUnknownOption(Schema.NullOr(ThemeSource));

const rowToStoredPreferences = (
  row: UserPreferencesRow | undefined,
): Omit<AccountPreferences, "resolvedTheme"> => {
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

const withResolvedTheme = (
  prefs: Omit<AccountPreferences, "resolvedTheme">,
): Effect.Effect<AccountPreferences, Invalid, Effect.Services<ReturnType<typeof resolveTheme>>> =>
  prefs.theme.source === null
    ? Effect.succeed({ ...prefs, resolvedTheme: null })
    : Effect.map(resolveTheme(prefs.theme.source), (resolvedTheme) => ({
        ...prefs,
        resolvedTheme,
      }));

export type PreferencesUpdate = HttpApiEndpoint.Request<
  typeof Api.groups.me.endpoints.updatePreferences
>["payload"];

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

const storedThemeSource = (source: ThemePreference["source"]) =>
  source === null ? Effect.succeed(null) : encodeStoredSource(source).pipe(Effect.orDie);

const resolveIncomingTheme = (theme: PreferencesUpdate["theme"]) => {
  if (theme === undefined) return Effect.undefined;
  return theme.source === null ? Effect.succeed(null) : resolveTheme(theme.source);
};

const insertPreferences = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  userId: string,
  now: Date,
  payload: PreferencesUpdate,
  expectedRevision: number,
) {
  if (expectedRevision !== 1) {
    return yield* Conflict.make({
      reason: "revision_changed",
      currentRevision: 1,
    });
  }
  const nextLocale = payload.locale ?? null;
  const nextTheme = payload.theme ?? DEFAULT_THEME_PREFERENCE;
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
  payload: PreferencesUpdate,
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
  const nextLocale = payload.locale === undefined ? current.locale : payload.locale;
  const nextTheme = payload.theme ?? current.theme;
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
  payload: PreferencesUpdate,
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
    ? insertPreferences(sql, userId, now, payload, expectedRevision)
    : updatePreferences(sql, userId, now, payload, expectedRevision, existing);
});

const makeGetPreferences = (sql: SqlClient.SqlClient, digest: Digest.Digest["Service"]) =>
  Effect.fn("MeService.getPreferences")(function* (userId: string) {
    const row = yield* readRow(sql, userId).pipe(Effect.orDie);
    return yield* withResolvedTheme(rowToStoredPreferences(row)).pipe(
      Effect.provideService(Digest.Digest, digest),
    );
  });

const makeUpdatePreferences = (sql: SqlClient.SqlClient, digest: Digest.Digest["Service"]) =>
  Effect.fn("MeService.updatePreferences")(function* (
    userId: string,
    payload: PreferencesUpdate,
    expectedRevision: number,
  ) {
    const now = yield* DateTime.nowAsDate;
    // Validate and resolve the incoming theme source before writing to Postgres.
    const incomingResolved = yield* resolveIncomingTheme(payload.theme).pipe(
      Effect.provideService(Digest.Digest, digest),
    );
    const saved = yield* sql
      .withTransaction(savePreferences(sql, userId, now, payload, expectedRevision))
      .pipe(
        Effect.catchIf(
          (error) => !isConflict(error),
          (error) => Effect.die(error),
        ),
      );

    const stored = rowToStoredPreferences(saved);
    if (incomingResolved !== undefined) {
      return { ...stored, resolvedTheme: incomingResolved };
    }
    return yield* withResolvedTheme(stored).pipe(Effect.provideService(Digest.Digest, digest));
  });

export interface MeServiceShape {
  readonly getPreferences: ReturnType<typeof makeGetPreferences>;
  readonly updatePreferences: ReturnType<typeof makeUpdatePreferences>;
}

export class MeService extends Context.Service<MeService, MeServiceShape>()(
  "@kvitbit/server/auth/meService",
) {}

export const MeServiceLive: Layer.Layer<MeService, never, SqlClient.SqlClient> = Layer.effect(
  MeService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const digest = yield* Digest.Digest;
    return MeService.of({
      getPreferences: makeGetPreferences(sql, digest),
      updatePreferences: makeUpdatePreferences(sql, digest),
    });
  }),
).pipe(Layer.provide(Digest.layerWebCrypto));
