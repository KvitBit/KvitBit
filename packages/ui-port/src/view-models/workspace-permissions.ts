import { can } from "@kvitbit/core/contract";

export const canManageWorkspaceSettings = can("workspace.settings");

/** Owner only: switching where the Workspace's contacts live. */
export const canSwitchContactsBackend = can("contact.setBackend");
