import { expect, test } from "bun:test";
import { RecurringIssuance } from "@kvitbit/core/runtime";
import { IsoDate, TemplateId, Templates } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { member, WORKSPACE_A } from "../../../core/test/helpers";
import {
  as,
  DocumentsStub,
  job,
  ok,
  scenario,
  templateInput,
  templateView,
} from "../../../core/test/modules/recurring/fixtures";
import type { LocalRemoteShape } from "../../src/local";
import { LocalEngineTesting } from "../../src/testing";
import { setup } from "./support";

const due = IsoDate.make("2026-11-23");
const owner = member("owner");

for (const timing of ["before", "after"] as const) {
  test(`replaying a queued detach ${timing} the due run prevents further issuance and delivery`, async () => {
    const exit = await scenario(owner)(
      Effect.gen(function* () {
        const { tab, server, clock } = yield* setup();
        const templates = yield* Templates;
        const created = yield* templates
          .save(owner, templateInput())
          .pipe(Effect.flatMap(templateView));
        const scheduled = yield* templates
          .schedule(
            owner,
            created.id,
            {
              every: { months: 1 },
              startOn: due,
              issueAs: "invoice",
              autoSend: true,
            },
            created.revision,
          )
          .pipe(Effect.flatMap(templateView));
        if (scheduled.schedule === null) return yield* Effect.die("Expected an attached schedule");
        const scheduleId = scheduled.schedule.id;
        const issuance = yield* RecurringIssuance;
        const run = (date: IsoDate) => {
          const caller = job(scheduleId)(date);
          return issuance.run(caller, scheduleId, date).pipe(as(caller));
        };

        const send: LocalRemoteShape["send"] = (intent, id) => {
          if (!server.up) return tab.engine.remote.send(intent, id);
          if (
            intent.kind !== "templates.removeSchedule" ||
            id === null ||
            intent.expectedRevision === null
          )
            return Effect.die("Unexpected outbox dispatch");
          return templates.schedule(owner, TemplateId.make(id), null, intent.expectedRevision).pipe(
            Effect.flatMap(templateView),
            Effect.orDie,
            Effect.map(({ revision, name }) => ({
              reply: {
                _tag: "Ok" as const,
                id,
                revision,
                body: { id, revision, name, schedule: null },
              },
              error: null,
            })),
          );
        };
        const engine = { ...tab.engine, remote: { ...tab.engine.remote, send } };
        const store = LocalEngineTesting.makeStore(engine);
        const scope = { _tag: "Workspace", workspaceId: WORKSPACE_A } as const;
        server.up = false;
        const pending = yield* store.write("templates.removeSchedule", {
          workspaceId: WORKSPACE_A,
          templateId: created.id,
          expectedRevision: scheduled.revision,
        });
        expect(pending._tag).toBe("Queued");
        const queued = yield* store.outbox(scope);
        expect(queued).toHaveLength(1);
        if (timing === "after") yield* run(due);
        server.up = true;
        yield* clock.advance(60_000);
        yield* LocalEngineTesting.drainAll(engine);
        const remaining = yield* store.outbox(scope);
        expect(remaining).toEqual([]);
        const detached = yield* templates.get(owner, created.id).pipe(Effect.flatMap(templateView));
        expect(detached.schedule).toBeNull();

        yield* run(due);
        yield* TestClock.setTime(Date.parse("2026-12-23T12:00:00Z"));
        yield* run(IsoDate.make("2026-12-23"));
        const docs = yield* DocumentsStub;
        return {
          documents: yield* docs.documents(WORKSPACE_A),
          deliveries: yield* docs.deliveries(WORKSPACE_A),
        };
      }),
    );
    const result = ok(exit);
    const expected = timing === "after" ? 1 : 0;
    expect(result.documents).toHaveLength(expected);
    expect(result.deliveries).toHaveLength(expected);
  });
}
