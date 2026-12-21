/**
 * The pure policy (core-ports 2.3): `can`, `roleCan`, `roleScopeCeiling`, `actionScope`.
 * Exported from `@kvitbit/core/contract` so ui-port and edges share the exact table core enforces.
 */

import type {
  Action,
  Caller,
  MemberCaller,
  Role,
  Scope,
  ScopeArea,
  ScopeLevel,
} from "@kvitbit/domain/contract";
import { SCOPE_AREAS } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import { isSealedSystem } from "../internal/system";
import { type ActionRule, POLICY } from "./table";

const ALL_SCOPES: ReadonlyArray<Scope> = EffectArray.flatMap(SCOPE_AREAS, (area) => [
  `${area}:read` as const,
  `${area}:write` as const,
]);
const READ_SCOPES: ReadonlyArray<Scope> = EffectArray.map(
  SCOPE_AREAS,
  (area) => `${area}:read` as const,
);
const MEMBER_EXCLUDED_WRITES = new Set<Scope>([
  "workspace:write",
  "members:write",
  "reports:write",
]);
const MEMBER_SCOPES: ReadonlyArray<Scope> = EffectArray.filter(
  ALL_SCOPES,
  (scope) => !MEMBER_EXCLUDED_WRITES.has(scope),
);

/** The scope a token must carry for an action (rule R1). Write implies read. */
export const actionScope = (
  action: Action,
): { readonly area: ScopeArea; readonly level: ScopeLevel } => {
  const rule = POLICY[action];
  return { area: rule.area, level: rule.level };
};

/** Whether a Member's scopes cover `area` at `level` (session callers hold every scope). */
export const scopesAllow: {
  (area: ScopeArea, level: ScopeLevel): (caller: MemberCaller) => boolean;
  (caller: MemberCaller, area: ScopeArea, level: ScopeLevel): boolean;
} = Fn.dual(3, (caller: MemberCaller, area: ScopeArea, level: ScopeLevel): boolean => {
  if (caller.scopes === "all") return true;
  return EffectArray.some(
    caller.scopes,
    (scope) => scope === `${area}:write` || (level === "read" && scope === `${area}:read`),
  );
});

/** Whether a Workspace role holds `action` before token scopes narrow it. */
export const roleCan: {
  (action: Action): (role: Role) => boolean;
  (role: Role, action: Action): boolean;
} = Fn.dual(2, (role: Role, action: Action): boolean => {
  const rule: ActionRule = POLICY[action];
  return rule._tag === "Holder" ? false : rule.roles.includes(role);
});

/**
 * Maximum scopes a role may hold on a scoped credential (API key or OAuth grant, ADR-0017):
 * - `owner` / `admin`: all 20 scopes
 * - `member`: 17 scopes (all 10 reads + 7 write areas, excluding workspace/members/reports write)
 * - `accountant`: 10 read scopes
 */
export const roleScopeCeiling = (role: Role): ReadonlyArray<Scope> => {
  switch (role) {
    case "owner":
    case "admin":
      return ALL_SCOPES;
    case "member":
      return MEMBER_SCOPES;
    case "accountant":
      return READ_SCOPES;
  }
};

const canMember = (caller: MemberCaller, rule: ActionRule): boolean => {
  switch (rule._tag) {
    case "WorkspaceScoped":
      return rule.roles.includes(caller.role) && scopesAllow(caller, rule.area, rule.level);
    case "SessionOnly":
      return rule.roles.includes(caller.role) && caller.scopes === "all";
    case "Holder":
      return false;
  }
};

export const can: {
  (action: Action): (caller: Caller) => boolean;
  (caller: Caller, action: Action): boolean;
} = Fn.dual(2, (caller: Caller, action: Action): boolean => {
  const rule: ActionRule = POLICY[action];
  switch (caller._tag) {
    case "Member":
      return canMember(caller, rule);
    case "System":
      return (
        isSealedSystem(caller) &&
        rule._tag === "WorkspaceScoped" &&
        rule.systemJobs.includes(caller.job._tag)
      );
    case "Account":
    case "ShareLinkVisitor":
    case "InvitationHolder":
      return rule._tag === "Holder" && rule.holder === caller._tag;
  }
});
