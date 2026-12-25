import { describe, expect, test } from "bun:test";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { PGlite } from "@electric-sql/pglite";
import { layerFromPglite } from "@kvitbit/adapters/testing";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { applyDrizzleMigrations, checkPendingMigrations, runMigrations } from "../../src/migrate";

describe("migrate: Drizzle + Effect Cluster SQL migrations", () => {
  test("applies both Drizzle domain tables and Effect Cluster tables and is idempotent", async () => {
    const pglite = new PGlite();
    try {
      const sqlLayer = layerFromPglite(pglite);

      const first = await Effect.runPromise(
        Effect.gen(function* () {
          const res = yield* runMigrations();
          const sql = yield* SqlClient.SqlClient;
          const tables = yield* sql<{ readonly table_name: string }>`
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'public'
            ORDER BY table_name
          `;
          return { res, names: Arr.map(tables, (t) => t.table_name) };
        }).pipe(Effect.provide(sqlLayer)),
      );

      expect(first.res.total).toBeGreaterThan(0);
      expect(first.res.applied).toBe(first.res.total);

      // Core Drizzle tables
      expect(first.names).toContain("workspaces");
      expect(first.names).toContain("documents");
      expect(first.names).toContain("deliveries");
      expect(first.names).toContain("exports");
      expect(first.names).toContain("invitations");
      expect(first.names).toContain("request_log");
      expect(first.names).toContain("altcha_replays");
      expect(first.names).toContain("fx_fixings");

      // Effect Cluster SQL tables
      expect(first.names).toContain("cluster_messages");
      expect(first.names).toContain("cluster_replies");
      expect(first.names).toContain("cluster_runners");
      expect(first.names).toContain("cluster_locks");

      // Idempotent second run
      const second = await Effect.runPromise(runMigrations().pipe(Effect.provide(sqlLayer)));
      expect(second.applied).toBe(0);
      expect(second.total).toBe(first.res.total);

      // Pending check matches zero pending migrations once applied
      const status = await Effect.runPromise(
        checkPendingMigrations().pipe(Effect.provide(sqlLayer)),
      );
      expect(status.pending).toBe(0);
      expect(status.drizzlePendingCount).toBe(0);
      expect(status.clusterPending).toBe(false);
      expect(status.appliedDrizzleHashes.length).toBe(first.res.total);
    } finally {
      await pglite.close();
    }
  }, 30_000);

  test("applies an earlier-timestamp migration added after a newer one already ran", async () => {
    const pglite = new PGlite();
    try {
      const envLayer = Layer.mergeAll(layerFromPglite(pglite), BunFileSystem.layer, BunPath.layer);

      await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sql = yield* SqlClient.SqlClient;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-migrate-ooo-" });

          const laterDir = path.join(dir, "20261208100000_later");
          yield* fs.makeDirectory(laterDir);
          yield* fs.writeFileString(
            path.join(laterDir, "migration.sql"),
            `CREATE TABLE "later_table" ("id" integer PRIMARY KEY);\n`,
          );

          const first = yield* applyDrizzleMigrations(dir);
          expect(first).toEqual({ total: 1, applied: 1 });

          // Simulate a parallel PR whose migration timestamp predates the already-applied migration.
          const earlierDir = path.join(dir, "20261208010000_earlier");
          yield* fs.makeDirectory(earlierDir);
          yield* fs.writeFileString(
            path.join(earlierDir, "migration.sql"),
            `CREATE TABLE "earlier_table" ("id" integer PRIMARY KEY);\n`,
          );

          const second = yield* applyDrizzleMigrations(dir);
          const tables = yield* sql<{ readonly table_name: string }>`
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'public'
            ORDER BY table_name
          `;
          expect(second).toEqual({ total: 2, applied: 1 });
          expect(Arr.map(tables, (t) => t.table_name)).toEqual(["earlier_table", "later_table"]);

          const third = yield* applyDrizzleMigrations(dir);
          expect(third).toEqual({ total: 2, applied: 0 });
        }).pipe(Effect.scoped, Effect.provide(envLayer)),
      );
    } finally {
      await pglite.close();
    }
  }, 30_000);
});
