import { expect, test } from "bun:test";
import { PersonalWebhooksRepo } from "@kvitbit/core";
import {
  AlertEventId,
  NotificationDeliveryId,
  NotificationId,
  PersonalWebhookId,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { PersonalWebhooksRepoSql, PgliteTestDatabase } from "../../src/persistence";

const Database = PersonalWebhooksRepoSql.pipe(Layer.provideMerge(PgliteTestDatabase));

const userA = UserId.make("01951000-0000-7000-8000-0000000000a1");
const userB = UserId.make("01951000-0000-7000-8000-0000000000a2");
const ws1 = WorkspaceId.make("01951000-0000-7000-8000-000000000001");
const ws2 = WorkspaceId.make("01951000-0000-7000-8000-000000000002");
const hookAll = PersonalWebhookId.make("01951000-0000-7000-8000-000000000101");
const hookFiltered = PersonalWebhookId.make("01951000-0000-7000-8000-000000000102");
const eventId = AlertEventId.make("01951000-0000-7000-8000-000000000201");
const notifId = NotificationId.make("01951000-0000-7000-8000-000000000202");
const deliveryId = NotificationDeliveryId.make("01951000-0000-7000-8000-000000000203");

test("PersonalWebhooksRepoSql: CRUD, workspace filter, secret rotation, delivery history, and user-delete cascade", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repo = yield* PersonalWebhooksRepo;

    yield* sql`INSERT INTO auth."user" (id, name, email)
      VALUES (${userA}, 'Alice', 'alice@example.cz'), (${userB}, 'Bob', 'bob@example.cz')`;
    yield* sql`INSERT INTO workspaces (id, slug, name)
      VALUES (${ws1}, 'ws-1', 'One'), (${ws2}, 'ws-2', 'Two')`;

    const h1 = yield* repo.insert({
      id: hookAll,
      userId: userA,
      name: "All workspaces",
      url: "https://hooks.example.com/all",
      secretCiphertext: "c1",
      previousSecretCiphertext: null,
      previousSecretExpiresAt: null,
      workspaceFilterIds: null,
      topics: ["document.paid"],
      enabled: true,
      lastDeliveredAt: null,
      lastError: null,
      createdAt: "2026-11-20T10:00:00.000Z",
      updatedAt: "2026-11-20T10:00:00.000Z",
    });
    expect(h1.workspaceFilterIds).toBeNull();

    const h2 = yield* repo.insert({
      id: hookFiltered,
      userId: userA,
      name: "WS1 only",
      url: "https://hooks.example.com/ws1",
      secretCiphertext: "c2",
      previousSecretCiphertext: null,
      previousSecretExpiresAt: null,
      workspaceFilterIds: [ws1],
      topics: ["document.paid"],
      enabled: true,
      lastDeliveredAt: null,
      lastError: null,
      createdAt: "2026-11-21T10:00:00.000Z",
      updatedAt: "2026-11-21T10:00:00.000Z",
    });
    expect(h2.workspaceFilterIds).toEqual([ws1]);

    // Cross-user isolation
    const bobList = yield* repo.listForUser(userB);
    expect(bobList).toEqual([]);
    const bobFind = yield* repo.findOwn(userB, hookAll);
    expect(Option.isNone(bobFind)).toBe(true);

    // Workspace filter matching
    const matchedWs1 = yield* repo.enabledForUserTopicWorkspace(userA, ws1, "document.paid");
    expect(Arr.map(matchedWs1, (r) => r.id)).toEqual([hookAll, hookFiltered]);
    const matchedWs2 = yield* repo.enabledForUserTopicWorkspace(userA, ws2, "document.paid");
    expect(Arr.map(matchedWs2, (r) => r.id)).toEqual([hookAll]);

    // Secret rotation + expire previous
    const rotated = yield* repo.rotateSecret({
      userId: userA,
      id: hookAll,
      secretCiphertext: "c1-new",
      previousSecretCiphertext: "c1",
      previousSecretExpiresAt: "2026-11-22T10:00:00.000Z",
      updatedAt: "2026-11-21T10:00:00.000Z",
    });
    expect(Option.getOrUndefined(rotated)).toMatchObject({
      secretCiphertext: "c1-new",
      previousSecretCiphertext: "c1",
      previousSecretExpiresAt: "2026-11-22T10:00:00.000Z",
    });

    const expired = yield* repo.expirePreviousSecret(userA, hookAll, "2026-11-21T12:00:00.000Z");
    expect(Option.getOrUndefined(expired)).toMatchObject({
      secretCiphertext: "c1-new",
      previousSecretCiphertext: null,
      previousSecretExpiresAt: null,
    });

    // Delivery history joined from notification_deliveries
    yield* sql`INSERT INTO alert_events (id, workspace_id, topic, severity, params_json, dedupe_key, status)
      VALUES (${eventId}, ${ws1}, 'document.paid', 'info', '{"number":"FV-1"}'::jsonb, 'dp-1', 'fanned_out')`;
    yield* sql`INSERT INTO notifications (id, workspace_id, alert_event_id, user_id, topic, severity, params_json)
      VALUES (${notifId}, ${ws1}, ${eventId}, ${userA}, 'document.paid', 'info', '{"number":"FV-1"}'::jsonb)`;
    yield* sql`INSERT INTO notification_deliveries (
        id, workspace_id, notification_id, channel, target_address, status, deliver_after,
        idempotency_key, attempts, sent_at, created_at, updated_at
      ) VALUES (
        ${deliveryId}, ${ws1}, ${notifId}, 'webhook', ${hookAll}, 'sent', NULL, 'idem-1',
        1, '2026-11-21T10:01:00.000Z'::timestamptz, '2026-11-21T10:00:00.000Z'::timestamptz,
        '2026-11-21T10:01:00.000Z'::timestamptz
      ), (
        '01951000-0000-7000-8000-000000000204', ${ws1}, ${notifId}, 'webhook', ${hookFiltered},
        'deferred', '2026-11-22T06:00:00.000Z'::timestamptz, 'idem-2',
        0, NULL, '2026-11-21T10:02:00.000Z'::timestamptz,
        '2026-11-21T10:02:00.000Z'::timestamptz
      )`;

    const deliveries = yield* repo.listDeliveriesForWebhook(userA, hookAll, {
      limit: 10,
      after: null,
    });
    expect(deliveries).toHaveLength(1);
    const deferredOnly = yield* repo.listDeliveriesForWebhook(userA, hookFiltered, {
      limit: 10,
      after: null,
    });
    expect(deferredOnly).toEqual([]);
    expect(deliveries[0]).toMatchObject({
      id: deliveryId,
      webhookId: hookAll,
      topic: "document.paid",
      status: "sent",
    });
    const bobDelivery = yield* repo.findDeliveryForWebhook(userB, hookAll, deliveryId);
    expect(Option.isNone(bobDelivery)).toBe(true);
    const aliceDelivery = yield* repo.findDeliveryForWebhook(userA, hookAll, deliveryId);
    expect(Option.isSome(aliceDelivery)).toBe(true);

    // Account deletion hard-purges all personal_webhooks rows via FK cascade
    yield* sql`DELETE FROM auth."user" WHERE id = ${userA}`;
    const remaining = yield* sql<{ readonly id: string }>`
      SELECT id::text AS id FROM personal_webhooks WHERE user_id = ${userA}
    `;
    expect(remaining).toEqual([]);
  }).pipe(Effect.provide(Database), Effect.runPromise));
