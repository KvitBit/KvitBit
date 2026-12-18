/**
 * Repository port of the Tax Profile module: one optional row per Workspace
 * (`workspace_tax_profiles`). The profile holds personal and health data; it is Workspace data
 * and part of the Workspace export.
 */
import type { Conflict } from "@kvitbit/domain/contract";
import { TaxProfile, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { checkRevision } from "../../shared/revision";
import type { StoreUnavailable } from "../../store/CoreStore";
import { defineCollection, MemoryTables } from "../../store/tables";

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

const MemoryRowSchema = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  profile: TaxProfile,
  updatedAt: Schema.String,
});

// In memory the singleton is a side table keyed by the Workspace id.
const MemoryTable = defineCollection({
  name: "workspace_tax_profiles",
  entity: "TaxProfile",
  schema: MemoryRowSchema,
});

const toRow = ({ id: _, ...row }: typeof MemoryRowSchema.Type): TaxProfileRow => row;

export const TaxProfilesRepoMemory: Layer.Layer<TaxProfilesRepo, never, MemoryTables> =
  Layer.effect(
    TaxProfilesRepo,
    Effect.gen(function* () {
      const table = (yield* MemoryTables).collection(MemoryTable);
      const insertFirst = (workspaceId: WorkspaceId, profile: TaxProfile, updatedAt: string) =>
        table
          .insert({ id: workspaceId, workspaceId, revision: 1, profile, updatedAt })
          .pipe(Effect.catchTag("UniqueViolation", (e) => Effect.die(e)));
      return {
        get: Effect.fn("TaxProfilesRepo.get")((workspaceId) =>
          Effect.map(
            table.find(workspaceId, workspaceId),
            Option.match({
              onNone: () => null,
              onSome: toRow,
            }),
          ),
        ),
        save: Effect.fn("TaxProfilesRepo.save")(
          function* (workspaceId, profile, expectedRevision, updatedAt) {
            const current = yield* table.find(workspaceId, workspaceId);
            if (Option.isNone(current)) {
              yield* checkRevision({ revision: 0 }, expectedRevision);
              const inserted = yield* insertFirst(workspaceId, profile, updatedAt);
              return toRow(inserted);
            }
            const locked = yield* table
              .getForUpdate(workspaceId, workspaceId, expectedRevision)
              .pipe(Effect.catchTag("NotFound", (e) => Effect.die(e)));
            const next = yield* table
              .update({ ...locked, profile, updatedAt }, expectedRevision)
              .pipe(
                Effect.catchTags({
                  NotFound: (e) => Effect.die(e),
                  UniqueViolation: (e) => Effect.die(e),
                }),
              );
            return toRow(next);
          },
        ),
      };
    }),
  );
