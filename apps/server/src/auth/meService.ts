/**
 * Account preferences service backed by `UserPreferencesRepo` with optimistic revision concurrency
 * and Material 3 theme resolution via `@kvitbit/theme`.
 */

import type { AccountPreferences, Api } from "@kvitbit/api-contract";
import type { Invalid } from "@kvitbit/domain/contract";
import { resolveTheme } from "@kvitbit/theme";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  type StoredUserPreferences,
  UserPreferencesRepo,
  UserPreferencesRepoSql,
} from "../persistence/repos/userPreferences";

type PreferencesUpdate = HttpApiEndpoint.Request<
  typeof Api.groups.me.endpoints.updatePreferences
>["payload"];

const withResolvedTheme = (
  prefs: StoredUserPreferences,
): Effect.Effect<AccountPreferences, Invalid, Effect.Services<ReturnType<typeof resolveTheme>>> =>
  prefs.theme.source === null
    ? Effect.succeed({ ...prefs, resolvedTheme: null })
    : Effect.map(resolveTheme(prefs.theme.source), (resolvedTheme) => ({
        ...prefs,
        resolvedTheme,
      }));

const resolveIncomingTheme = (theme: PreferencesUpdate["theme"]) => {
  if (theme === undefined) return Effect.undefined;
  return theme.source === null ? Effect.succeed(null) : resolveTheme(theme.source);
};

const makeGetPreferences = (
  repo: UserPreferencesRepo["Service"],
  digest: Digest.Digest["Service"],
) =>
  Effect.fn("MeService.getPreferences")(function* (userId: string) {
    const stored = yield* repo.get(userId);
    return yield* withResolvedTheme(stored).pipe(Effect.provideService(Digest.Digest, digest));
  });

const makeUpdatePreferences = (
  repo: UserPreferencesRepo["Service"],
  digest: Digest.Digest["Service"],
) =>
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
    const stored = yield* repo.save({
      userId,
      now,
      patch: payload,
      expectedRevision,
    });
    if (incomingResolved !== undefined) {
      return { ...stored, resolvedTheme: incomingResolved };
    }
    return yield* withResolvedTheme(stored).pipe(Effect.provideService(Digest.Digest, digest));
  });

export interface MeServiceApi {
  readonly getPreferences: ReturnType<typeof makeGetPreferences>;
  readonly updatePreferences: ReturnType<typeof makeUpdatePreferences>;
}

export class MeService extends Context.Service<MeService, MeServiceApi>()(
  "@kvitbit/server/auth/meService",
) {}

export const MeServiceLive: Layer.Layer<MeService, never, SqlClient.SqlClient> = Layer.effect(
  MeService,
  Effect.gen(function* () {
    const repo = yield* UserPreferencesRepo;
    const digest = yield* Digest.Digest;
    return MeService.of({
      getPreferences: makeGetPreferences(repo, digest),
      updatePreferences: makeUpdatePreferences(repo, digest),
    });
  }),
).pipe(Layer.provide(Layer.merge(UserPreferencesRepoSql, Digest.layerWebCrypto)));
