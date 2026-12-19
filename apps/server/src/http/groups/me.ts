/**
 * `me` group handlers (http-mcp-contracts 3.5.2, rule T5): read and update account preferences
 * via `UserPreferencesRepo` with optimistic concurrency (`If-Match` -> 428 / 412, `ETag` via
 * `Revisioned`).
 */
import { type AccountPreferences, Api, CurrentPrincipal } from "@kvitbit/api-contract";
import type { Invalid } from "@kvitbit/domain/contract";
import { resolveTheme } from "@kvitbit/theme";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Layer from "effect/Layer";
import {
  type StoredUserPreferences,
  UserPreferencesRepo,
  UserPreferencesRepoSql,
} from "../../persistence/repos/userPreferences";
import { withRevision, withRevisionTag } from "../conventions";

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

const changePreferences = Effect.fnUntraced(function* (
  repo: Context.Service.Shape<typeof UserPreferencesRepo>,
  payload: PreferencesUpdate,
  expectedRevision: number,
) {
  const principal = yield* CurrentPrincipal;
  const now = yield* DateTime.nowAsDate;
  // Validate and resolve the incoming theme source before writing to Postgres.
  const incomingResolved = yield* resolveIncomingTheme(payload.theme);
  const stored = yield* repo.save({
    userId: principal.userId,
    now,
    patch: payload,
    expectedRevision,
  });
  if (incomingResolved !== undefined) {
    return { ...stored, resolvedTheme: incomingResolved };
  }
  return yield* withResolvedTheme(stored);
});

export const MeGroupLive = HttpApiBuilder.group(
  Api,
  "me",
  Effect.fnUntraced(function* (handlers) {
    const repo = yield* UserPreferencesRepo;

    return handlers
      .handle(
        "getPreferences",
        Effect.fnUntraced(function* () {
          const principal = yield* CurrentPrincipal;
          const stored = yield* repo.get(principal.userId);
          return yield* Effect.flatMap(withResolvedTheme(stored), withRevisionTag);
        }),
      )
      .handle("updatePreferences", ({ headers, payload }) =>
        withRevision(headers["if-match"], (expectedRevision) =>
          changePreferences(repo, payload, expectedRevision),
        ).pipe(
          Effect.flatMap(withRevisionTag),
          Effect.catchTag("Conflict", (e) => Effect.die(e)),
        ),
      );
  }),
).pipe(Layer.provide(UserPreferencesRepoSql));
