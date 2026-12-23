/**
 * Internal enforcement of the policy table. Every module method starts with one of these, before
 * anything else, including the request-log replay of rule C3 (rule R1a).
 */
import type {
  Action,
  Caller,
  MemberCaller,
  Role,
  SystemCaller,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { Forbidden } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { can } from "./can";

/** A caller that acts inside one Workspace. */
export type WorkspaceCaller = MemberCaller | SystemCaller;

/** Transactional membership lookup consumed by `authorizeWorkspaceWrite`. */
export interface WorkspaceMembershipLookup<E = never> {
  readonly findMembership: (
    workspaceId: WorkspaceId,
    userId: UserId,
  ) => Effect.Effect<Option.Option<{ readonly role: Role }>, E>;
}

/** Fails with `Forbidden{action}` unless `caller` may perform `action`. */
export const authorize = Effect.fnUntraced(function* (caller: Caller, action: Action) {
  if (!can(caller, action)) return yield* Forbidden.make({ action });
  return caller;
});

/**
 * `authorize` for Workspace-scoped methods: returns the Member or System caller and the
 * Workspace every read and write must be scoped to (rules R2, S7).
 */
export const authorizeInWorkspace = Effect.fnUntraced(function* (caller: Caller, action: Action) {
  const allowed = yield* authorize(caller, action);
  if (allowed._tag !== "Member" && allowed._tag !== "System") {
    return yield* Forbidden.make({ action });
  }
  return {
    caller: allowed,
    workspaceId: allowed.workspaceId,
  };
});

/**
 * Transactional workspace write gate (ADR-0017 / rule R1): checks the caller's authentication
 * context, then re-reads active membership and role inside the current transaction so a
 * revoked or downgraded Member cannot commit a stale write.
 */
export const authorizeWorkspaceWrite = Effect.fnUntraced(function* <E>(
  lookup: WorkspaceMembershipLookup<E>,
  caller: Caller,
  action: Action,
) {
  const { caller: allowed, workspaceId } = yield* authorizeInWorkspace(caller, action);
  if (allowed._tag !== "Member") {
    return { caller: allowed, workspaceId };
  }
  const stored = yield* lookup.findMembership(workspaceId, allowed.userId);
  if (Option.isNone(stored)) return yield* Forbidden.make({ action });
  const fresh: MemberCaller = { ...allowed, role: stored.value.role };
  if (!can(fresh, action)) return yield* Forbidden.make({ action });
  return { caller: fresh, workspaceId };
});
