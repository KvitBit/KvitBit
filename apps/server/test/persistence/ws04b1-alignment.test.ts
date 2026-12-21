import { describe, expect, test } from "bun:test";
import { CoreStore, NotificationsRepo, RecurringRepo } from "@kvitbit/core";
import {
  AlertEventId,
  ContactId,
  IsoDate,
  NotificationDeliveryId,
  NotificationId,
  PersonalWebhookId,
  ScheduleId,
  TemplateId,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import { PgliteTestDatabase } from "../../src/persistence";
import { CoreStoreSql } from "../../src/persistence/CoreStoreSql";
import { NotificationsRepoSql } from "../../src/persistence/repos/notifications";
import { RecurringRepoSql } from "../../src/persistence/repos/recurring";

const Database = Layer.mergeAll(CoreStoreSql, RecurringRepoSql, NotificationsRepoSql).pipe(
  Layer.provideMerge(PgliteTestDatabase),
);

const WS = WorkspaceId.make("01960000-0000-7000-8000-000000000001");
const CONTACT = ContactId.make("01960000-0000-7000-8000-000000000002");
const TEMPLATE = TemplateId.make("01960000-0000-7000-8000-000000000003");
const SCHEDULE = ScheduleId.make("01960000-0000-7000-8000-000000000004");
const USER = UserId.make("01960000-0000-7000-8000-0000000000aa");
const ALERT_EVENT = AlertEventId.make("01960000-0000-7000-8000-000000000005");
const NOTIFICATION = NotificationId.make("01960000-0000-7000-8000-000000000006");
const DELIVERY = NotificationDeliveryId.make("01960000-0000-7000-8000-000000000007");
const WEBHOOK = PersonalWebhookId.make("01960000-0000-7000-8000-000000000008");
const NOW = "2026-12-01T09:00:00.000Z";
const DUE_AT = "2026-12-01T10:00:00.000Z";
const BEFORE_DUE = "2026-12-01T09:30:00.000Z";
const AFTER_DUE = "2026-12-01T10:05:00.000Z";

const decodePgConstraintFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    code: Schema.String,
    constraint: Schema.String,
  }),
);

const constraintFailureOf = (error: SqlError.SqlError) => ({
  tag: error.reason._tag,
  details: Option.getOrNull(decodePgConstraintFailure(error.reason.cause)),
});

