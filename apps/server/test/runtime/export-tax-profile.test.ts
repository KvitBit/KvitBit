import { expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { ReportsModule } from "@kvitbit/core";
import { Caller, ExportId, UserId, Workspaces } from "@kvitbit/domain/contract";
import { BlobStorage } from "@kvitbit/domain/ports";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import {
  DataExportWorkflow,
  DisabledPushPortsForTests,
  DisabledWebhookPortsForTests,
  makeWorkflowHandlersLayer,
} from "../../src/runtime/workflows";
import { runSqlCore } from "../persistence/conformance/sqlCore";

// Entry names and bodies from the classic central directory (the fixture is small).
const unzip = (bytes: Uint8Array) => {
  const archive = Buffer.from(bytes);
  const end = archive.length - 22;
  const count = archive.readUInt16LE(end + 10);
  let index = archive.readUInt32LE(end + 16);
  const entries = new Map<string, string>();
  for (let entry = 0; entry < count; entry++) {
    const nameLength = archive.readUInt16LE(index + 28);
    const extraLength = archive.readUInt16LE(index + 30);
    const commentLength = archive.readUInt16LE(index + 32);
    const name = archive.toString("utf8", index + 46, index + 46 + nameLength);
    const local = archive.readUInt32LE(index + 42);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const body = archive.subarray(start, start + archive.readUInt32LE(index + 20));
    entries.set(name, inflateRawSync(body).toString("utf8"));
    index += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
};

test("the Workspace export carries the Tax Profile only when the export row allows it", async () => {
  const owner = {
    userId: UserId.make("01950000-0000-7000-8000-000000000011"),
    name: "Owner",
    email: "owner@example.test",
  };
  const withheldId = ExportId.make("01950000-0000-7000-8000-000000000012");
  const includedId = ExportId.make("01950000-0000-7000-8000-000000000013");
  const workflows = makeWorkflowHandlersLayer().pipe(
    Layer.provide([DisabledPushPortsForTests, DisabledWebhookPortsForTests]),
    Layer.provideMerge(WorkflowEngine.layerMemory),
  );

  const result = await runSqlCore({
    effect: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const blobs = yield* BlobStorage;
      const { workspaceId } = yield* (yield* Workspaces).create(
        Caller.account({ ...owner, channel: "web", locale: "cs" }),
        {
          name: "Tax profile export fixture",
          taxRegime: "non_vat_payer",
          ico: "25596641",
          address: { city: "Praha", country: "CZ" },
        },
      );
      const profile = JSON.stringify({ firstName: "Jan", birthNumber: "8001011234" });
      yield* sql`
        insert into workspace_tax_profiles (workspace_id, profile)
        values (${workspaceId}, ${profile}::jsonb)
      `;

      const archive = Effect.fnUntraced(function* (exportId: ExportId, include: boolean) {
        yield* sql`
          insert into exports (id, workspace_id, includes_tax_profile)
          values (${exportId}, ${workspaceId}, ${include})
        `;
        const outcome = yield* DataExportWorkflow.execute({ workspaceId, exportId }).pipe(
          Effect.provide(workflows),
        );
        expect(outcome).toBe("ready");
        const body = yield* blobs.get(ReportsModule.exportBlobKey(workspaceId, exportId));
        const chunks = yield* Stream.runCollect(body);
        return unzip(Buffer.concat(chunks));
      });

      const withheld = yield* archive(withheldId, false);
      const included = yield* archive(includedId, true);
      return { withheld, included };
    }),
    options: { users: [owner] },
  });
  if (result._tag === "Failure") throw Cause.squash(result.cause);
  const { withheld, included } = result.value;
  const table = "tables/workspace_tax_profiles.csv";
  expect(withheld.has(table)).toBe(false);
  expect(withheld.has("tables/workspaces.csv")).toBe(true);
  for (const [, text] of withheld) expect(text).not.toContain("8001011234");
  expect(included.get(table)).toContain("8001011234");
  expect(new Set(included.keys())).toEqual(new Set([...withheld.keys(), table]));
}, 30_000);
