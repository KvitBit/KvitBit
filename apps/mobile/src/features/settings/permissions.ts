import type { Role, UserId } from "@kvitbit/domain/contract";
import { roleCan } from "@kvitbit/ui-port/view-models";
import * as Fn from "effect/Function";

export type InvitationRole = Exclude<Role, "owner">;

/**
 * Role permission checks for Workspace Settings (docs/design/user-flows.md §4),
 * backed by the shared Core policy table (`roleCan`).
 * A closed workspace is read-only for every role (flow 2.9).
 */
export const canEditWorkspaceSettings: {
  (closed: boolean): (role: Role) => boolean;
  (role: Role, closed: boolean): boolean;
} = Fn.dual(
  2,
  (role: Role, closed: boolean): boolean => !closed && roleCan(role, "workspace.settings"),
);

export const canManageApiKeys: {
  (closed: boolean): (role: Role) => boolean;
  (role: Role, closed: boolean): boolean;
} = Fn.dual(2, (role: Role, closed: boolean): boolean => !closed && roleCan(role, "apiKey.manage"));

export const canManageInvitations: {
  (closed: boolean): (role: Role) => boolean;
  (role: Role, closed: boolean): boolean;
} = Fn.dual(2, (role: Role, closed: boolean): boolean => !closed && roleCan(role, "member.invite"));

/** Owner can invite admin/member/accountant; admin can invite member/accountant only. */
export const invitableRolesFor = (role: Role): ReadonlyArray<InvitationRole> =>
  roleCan(role, "member.manageAdmins")
    ? ["admin", "member", "accountant"]
    : ["member", "accountant"];

/** Owner can change/remove anyone except owner; admin can change/remove members and accountants. */
export const canManageMember: {
  (targetRole: Role, closed: boolean): (actorRole: Role) => boolean;
  (actorRole: Role, targetRole: Role, closed: boolean): boolean;
} = Fn.dual(3, (actorRole: Role, targetRole: Role, closed: boolean): boolean => {
  if (closed || targetRole === "owner") return false;
  if (targetRole === "admin") return roleCan(actorRole, "member.manageAdmins");
  return roleCan(actorRole, "member.setRole");
});

/** Owner/admin can revoke any grant in the workspace; members/accountants can revoke their own. */
export const canRevokeConnectedApp: {
  (
    grantMemberId: UserId,
    currentUserId: string | null,
    closed: boolean,
  ): (actorRole: Role) => boolean;
  (actorRole: Role, grantMemberId: UserId, currentUserId: string | null, closed: boolean): boolean;
} = Fn.dual(
  4,
  (
    actorRole: Role,
    grantMemberId: UserId,
    currentUserId: string | null,
    closed: boolean,
  ): boolean => {
    if (closed) return false;
    if (roleCan(actorRole, "grant.revoke.all")) return true;
    return currentUserId !== null && grantMemberId === currentUserId;
  },
);

export const canLeaveWorkspace = (role: Role): boolean => roleCan(role, "member.leave");

export const canTransferOwnership: {
  (closed: boolean): (role: Role) => boolean;
  (role: Role, closed: boolean): boolean;
} = Fn.dual(
  2,
  (role: Role, closed: boolean): boolean => !closed && roleCan(role, "workspace.transferOwnership"),
);

export const canCloseWorkspace: {
  (closed: boolean): (role: Role) => boolean;
  (role: Role, closed: boolean): boolean;
} = Fn.dual(
  2,
  (role: Role, closed: boolean): boolean => !closed && roleCan(role, "workspace.close"),
);

/** Owner only: switching where the Workspace's contacts live (`contact.setBackend`). */
export const canSwitchContactsBackend: {
  (closed: boolean): (role: Role) => boolean;
  (role: Role, closed: boolean): boolean;
} = Fn.dual(
  2,
  (role: Role, closed: boolean): boolean => !closed && roleCan(role, "contact.setBackend"),
);
