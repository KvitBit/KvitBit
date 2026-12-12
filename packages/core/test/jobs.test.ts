import { describe, expect, test } from "bun:test";
import {
  ContactId,
  Contacts,
  DocumentId,
  Documents,
  IsoDate,
  NotFound,
  Reports,
  TemplateId,
  Templates,
  Unavailable,
  UserId,
  WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { DocumentsModule } from "../src/index";
import { DocumentIssuers, StartedDeliveries } from "../src/modules/documents";
import { DeliveriesRepo } from "../src/modules/documents/deliveries/repo";
import { ScheduleViewSchema } from "../src/modules/recurring/view";
import { WorkspacesRepo } from "../src/modules/workspaces/repo";
import { deliveryJob, exportJob, invitationJob, recurringJob, reminderJob } from "../src/runtime";
import { StoreUnavailable } from "../src/store/CoreStore";
import { TestCore, type TestCoreServices } from "../src/testing/TestCore";
import { account } from "./helpers/callers";
import { dec } from "./modules/documents/fixtures";
import { templateInput } from "./modules/recurring/fixtures";

const OWNER = UserId.make("01960000-0000-7000-8000-000000000001");
const TEST_TIME = Date.parse("2026-04-15T10:00:00.000Z");

const runWithCore = <A, E>(effect: Effect.Effect<A, E, TestCoreServices>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(TEST_TIME);
      return yield* effect;
    }).pipe(
      Effect.provide(
        Layer.merge(
          TestCore({ users: [{ userId: OWNER, name: "Owner", email: "owner@test.cz" }] }),
          TestClock.layer(),
        ),
      ),
    ),
  );

const setupWorkspaceAndContact = () =>
  Effect.gen(function* () {
    const ownerCaller = yield* Effect.flatMap(Workspaces, (w) =>
      w.create(account({ userId: OWNER, email: "owner@test.cz" }), { name: "Acme s.r.o." }),
    );

    const workspaceId = ownerCaller.workspaceId;
    const contact = yield* Effect.flatMap(Contacts, (c) =>
      c.save(ownerCaller, { name: "Buyer s.r.o.", billingEmails: ["billing@buyer.cz"] }),
    );

    const contactId = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
    return {
      workspaceId,
      ownerCaller,
      contactId,
    };
  });

const today = IsoDate.make("2026-04-15");

const queueInvoice = Effect.gen(function* () {
  const { workspaceId, ownerCaller, contactId } = yield* setupWorkspaceAndContact();
  const documents = yield* Documents;
  const invoice = yield* documents.issue(ownerCaller, {
    input: {
      kind: "invoice",
      contact: contactId,
      issuedOn: IsoDate.make("2026-04-01"),
      due: { on: IsoDate.make("2026-04-10") },
      lines: [{ description: "Work", quantity: dec("1"), unitPrice: dec("500") }],
    },
  });
  const { deliveryId } = yield* documents.send(ownerCaller, invoice.id);
  return { workspaceId, deliveryId, documentId: DocumentId.make(invoice.id) };
});

