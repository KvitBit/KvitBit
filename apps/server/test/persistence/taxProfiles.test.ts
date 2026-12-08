import { describe, expect, test } from "bun:test";
import { TaxProfilesRepo } from "@kvitbit/core";
import { IsoDate, type TaxProfile, WorkspaceId } from "@kvitbit/domain/contract";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { TaxProfilesRepoSql } from "../../src/persistence/repos/taxProfiles";
import { runStore, seedWorkspace } from "./support";

const first = "2026-12-01T10:00:00.000Z";
const second = "2026-12-02T11:30:00.250Z";

const profile: TaxProfile = {
  firstName: "Jana",
  lastName: "Nováková",
  children: [
    {
      id: "c1",
      firstName: "Petr",
      lastName: "Novák",
      birthDate: IsoDate.make("2019-04-01"),
    },
  ],
  years: {
    "2025": {
      disability: "degree_3",
      children: { c1: { order: 1, months: 12 } },
      deductions: { pensionCzk: 24_000 },
    },
  },
};

const repoFor = <A, E>(
  body: (
    repo: TaxProfilesRepo["Service"],
    workspaceId: WorkspaceId,
  ) => Effect.Effect<A, E, SqlClient.SqlClient>,
) =>
  runStore(
    Effect.gen(function* () {
      const { workspaceId } = yield* seedWorkspace;
      const repo = yield* TaxProfilesRepo;
      return yield* body(repo, workspaceId);
    }).pipe(Effect.provide(TaxProfilesRepoSql)),
  );

// Each `Effect.all` runs its fields in order, so a field sees the writes before it.
const inOrder = { concurrency: 1 } as const;
const conflictWith = (currentRevision: number) => ({
  _tag: "Conflict",
  reason: "revision_changed",
  currentRevision,
});

describe("TaxProfilesRepoSql", () => {
  test("reads null before the first save, then the saved row with revision 1", async () => {
    const { before, saved, after } = await repoFor((repo, workspaceId) =>
      Effect.all(
        {
          before: repo.get(workspaceId),
          saved: repo.save(workspaceId, profile, 0, first),
          after: repo.get(workspaceId),
        },
        inOrder,
      ),
    );
    expect(before).toBeNull();
    expect(saved).toMatchObject({ profile, revision: 1, updatedAt: first });
    expect(after).toEqual(saved);
  });

  test("a later save bumps the revision and replaces the profile", async () => {
    const { next, reread } = await repoFor((repo, workspaceId) =>
      Effect.all(
        {
          created: repo.save(workspaceId, profile, 0, first),
          next: repo.save(workspaceId, { firstName: "Eva" }, 1, second),
          reread: repo.get(workspaceId),
        },
        inOrder,
      ),
    );
    expect(next).toMatchObject({ profile: { firstName: "Eva" }, revision: 2, updatedAt: second });
    expect(reread).toEqual(next);
  });

  test("a second first save is a revision Conflict, never an error", async () => {
    const { conflict, kept } = await repoFor((repo, workspaceId) =>
      Effect.all(
        {
          created: repo.save(workspaceId, profile, 0, first),
          conflict: Effect.flip(repo.save(workspaceId, { firstName: "Eva" }, 0, second)),
          kept: repo.get(workspaceId),
        },
        inOrder,
      ),
    );
    expect(conflict).toMatchObject(conflictWith(1));
    expect(kept).toMatchObject({ profile, revision: 1 });
  });

  test("a stale revision is a Conflict with the stored revision, 0 when there is no row", async () => {
    const { missing, stale } = await repoFor((repo, workspaceId) =>
      Effect.all(
        {
          missing: Effect.flip(repo.save(workspaceId, profile, 3, first)),
          created: repo.save(workspaceId, profile, 0, first),
          updated: repo.save(workspaceId, profile, 1, second),
          stale: Effect.flip(repo.save(workspaceId, profile, 1, second)),
        },
        inOrder,
      ),
    );
    expect(missing).toMatchObject(conflictWith(0));
    expect(stale).toMatchObject(conflictWith(2));
  });

  test("profiles are per Workspace and go with a deleted Workspace", async () => {
    const { other, afterDelete } = await repoFor((repo, workspaceId) =>
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.all(
          {
            created: repo.save(workspaceId, profile, 0, first),
            other: repo.get(WorkspaceId.make(SecureRandom.uuidV7Unsafe())),
            deleted: sql`delete from workspaces where id = ${workspaceId}`,
            afterDelete: repo.get(workspaceId),
          },
          inOrder,
        ),
      ),
    );
    expect(other).toBeNull();
    expect(afterDelete).toBeNull();
  });
});