describe("WS-04B1 SQL persistence alignment", () => {
  test("RecurringRepoSql persists SchedulePauseReason JSONB, dual-writes legacy pause columns, and decodes legacy rows", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* CoreStore;
        const repo = yield* RecurringRepo;
        yield* sql`INSERT INTO workspaces (id, slug, name) VALUES (${WS}, 'ws-04b1', 'WS 04B1')`;
        yield* sql`INSERT INTO contacts (id, workspace_id, name, country) VALUES (${CONTACT}, ${WS}, 'Buyer', 'CZ')`;

        yield* store.transaction(
          Effect.gen(function* () {
            yield* repo.insertTemplate({
              id: TEMPLATE,
              workspaceId: WS,
              revision: 1,
              name: "Monthly",
              input: {
                name: "Monthly",
                kind: "invoice",
                contact: CONTACT,
                lines: [{ description: "Service", unitPrice: BigDecimal.fromStringUnsafe("100") }],
              },
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            });
            yield* repo.insertSchedule({
              id: SCHEDULE,
              workspaceId: WS,
              revision: 1,
              templateId: TEMPLATE,
              cadenceUnit: "months",
              cadenceInterval: 1,
              startOn: IsoDate.make("2026-12-01"),
              endOn: null,
              issueAs: "invoice",
              autoSend: false,
              nextOccurrence: IsoDate.make("2026-12-01"),
              pausedAt: NOW,
              pause: { _tag: "NotFound", entity: "Contact" },
              catchUpThrough: IsoDate.make("2026-12-10"),
              detachedAt: null,
              createdAt: NOW,
            });
          }),
        );

        const loaded = yield* store.transaction(repo.lockSchedule(WS, SCHEDULE));
        expect(loaded.pause).toEqual({ _tag: "NotFound", entity: "Contact" });
        expect(loaded.catchUpThrough).toBe(IsoDate.make("2026-12-10"));

        const raw = yield* sql<{
          readonly paused_reason: string | null;
          readonly paused_error: string | null;
          readonly pause_reason_json: unknown;
          readonly catch_up_through: string | null;
        }>`
          SELECT paused_reason, paused_error, pause_reason_json,
            to_char(catch_up_through, 'YYYY-MM-DD') as catch_up_through
          FROM schedules WHERE id = ${SCHEDULE}::uuid
        `;
        expect(raw[0]).toEqual({
          paused_reason: null,
          paused_error: "NotFound:Contact",
          pause_reason_json: { _tag: "NotFound", entity: "Contact" },
          catch_up_through: "2026-12-10",
        });

        // Legacy row with NULL pause_reason_json still decodes cleanly from paused_reason/paused_error.
        yield* sql`
          UPDATE schedules
          SET pause_reason_json = NULL, paused_reason = 'schedule.missed_occurrences', paused_error = NULL
          WHERE id = ${SCHEDULE}::uuid
        `;
        const legacy = yield* store.transaction(repo.lockSchedule(WS, SCHEDULE));
        expect(legacy.pause).toEqual({ _tag: "Issue", code: "schedule.missed_occurrences" });
      }).pipe(Effect.provide(Database), Effect.scoped),
    );
  });

  test("ADR-0013 expand phase: legacy schedule resume clears pause_reason_json and legacy pause syncs it", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* CoreStore;
        const repo = yield* RecurringRepo;
        yield* sql`INSERT INTO workspaces (id, slug, name) VALUES (${WS}, 'ws-04b1-resume', 'WS Resume')`;
        yield* sql`INSERT INTO contacts (id, workspace_id, name, country) VALUES (${CONTACT}, ${WS}, 'Buyer', 'CZ')`;

        yield* store.transaction(
          Effect.gen(function* () {
            yield* repo.insertTemplate({
              id: TEMPLATE,
              workspaceId: WS,
              revision: 1,
              name: "Monthly",
              input: {
                name: "Monthly",
                kind: "invoice",
                contact: CONTACT,
                lines: [{ description: "Service", unitPrice: BigDecimal.fromStringUnsafe("100") }],
              },
              archivedAt: null,
              createdAt: NOW,
              updatedAt: NOW,
            });
            yield* repo.insertSchedule({
              id: SCHEDULE,
              workspaceId: WS,
              revision: 1,
              templateId: TEMPLATE,
              cadenceUnit: "months",
              cadenceInterval: 1,
              startOn: IsoDate.make("2026-12-01"),
              endOn: null,
              issueAs: "invoice",
              autoSend: false,
              nextOccurrence: IsoDate.make("2026-12-01"),
              pausedAt: NOW,
              pause: { _tag: "Issue", code: "schedule.missed_occurrences" },
              catchUpThrough: null,
              detachedAt: null,
              createdAt: NOW,
            });
          }),
        );

        // Explicit assignment of the existing pause_reason_json while clearing paused_at must still fail 23514.
        const sameValueError = yield* Effect.flip(
          sql`
            UPDATE schedules
            SET paused_at = NULL, paused_reason = NULL, paused_error = NULL,
              pause_reason_json = '{"_tag":"Issue","code":"schedule.missed_occurrences"}'::jsonb
            WHERE workspace_id = ${WS}::uuid AND id = ${SCHEDULE}::uuid
          `,
        );
        expect(constraintFailureOf(sameValueError)).toEqual({
          tag: "ConstraintError",
          details: { code: "23514", constraint: "schedules_pause_json_needs_paused_at" },
        });

        // Previous release resume clears only legacy pause columns without touching pause_reason_json.
        yield* sql`
          UPDATE schedules
          SET paused_at = NULL, paused_reason = NULL, paused_error = NULL,
            catch_up_through = '2026-12-10'::date, revision = revision + 1
          WHERE workspace_id = ${WS}::uuid AND id = ${SCHEDULE}::uuid
        `;
        const resumedRaw = yield* sql<{
          readonly paused_at: string | null;
          readonly pause_reason_json: unknown;
        }>`SELECT paused_at, pause_reason_json FROM schedules WHERE id = ${SCHEDULE}::uuid`;
        expect(resumedRaw[0]).toEqual({ paused_at: null, pause_reason_json: null });
        const resumed = yield* store.transaction(repo.lockSchedule(WS, SCHEDULE));
        expect(resumed.pausedAt).toBeNull();
        expect(resumed.pause).toBeNull();

        // Explicit constraint violations from new writers are still rejected with 23514.
        const newValueError = yield* Effect.flip(
          sql`
            UPDATE schedules
            SET pause_reason_json = '{"_tag":"AddressBookDamaged"}'::jsonb
            WHERE id = ${SCHEDULE}::uuid
          `,
        );
        expect(constraintFailureOf(newValueError)).toEqual({
          tag: "ConstraintError",
          details: { code: "23514", constraint: "schedules_pause_json_needs_paused_at" },
        });

        // Previous release pause updates legacy columns without touching pause_reason_json.
        yield* sql`
          UPDATE schedules
          SET paused_at = ${NOW}::timestamptz, paused_reason = NULL, paused_error = 'NotFound:Contact',
            revision = revision + 1
          WHERE workspace_id = ${WS}::uuid AND id = ${SCHEDULE}::uuid
        `;
        const repausedRaw = yield* sql<{ readonly pause_reason_json: unknown }>`
          SELECT pause_reason_json FROM schedules WHERE id = ${SCHEDULE}::uuid
        `;
        expect(repausedRaw[0]).toEqual({
          pause_reason_json: { _tag: "NotFound", entity: "Contact" },
        });
        const repaused = yield* store.transaction(repo.lockSchedule(WS, SCHEDULE));
        expect(repaused.pause).toEqual({ _tag: "NotFound", entity: "Contact" });
      }).pipe(Effect.provide(Database), Effect.scoped),
    );
  });

  test("ADR-0013 expand phase: legacy deferred personal webhook delivery is released at due time", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const notifications = yield* NotificationsRepo;
        yield* sql`INSERT INTO workspaces (id, slug, name) VALUES (${WS}, 'ws-04b1-notif', 'WS Notif')`;
        yield* sql`
          INSERT INTO auth."user" (id, name, email, email_verified, created_at, updated_at)
          VALUES (${USER}, 'Member', 'member@example.com', true, ${NOW}::timestamptz, ${NOW}::timestamptz)
        `;
        yield* sql`
          INSERT INTO alert_events (id, workspace_id, topic, severity, params_json, dedupe_key,
            status, workflow_attempt, updated_at, created_at)
          VALUES (${ALERT_EVENT}::uuid, ${WS}::uuid, 'invoice.paid', 'info', '{}'::jsonb,
            'dedupe-ws04b1', 'fanned_out', 1, ${NOW}::timestamptz, ${NOW}::timestamptz)
        `;
        yield* sql`
          INSERT INTO notifications (id, workspace_id, alert_event_id, user_id, topic, severity,
            params_json, created_at)
          VALUES (${NOTIFICATION}::uuid, ${WS}::uuid, ${ALERT_EVENT}::uuid, ${USER}, 'invoice.paid',
            'info', '{}'::jsonb, ${NOW}::timestamptz)
        `;

        // Previous release insert sets legacy status='deferred' and omits delivery_status/typed targets.
        yield* sql`
          INSERT INTO notification_deliveries (id, workspace_id, notification_id, channel,
            target_address, status, workflow_attempt, idempotency_key, attempts, last_error,
            deliver_after, sent_at, updated_at, created_at)
          VALUES (${DELIVERY}::uuid, ${WS}::uuid, ${NOTIFICATION}::uuid, 'webhook', ${WEBHOOK},
            'deferred', 0, 'idem-ws04b1-deferred', 0, NULL, ${DUE_AT}::timestamptz, NULL,
            ${NOW}::timestamptz, ${NOW}::timestamptz)
        `;

        const raw = yield* sql<{
          readonly status: string;
          readonly delivery_status: string;
        }>`SELECT status::text AS status, delivery_status::text AS delivery_status
          FROM notification_deliveries WHERE id = ${DELIVERY}::uuid`;
        expect(raw[0]).toEqual({ status: "deferred", delivery_status: "deferred" });

        // Deferred row must not look stale-queued before quiet hours end.
        const stale = yield* notifications.findStaleDeliveries(AFTER_DUE);
        expect(stale).toEqual([]);

        const beforeDue = yield* notifications.findDueDeferred(BEFORE_DUE);
        expect(beforeDue).toEqual([]);

        const atDue = yield* notifications.findDueDeferred(DUE_AT);
        expect(atDue).toHaveLength(1);
        expect(atDue[0]?.id).toBe(DELIVERY);
        expect(atDue[0]?.status).toBe("deferred");
        expect(atDue[0]?.target).toEqual({ _tag: "PersonalWebhook", webhookId: WEBHOOK });

        // Previous release status update must also propagate to delivery_status.
        yield* sql`
          UPDATE notification_deliveries
          SET status = 'sent', sent_at = ${AFTER_DUE}::timestamptz, updated_at = ${AFTER_DUE}::timestamptz
          WHERE id = ${DELIVERY}::uuid
        `;
        const sent = yield* notifications.getDelivery(WS, DELIVERY);
        expect(sent.status).toBe("sent");
        const remainingDeferred = yield* notifications.findDueDeferred(AFTER_DUE);
        expect(remainingDeferred).toEqual([]);
      }).pipe(Effect.provide(Database), Effect.scoped),
    );
  });
});
