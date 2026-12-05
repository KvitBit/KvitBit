import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { makeNeonSnapshots } from "../src/release/neon-snapshot";
import { gateAdoptionPlan, gateDeploymentPlan } from "../src/release/plan-gate";

test("the adoption gate accepts a safe Alchemy plan and rejects destructive or missing plans", async () => {
  await gateAdoptionPlan("[12:03:04] INFO: \x1b[1mPlan:\x1b[0m 1 to create, 2 to update").pipe(
    Effect.runPromise,
  );
  for (const output of [
    "Plan: 1 to replace",
    "Plan: 1 to delete",
    "Plan: 1 to orphaned",
    "planning...",
  ]) {
    await expect(gateAdoptionPlan(output).pipe(Effect.runPromise)).rejects.toThrow();
  }
});

test("the deployment gate allows only identified runner or mail replacement rows", async () => {
  const plan = "[12:03:04.001] INFO: Plan: 1 to replace";
  await gateDeploymentPlan(`${plan}\n[12:03:04.002] INFO: [KvitbitRunner1] replace`).pipe(
    Effect.runPromise,
  );
  for (const output of [plan, `${plan}\n[12:03:04.002] INFO: [KvitbitBlobs] replace`]) {
    await expect(gateDeploymentPlan(output).pipe(Effect.runPromise)).rejects.toThrow();
  }
});

const snapshotName = /"name":"([^"]+)"/;

test("snapshot retention waits for creation and only prunes release snapshots on the selected branch", async () => {
  const calls: string[] = [];
  const snapshot = (id: string, name: string, branch: string, day: string) => ({
    id,
    name,
    source_branch_id: branch,
    created_at: `2026-12-${day}T00:00:00Z`,
  });
  const snapshots = makeNeonSnapshots({
    project: "project",
    branch: "main",
    apiKey: "test",
    retention: 2,
    fetch: (url, init) => {
      const path = Str.replace(new URL(url).pathname, "/api/v2/projects/project", "");
      calls.push(`${init.method} ${path}`);
      switch (path) {
        case "/branches/main/snapshot": {
          const name = snapshotName.exec(String(init.body))?.[1] ?? "";
          return Promise.resolve(
            Response.json({
              snapshot: snapshot("new", name, "main", "05"),
              operations: [{ id: "create" }],
            }),
          );
        }
        case "/operations/create":
          return Promise.resolve(Response.json({ operation: { status: "finished" } }));
        case "/snapshots":
          return Promise.resolve(
            Response.json({
              snapshots: [
                {
                  id: "detached",
                  name: "kvitbit-release-detached",
                  created_at: "2026-12-01T00:00:00Z",
                },
                snapshot("recent", "kvitbit-release-recent", "main", "04"),
                snapshot("old", "kvitbit-release-old", "main", "01"),
                snapshot("other", "kvitbit-release-other", "preview", "01"),
                snapshot("manual", "before-data-fix", "main", "01"),
              ],
            }),
          );
        default:
          return Promise.resolve(new Response(null, { status: 204 }));
      }
    },
  });
  await Effect.runPromise(
    snapshots.create({
      releaseId: "test",
      revision: "server-test",
      imageDigest: "test",
      inputs: {},
    }),
  );
  expect(calls).toEqual([
    "POST /branches/main/snapshot",
    "GET /operations/create",
    "GET /snapshots",
    "DELETE /snapshots/old",
  ]);
});
