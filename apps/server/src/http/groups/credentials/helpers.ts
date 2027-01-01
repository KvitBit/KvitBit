/**
 * Shared helpers for the credential HttpApi groups (`apiKeys`, `connectedApps`, `cliAuth`).
 */
import {
  type AccessMode,
  ALL_SCOPES,
  type GrantedAccess,
  normalizeScopes,
  READ_SCOPES,
  RequestCaller,
} from "@kvitbit/api-contract";
import { roleScopeCeiling } from "@kvitbit/core";
import {
  type Action,
  Forbidden,
  type MemberCaller,
  type Role,
  Scope,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";

/** Extracts the `MemberCaller` provided by `WorkspaceMember` middleware. */
export const requireMemberCaller: Effect.Effect<MemberCaller, never, RequestCaller> =
  Effect.filterOrElse(
    RequestCaller,
    (caller): caller is MemberCaller => caller._tag === "Member",
    (caller) => Effect.die(new Error(`Expected MemberCaller, got ${caller._tag}`)),
  );

/** Rejects any requested scope outside Core's `roleScopeCeiling(role)`. */
export const enforceRoleScopeCap = Effect.fnUntraced(function* (
  role: Role,
  scopes: ReadonlyArray<Scope>,
  action: Action,
) {
  const grantable = new Set(roleScopeCeiling(role));
  for (const scope of scopes) {
    if (!grantable.has(scope)) {
      return yield* Forbidden.make({ action });
    }
  }
});

/** Fails with `Unavailable{dependency: "database"}` after logging the error it replaces. */
export const failDatabaseUnavailable =
  (message: string) =>
  <E>(error: E) =>
    Effect.logError(message, error).pipe(
      Effect.andThen(Effect.fail(Unavailable.make({ dependency: "database" }))),
    );

/** Maps `SqlError` to `Unavailable{dependency: "database"}` while preserving domain errors. */
export const dbUnavailable = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error): error is Extract<E, SqlError.SqlError> => SqlError.isSqlError(error),
    failDatabaseUnavailable("Database query failed"),
  );

const isScope = Schema.is(Scope);

const sameScopeSet = (actual: ReadonlyArray<Scope>, expected: ReadonlyArray<Scope>): boolean =>
  actual.length === expected.length && Arr.every(expected, (scope, i) => actual[i] === scope);

/** Normalizes stored `(access, scopes)` columns into a schema-consistent `GrantedAccess`. */
export const normalizeStoredAccess = (stored: {
  readonly access: AccessMode;
  readonly scopes: ReadonlyArray<string>;
}): GrantedAccess => {
  const { access, scopes } = stored;
  const normalized = normalizeScopes(Arr.filter(scopes, isScope));
  // Pre-existing presets stored fewer scopes before new ScopeAreas were added; PrincipalResolver
  // enforces stored scopes verbatim, so downgrade stale presets to "custom" instead of widening display.
  switch (access) {
    case "read":
      return sameScopeSet(normalized, READ_SCOPES)
        ? { access: "read", scopes: READ_SCOPES }
        : { access: "custom", scopes: normalized };
    case "read_write":
      return sameScopeSet(normalized, ALL_SCOPES)
        ? { access: "read_write", scopes: ALL_SCOPES }
        : { access: "custom", scopes: normalized };
    case "custom":
      return { access: "custom", scopes: normalized };
  }
};

const readHost = Option.liftThrowable((uri: string) => new URL(uri).host);

/** Extracts the display host from an OAuth client's registered `redirect_uris`. */
export const redirectHostOf = (redirectUris: ReadonlyArray<string> | null | undefined): string => {
  const first = redirectUris?.[0];
  if (first === undefined) return "";
  return Option.getOrElse(readHost(first), () => "");
};
