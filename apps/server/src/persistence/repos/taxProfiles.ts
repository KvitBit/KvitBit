/** `TaxProfilesRepo` over `workspace_tax_profiles`: one optional row per Workspace, saved by revision CAS. */
import { TaxProfilesRepo } from "@kvitbit/core";
import { Conflict, TaxProfile, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeWorkspaceId, encodeJson, parseJson } from "../codec";
import { unavailable } from "../errors";
import { col, type DbValue } from "../table";

interface StoredRow {
  readonly workspaceId: string;
  readonly profile: DbValue;
  readonly revision: number;
  readonly updatedAt: string;
}

const COLUMNS = Arr.join(
  [
    `workspace_id::text as "workspaceId"`,
    "profile",
    "revision",
    col.instant("updated_at", "updatedAt"),
  ],
  ", ",
);

const readProfile = parseJson(TaxProfile);

const toRow = (row: StoredRow) => ({
  workspaceId: decodeWorkspaceId(row.workspaceId),
  profile: readProfile(row.profile),
  revision: row.revision,
  updatedAt: row.updatedAt,
});

export const TaxProfilesRepoSql: Layer.Layer<TaxProfilesRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    TaxProfilesRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const select = (workspaceId: WorkspaceId) =>
        unavailable(
          sql<StoredRow>`select ${sql.unsafe(COLUMNS)} from workspace_tax_profiles
            where workspace_id = ${workspaceId}`,
        );
      // The CAS matched no row: report the stored revision, 0 when there is no profile.
      const missedCas = (workspaceId: WorkspaceId) =>
        Effect.flatMap(select(workspaceId), ([row]) =>
          Effect.fail(
            Conflict.make({ reason: "revision_changed", currentRevision: row?.revision ?? 0 }),
          ),
        );
      // `on conflict do nothing` turns a concurrent first save into a Conflict, not an error.
      const insert = (workspaceId: WorkspaceId, profile: string, updatedAt: string) =>
        sql<StoredRow>`insert into workspace_tax_profiles (workspace_id, profile, revision, updated_at)
          values (${workspaceId}, ${profile}::jsonb, 1, ${updatedAt})
          on conflict (workspace_id) do nothing
          returning ${sql.unsafe(COLUMNS)}`;
      const update = (
        workspaceId: WorkspaceId,
        profile: string,
        expectedRevision: number,
        updatedAt: string,
      ) =>
        sql<StoredRow>`update workspace_tax_profiles
          set profile = ${profile}::jsonb, revision = revision + 1, updated_at = ${updatedAt}
          where workspace_id = ${workspaceId} and revision = ${expectedRevision}
          returning ${sql.unsafe(COLUMNS)}`;
      return TaxProfilesRepo.of({
        get: Effect.fn("TaxProfilesRepo.get")((workspaceId) =>
          Effect.map(select(workspaceId), ([row]) => (row === undefined ? null : toRow(row))),
        ),
        save: Effect.fn("TaxProfilesRepo.save")(
          function* (workspaceId, profile, expectedRevision, updatedAt) {
            const json = encodeJson(profile);
            const [row] = yield* unavailable(
              expectedRevision === 0
                ? insert(workspaceId, json, updatedAt)
                : update(workspaceId, json, expectedRevision, updatedAt),
            );
            return row === undefined ? yield* missedCas(workspaceId) : toRow(row);
          },
        ),
      });
    }),
  );