describe("CoreJobs System-caller entry points (#894)", () => {
  test("delivery steps are reachable through the runtime entry point only", () => {
    expect(DocumentsModule).not.toHaveProperty("dispatch");
    expect(DocumentsModule).not.toHaveProperty("claim");
    expect(DocumentsModule).not.toHaveProperty("giveUp");
    expect(deliveryJob.dispatch).toBeFunction();
  });

  test("deliveryJob.deliver persists the sent status as the sealed System caller", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, deliveryId } = yield* queueInvoice;
        const repo = yield* DeliveriesRepo;
        const status = yield* deliveryJob.deliver(workspaceId, deliveryId);
        const row = yield* repo.get(workspaceId, deliveryId);
        return { status, stored: row.status };
      }),
    );
    expect(result).toEqual({ status: "sent", stored: "sent" });
  });

  test("dispatch requires a claim and repeating the claim cannot reopen a sent delivery", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, deliveryId } = yield* queueInvoice;
        const before = yield* deliveryJob.dispatch(workspaceId, deliveryId);
        const claimed = yield* deliveryJob.claim(workspaceId, deliveryId);
        const sent = yield* deliveryJob.dispatch(workspaceId, deliveryId);
        const replay = yield* deliveryJob.claim(workspaceId, deliveryId);
        return { before, claimed, sent, replay };
      }),
    );
    expect(result).toEqual({ before: "queued", claimed: "sending", sent: "sent", replay: "sent" });
  });

  test("giving up a claimed delivery records the reason and prevents later dispatch", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, deliveryId } = yield* queueInvoice;
        const repo = yield* DeliveriesRepo;
        yield* deliveryJob.claim(workspaceId, deliveryId);
        const status = yield* deliveryJob.giveUp(workspaceId, deliveryId, "provider_timeout");
        const row = yield* repo.get(workspaceId, deliveryId);
        const replay = yield* deliveryJob.dispatch(workspaceId, deliveryId);
        return { status, reason: row.failure, replay };
      }),
    );
    expect(result).toEqual({ status: "failed", reason: "provider_timeout", replay: "failed" });
  });

  test("reconciliation restarts a stale claim and reports a failed backlog read", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, deliveryId } = yield* queueInvoice;
        const repo = yield* DeliveriesRepo;
        const starts = yield* StartedDeliveries;
        yield* deliveryJob.claim(workspaceId, deliveryId);
        yield* Ref.set(starts, []);
        const fresh = yield* deliveryJob.reconcileStaleDeliveries(60000);
        yield* TestClock.setTime(TEST_TIME + 60001);
        const stale = yield* deliveryJob.reconcileStaleDeliveries(60000);
        const failure = yield* deliveryJob.reconcileStaleDeliveries(60000).pipe(
          Effect.provideService(DeliveriesRepo, {
            ...repo,
            findStaleQueuedOrSending: () => Effect.fail(StoreUnavailable.make({})),
          }),
          Effect.flip,
        );
        return { workspaceId, deliveryId, fresh, stale, started: yield* Ref.get(starts), failure };
      }),
    );
    const { workspaceId, deliveryId } = result;
    expect(result.fresh).toEqual([]);
    expect(result.stale).toEqual([{ workspaceId, deliveryId, status: "sending" }]);
    expect(result.started).toEqual([{ workspaceId, deliveryId }]);
    expect(result.failure).toEqual(StoreUnavailable.make({}));
  });

  test("selecting and enqueuing a reminder twice queues only one delivery for the due step", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, documentId } = yield* queueInvoice;
        const repo = yield* DeliveriesRepo;
        const [due] = yield* reminderJob.selectDue(workspaceId, today);
        if (due === undefined) return yield* Effect.die("Expected the first reminder");
        const queued = yield* reminderJob.enqueue(workspaceId, due);
        const replay = yield* reminderJob.enqueue(workspaceId, due);
        const rows = yield* repo.byDocument(workspaceId, documentId);
        return { documentId, due, queued, replay, rows };
      }),
    );
    expect(result.due).toMatchObject({
      documentId: result.documentId,
      offsetDays: 3,
      date: "2026-04-13",
    });
    expect(result.rows).toHaveLength(2);
    expect(result.rows[1]).toMatchObject({
      id: result.queued,
      purpose: "reminder",
      status: "queued",
    });
    expect(result.replay).toBe(result.queued);
  });

  for (const reason of ["NotFound", "StoreUnavailable"] as const) {
    test(`reminder selection, sweep and enqueue propagate an issuer ${reason}`, async () => {
      const result = await runWithCore(
        Effect.gen(function* () {
          const { workspaceId, documentId } = yield* queueInvoice;
          const repo = yield* DeliveriesRepo;
          const [due] = yield* reminderJob.selectDue(workspaceId, today);
          if (due === undefined) return yield* Effect.die("Expected the first reminder");
          const missing = NotFound.make({ entity: "Workspace", id: workspaceId });
          const issuer = DocumentIssuers.of({
            forDocument: () =>
              Effect.fail(reason === "NotFound" ? missing : StoreUnavailable.make({})),
          });
          const failures = yield* Effect.gen(function* () {
            return {
              select: yield* Effect.flip(reminderJob.selectDue(workspaceId, today)),
              sweep: yield* Effect.flip(reminderJob.sweepWorkspace(workspaceId, today)),
              enqueue: yield* Effect.flip(reminderJob.enqueue(workspaceId, due)),
            };
          }).pipe(Effect.provideService(DocumentIssuers, issuer));
          return { failures, missing, rows: yield* repo.byDocument(workspaceId, documentId) };
        }),
      );
      const expected =
        reason === "NotFound" ? result.missing : Unavailable.make({ dependency: "database" });
      expect(result.failures).toEqual({ select: expected, sweep: expected, enqueue: expected });
      expect(result.rows).toHaveLength(1);
    });
  }

  test("reminderJob sweepWorkspaces selects and enqueues due reminders without external caller", async () => {
    const results = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, documentId } = yield* queueInvoice;
        const swept = yield* reminderJob.sweepWorkspaces([workspaceId], today);
        const deliveries = yield* Effect.flatMap(DeliveriesRepo, (r) =>
          r.byDocument(workspaceId, documentId),
        );
        return { swept, deliveryCount: deliveries.length };
      }),
    );

    expect(results.swept).toHaveLength(1);
    expect(results.swept[0]?.deliveryIds).toHaveLength(1);
    expect(results.deliveryCount).toBe(2); // original send + reminder
  });

  test("recurringJob run issues a scheduled occurrence as sealed System caller", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, ownerCaller, contactId } = yield* setupWorkspaceAndContact();
        const tpl = yield* Effect.flatMap(Templates, (t) =>
          t.save(ownerCaller, templateInput({ contact: contactId })),
        );

        const templateId = yield* Schema.decodeUnknownEffect(TemplateId)(tpl["id"]);
        const scheduled = yield* Effect.flatMap(Templates, (t) =>
          t.schedule(
            ownerCaller,
            templateId,
            {
              every: { months: 1 },
              startOn: IsoDate.make("2026-04-15"),
              issueAs: "invoice",
              autoSend: true,
            },
            tpl.revision,
          ),
        );

        const schedule = yield* Schema.decodeUnknownEffect(Schema.toType(ScheduleViewSchema))(
          scheduled.schedule,
        );
        const { id: scheduleId, nextOccurrence: first } = schedule;
        if (first === null) return yield* Effect.die("Expected a first recurring occurrence");
        return yield* recurringJob.run(workspaceId, scheduleId, first);
      }),
    );

    expect(result.issue._tag).toBe("Issued");
    expect(result.send?._tag).toBe("Queued");
  });

  test("exportJob builds reporting tables and finishes a ready export", async () => {
    const out = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, ownerCaller } = yield* setupWorkspaceAndContact();
        const job = yield* Effect.flatMap(Reports, (r) => r.startExport(ownerCaller));
        const tables = yield* exportJob.reportingTables(workspaceId, "cs");
        const finished = yield* exportJob.finish(workspaceId, job.id, 1024);
        return {
          tableCount: tables.length,
          status: finished.status,
          sizeBytes: finished.sizeBytes,
        };
      }),
    );

    expect(out.tableCount).toBe(3);
    expect(out.status).toBe("ready");
    expect(out.sizeBytes).toBe(1024);
  });

  test("invitationJob getPending and expirePending manage invitation lifecycle", async () => {
    const out = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, ownerCaller } = yield* setupWorkspaceAndContact();
        const inv = yield* Effect.flatMap(Workspaces, (w) =>
          w.invite(ownerCaller, "new@acme.cz", "member"),
        );

        const pendingNow = yield* invitationJob.getPending(
          WorkspaceId.make(workspaceId),
          inv.id,
          "2026-04-15T10:00:00.000Z",
        );
        const expiredEarly = yield* invitationJob.expirePending(
          WorkspaceId.make(workspaceId),
          inv.id,
          "2026-04-15T10:00:00.000Z",
        );
        const expiredLater = yield* invitationJob.expirePending(
          WorkspaceId.make(workspaceId),
          inv.id,
          "2026-05-01T00:00:00.000Z",
        );
        const rowAfter = yield* Effect.flatMap(WorkspacesRepo, (r) =>
          r.getInvitation(WorkspaceId.make(workspaceId), inv.id),
        );
        return {
          wasPending: pendingNow !== null,
          expiredEarly,
          expiredLater,
          statusAfter: rowAfter.status,
        };
      }),
    );

    expect(out.wasPending).toBe(true);
    expect(out.expiredEarly).toBe(false);
    expect(out.expiredLater).toBe(true);
    expect(out.statusAfter).toBe("expired");
  });
});
