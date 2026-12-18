import { expect, test } from "bun:test";
import { WebhooksRepo } from "@kvitbit/core";
import { WebhookId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../../src/persistence";
import { WebhooksRepoSql } from "../../src/persistence/repos/workspaceWebhooks";

const Database = WebhooksRepoSql.pipe(Layer.provideMerge(PgliteTestDatabase));

const ws = WorkspaceId.make("01950000-0000-7000-8000-000000000001");
const other = WorkspaceId.make("01950000-0000-7000-8000-000000000002");
const hookA = WebhookId.make("01950000-0000-7000-8000-0000000000a1");
const hookB = WebhookId.make("01950000-0000-7000-8000-0000000000a2");

const row = (id: WebhookId, topics: ReadonlyArray<string>, createdAt: string) => ({
  id,
  workspaceId: ws,
  name: `hook ${id}`,
  url: "https://hooks.example.com/k",
  secretCiphertext: "cipher",
  previousSecretCiphertext: null,
  previousSecretExpiresAt: null,
  topics,
  enabled: true,
  lastDeliveredAt: null,
  lastError: null,
  createdAt,
  updatedAt: createdAt,
});

test("WebhooksRepoSql: Workspace-scoped CRUD, topic match and delivery results", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repo = yield* WebhooksRepo;
    yield* sql`INSERT INTO workspaces (id, slug, name) VALUES (${ws}, 'fixture-a', 'A'), (${other}, 'fixture-b', 'B')`;
    const a = yield* repo.insert(row(hookA, ["member.joined"], "2026-11-20T10:00:00.000Z"));
    expect(a.topics).toEqual(["member.joined"]);
    yield* repo.insert(row(hookB, ["member.joined", "export.failed"], "2026-11-21T10:00:00.000Z"));
    const ids = (rows: ReadonlyArray<{ readonly id: WebhookId }>) => Arr.map(rows, (r) => r.id);
    const listed = yield* repo.list(ws);
    expect(ids(listed)).toEqual([hookA, hookB]);
    const otherList = yield* repo.list(other);
    expect(otherList).toEqual([]);
    const crossFind = yield* repo.find(other, hookA);
    expect(Option.isNone(crossFind)).toBe(true);

    const updated = yield* repo.update({ ...a, enabled: false, name: "renamed" });
    expect(updated.pipe(Option.getOrUndefined)).toMatchObject({ enabled: false, name: "renamed" });
    const crossUpdate = yield* repo.update({ ...a, workspaceId: other });
    expect(Option.isNone(crossUpdate)).toBe(true);

    const exportHooks = yield* repo.enabledForTopic(ws, "export.failed");
    expect(ids(exportHooks)).toEqual([hookB]);
    const joinHooks = yield* repo.enabledForTopic(ws, "member.joined");
    expect(ids(joinHooks)).toEqual([hookB]);

    yield* repo.recordResult(ws, hookB, { _tag: "Delivered", at: "2026-11-22T10:00:00.000Z" });
    yield* repo.recordResult(ws, hookB, {
      _tag: "Failed",
      at: "2026-11-23T10:00:00.000Z",
      error: "http_500",
    });
    const failed = yield* repo.find(ws, hookB);
    expect(failed.pipe(Option.getOrUndefined)).toMatchObject({
      lastDeliveredAt: "2026-11-22T10:00:00.000Z",
      lastError: "http_500",
    });
    yield* repo.recordResult(ws, hookB, { _tag: "Delivered", at: "2026-11-24T10:00:00.000Z" });
    const recovered = yield* repo.find(ws, hookB);
    expect(Option.getOrUndefined(recovered)?.lastError).toBeNull();

    const crossRemove = yield* repo.remove(other, hookA);
    expect(crossRemove).toBe(false);
    const removed = yield* repo.remove(ws, hookA);
    expect(removed).toBe(true);
    const left = yield* repo.list(ws);
    expect(ids(left)).toEqual([hookB]);
  }).pipe(Effect.provide(Database), Effect.runPromise));
