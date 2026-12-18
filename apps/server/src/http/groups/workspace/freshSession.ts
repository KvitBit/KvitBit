/**
 * Rule A6 (http-mcp-contracts 2.1): owner-only danger actions (`close`, `transferOwnership`)
 * require a fresh session using Better Auth's `session.freshAge` window (5 minutes).
 */
import { FRESH_SESSION_MAX_AGE_SECONDS, isSessionFresh } from "@kvitbit/adapters/auth";
import { CurrentPrincipal, Unauthorized } from "@kvitbit/api-contract";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AuthServer } from "../../../auth/AuthServer";

export const requireFreshSession: Effect.Effect<void, Unauthorized, CurrentPrincipal> = Effect.gen(
  function* () {
    const principal = yield* CurrentPrincipal;
    if (principal.credential._tag !== "Session") {
      return yield* Unauthorized.make({ reason: "credential_not_allowed" });
    }
    const authenticatedAt = Date.parse(principal.credential.authenticatedAt);
    if (!Number.isFinite(authenticatedAt)) {
      return yield* Unauthorized.make({ reason: "reauthentication_required" });
    }
    const auth = yield* Effect.serviceOption(AuthServer);
    const freshAgeSeconds = Option.match(auth, {
      onNone: () => FRESH_SESSION_MAX_AGE_SECONDS,
      onSome: (server) => server.options.session.freshAge,
    });
    const now = yield* Clock.currentTimeMillis;
    if (!isSessionFresh({ authenticatedAtMs: authenticatedAt, nowMs: now, freshAgeSeconds })) {
      return yield* Unauthorized.make({ reason: "reauthentication_required" });
    }
  },
);
