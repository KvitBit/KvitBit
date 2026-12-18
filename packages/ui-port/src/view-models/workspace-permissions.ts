import { can } from "@kvitbit/core/contract";

export { roleCan } from "@kvitbit/core/contract";

export const canExportTaxProfile = can("taxProfile.export");
export const canManageWorkspaceSettings = can("workspace.settings");

/** Owner only: switching where the Workspace's contacts live. */
export const canSwitchContactsBackend = can("contact.setBackend");
