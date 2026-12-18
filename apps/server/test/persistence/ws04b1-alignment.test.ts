import { describe, expect, test } from "bun:test";
import { CoreStore, RecurringRepo } from "@kvitbit/core";
import { ContactId, IsoDate, ScheduleId, TemplateId, WorkspaceId } from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../../src/persistence";
import { CoreStoreSql } from "../../src/persistence/CoreStoreSql";
import { RecurringRepoSql } from "../../src/persistence/repos/recurring";

const Database = Layer.mergeAll(CoreStoreSql, RecurringRepoSql).pipe(
  Layer.provideMerge(PgliteTestDatabase),
);

const WS = WorkspaceId.make("01960000-0000-7000-8000-000000000001");
const CONTACT = ContactId.make("01960000-0000-7000-8000-000000000002");
const TEMPLATE = TemplateId.make("01960000-0000-7000-8000-000000000003");
const SCHEDULE = ScheduleId.make("01960000-0000-7000-8000-000000000004");
const NOW = "2026-12-01T09:00:00.000Z";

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
});
