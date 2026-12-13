import { type WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";

export const ownedWorkspace = (id: WorkspaceId): WorkspaceSummary => ({
  id,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "non_vat_payer",
  closed: false,
});
