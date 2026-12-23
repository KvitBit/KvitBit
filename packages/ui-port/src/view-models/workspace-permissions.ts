import { can } from "@kvitbit/core/contract";
import { type Role, UserId, WorkspaceId, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";

export { roleCan } from "@kvitbit/core/contract";

export const canExportTaxProfile = can("taxProfile.export");
export const canManageWorkspaceSettings = can("workspace.settings");

/** Owner only: switching where the Workspace's contacts live. */
export const canSwitchContactsBackend = can("contact.setBackend");

const ZERO_USER_ID = UserId.make("01900000-0000-7000-8000-000000000000");
const ZERO_WORKSPACE_ID = WorkspaceId.make("01900000-0000-7000-8000-000000000000");

const memberCaller = (role: Role) => ({
  _tag: "Member" as const,
  userId: ZERO_USER_ID,
  workspaceId: ZERO_WORKSPACE_ID,
  role,
  scopes: "all" as const,
  locale: "en" as const,
  channel: "mobile" as const,
  client: null,
});

/** Whether a member in an open workspace can create and edit workspace records. */
export const canWriteWorkspace = (workspace: Pick<WorkspaceSummary, "role" | "closed">): boolean =>
  !workspace.closed && can(memberCaller(workspace.role), "document.draft");

/** Whether a role in an open workspace can invite members (`member.invite`). */
export const canManageInvitations: {
  (closed: boolean): (role: Role) => boolean;
  (role: Role, closed: boolean): boolean;
} = Fn.dual(
  2,
  (role: Role, closed: boolean): boolean => !closed && can(memberCaller(role), "member.invite"),
);
