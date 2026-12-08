/**
 * Repository port of the Tax Profile module: one optional row per Workspace
 * (`workspace_tax_profiles`). The profile holds personal and health data; it is Workspace data
 * and part of the Workspace export.
 */
import type { Conflict, TaxProfile, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { StoreUnavailable } from "../../store/CoreStore";

export interface TaxProfileRow {
  readonly workspaceId: WorkspaceId;
  readonly profile: TaxProfile;
  /** 1 on the first save, + 1 on each later save. */
  readonly revision: number;
  readonly updatedAt: string;
}

export class TaxProfilesRepo extends Context.Service<
  TaxProfilesRepo,
  {
    /** The Workspace's profile, or null when none was saved. */
    readonly get: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<TaxProfileRow | null, StoreUnavailable>;
    /**
     * Compare-and-set save inside the caller's transaction: inserts at revision 1 when
     * `expectedRevision` is 0 and no row exists, else updates to `expectedRevision + 1`.
     * Conflict{revision_changed, currentRevision} when the stored revision (0 for none) differs.
     */
    readonly save: (
      workspaceId: WorkspaceId,
      profile: TaxProfile,
      expectedRevision: number,
      updatedAt: string,
    ) => Effect.Effect<TaxProfileRow, Conflict | StoreUnavailable>;
  }
>()("@kvitbit/core/modules/taxProfile/repo/TaxProfilesRepo") {}
