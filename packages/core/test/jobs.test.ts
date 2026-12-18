import { describe, expect, test } from "bun:test";
import {
  Conflict,
  ContactId,
  Contacts,
  DocumentId,
  Documents,
  ExportId,
  Forbidden,
  Invalid,
  IsoDate,
  NotFound,
  Reports,
  ScheduleId,
  TemplateId,
  Templates,
  Unavailable,
  UserId,
  WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { DocumentsModule } from "../src/index";
import { DocumentIssuers, StartedDeliveries } from "../src/modules/documents";
import { DeliveriesRepo } from "../src/modules/documents/deliveries/repo";
import { ScheduleViewSchema } from "../src/modules/recurring/view";
import { WorkspacesRepo } from "../src/modules/workspaces/repo";
import {
  deliveryJob,
  ExportJobs,
  exportJob,
  invitationJob,
  RecurringIssuance,
  recurringJob,
  reminderJob,
} from "../src/runtime";
import { CoreStore, StoreUnavailable } from "../src/store/CoreStore";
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
  return { workspaceId, ownerCaller, deliveryId, documentId: DocumentId.make(invoice.id) };
});

const scheduleInvoice = Effect.gen(function* () {
  const { workspaceId, ownerCaller, contactId } = yield* setupWorkspaceAndContact();
  const templates = yield* Templates;
  const saved = yield* templates.save(ownerCaller, templateInput({ contact: contactId }));
  const templateId = yield* Schema.decodeUnknownEffect(TemplateId)(saved["id"]);
  const scheduled = yield* templates.schedule(
    ownerCaller,
    templateId,
    {
      every: { months: 1 },
      startOn: today,
      issueAs: "invoice",
      autoSend: true,
    },
    saved.revision,
  );
  const schedule = yield* Schema.decodeUnknownEffect(Schema.toType(ScheduleViewSchema))(
    scheduled.schedule,
  );
  if (schedule.nextOccurrence === null)
    return yield* Effect.die("Expected a first recurring occurrence");
  return { workspaceId, scheduleId: schedule.id, occurrence: schedule.nextOccurrence };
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
        const { workspaceId, scheduleId, occurrence } = yield* scheduleInvoice;
        return yield* recurringJob.run(workspaceId, scheduleId, occurrence);
      }),
    );
    expect(result.issue._tag).toBe("Issued");
    expect(result.send?._tag).toBe("Queued");
  });

  test("issuing advances the wake and a repeated send reuses the queued delivery", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const job = yield* scheduleInvoice;
        const { workspaceId, scheduleId, occurrence } = job;
        const wake = { ...job, revision: 1 };
        const before = yield* recurringJob.check(wake);
        const issued = yield* recurringJob.issue(workspaceId, scheduleId, occurrence);
        const after = yield* recurringJob.check(wake);
        const sent = yield* recurringJob.send(workspaceId, scheduleId, occurrence);
        const replay = yield* recurringJob.send(workspaceId, scheduleId, occurrence);
        return { before, issued, after, sent, replay };
      }),
    );
    expect(result.before).toEqual({ _tag: "Due" });
    expect(result.issued).toMatchObject({
      _tag: "Issued",
      replayed: false,
      run: { send: "pending" },
    });
    expect(result.after).toEqual({ _tag: "Superseded" });
    if (result.sent._tag !== "Queued") throw new Error("Expected a queued delivery");
    expect(result.sent.replayed).toBe(false);
    expect(result.replay).toEqual({ ...result.sent, replayed: true });
  });

  test("reconciliation recovers an interrupted send only after the age threshold", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const job = yield* scheduleInvoice;
        const { workspaceId, scheduleId, occurrence } = job;
        const issued = yield* recurringJob.issue(workspaceId, scheduleId, occurrence);
        if (issued._tag !== "Issued" || issued.run.documentId === null)
          return yield* Effect.die("Expected an issued document");
        const fresh = yield* recurringJob.reconcilePendingSends(60000);
        yield* TestClock.setTime(TEST_TIME + 60001);
        const stale = yield* recurringJob.reconcilePendingSends(60000);
        const remaining = yield* recurringJob.reconcilePendingSends(60000);
        const repo = yield* DeliveriesRepo;
        const deliveries = yield* repo.byDocument(workspaceId, issued.run.documentId);
        return { job, fresh, stale, remaining, deliveries };
      }),
    );
    expect(result.fresh).toEqual([]);
    expect(result.stale).toEqual([result.job]);
    expect(result.remaining).toEqual([]);
    expect(result.deliveries).toHaveLength(1);
    expect(result.deliveries[0]?.status).toBe("queued");
  });

  test("a missed occurrence pauses once and invalidates its wake", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const job = yield* scheduleInvoice;
        const { workspaceId, scheduleId, occurrence } = job;
        const current = yield* recurringJob.pauseMissed(workspaceId, scheduleId, occurrence);
        yield* TestClock.setTime(Date.parse("2026-04-23T10:00:00Z"));
        const missed = yield* recurringJob.pauseMissed(workspaceId, scheduleId, occurrence);
        const replay = yield* recurringJob.pauseMissed(workspaceId, scheduleId, occurrence);
        const wake = yield* recurringJob.check({ ...job, revision: 1 });
        return { current, missed, replay, wake };
      }),
    );
    expect(result.current).toEqual({ _tag: "Skipped", reason: "not_missed" });
    expect(result.missed).toMatchObject({
      _tag: "Paused",
      reason: "schedule.missed_occurrences",
      run: { documentId: null, outcome: "skipped_missed" },
    });
    expect(result.replay).toEqual({ _tag: "Skipped", reason: "paused" });
    expect(result.wake).toEqual({ _tag: "Superseded" });
  });

  for (const failure of [
    Conflict.make({ reason: "revision_changed", currentRevision: 2 }),
    Forbidden.make({ action: "document.send" }),
    NotFound.make({ entity: "Schedule", id: "01960000-0000-7000-8000-000000000003" }),
    Invalid.make({ issues: [{ path: ["contact"], code: "document.buyer_vat_id_required" }] }),
    Unavailable.make({ dependency: "database" }),
  ]) {
    test(`recurring job entry points preserve ${failure._tag} from the issuance service`, async () => {
      const result = await runWithCore(
        Effect.gen(function* () {
          const service = yield* RecurringIssuance;
          const workspaceId = WorkspaceId.make("01960000-0000-7000-8000-000000000002");
          const scheduleId = ScheduleId.make("01960000-0000-7000-8000-000000000003");
          const fail = () => Effect.fail(failure);
          return yield* Effect.gen(function* () {
            return {
              issue: yield* Effect.flip(recurringJob.issue(workspaceId, scheduleId, today)),
              pause: yield* Effect.flip(recurringJob.pauseMissed(workspaceId, scheduleId, today)),
              send: yield* Effect.flip(recurringJob.send(workspaceId, scheduleId, today)),
              run: yield* Effect.flip(recurringJob.run(workspaceId, scheduleId, today)),
              check: yield* Effect.flip(
                recurringJob.check({ workspaceId, scheduleId, occurrence: today, revision: 1 }),
              ),
              pending: yield* Effect.flip(recurringJob.reconcilePendingSends(60000)),
            };
          }).pipe(
            Effect.provideService(RecurringIssuance, {
              ...service,
              issue: fail,
              pauseMissed: fail,
              send: fail,
              run: fail,
              check: fail,
              pendingSends: fail,
            }),
          );
        }),
      );
      expect(result).toEqual({
        issue: failure,
        pause: failure,
        send: failure,
        run: failure,
        check: failure,
        pending: failure,
      });
    });
  }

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

  test("streamed export files match the report tables and include the issued invoice", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, documentId, ownerCaller } = yield* queueInvoice;
        const store = yield* CoreStore;
        const reports = yield* Reports;
        const job = yield* reports.startExport(ownerCaller);
        const tables = yield* exportJob.reportingTables(workspaceId, "cs");
        const files = yield* exportJob.reportingFiles(workspaceId, "cs", (_table, read) =>
          Stream.fromEffect(store.transaction(read())),
        );
        const expected = yield* Effect.forEach(
          tables,
          (file) => file.bytes.pipe(Stream.decodeText(), Stream.mkString),
          { concurrency: 1 },
        );
        const actual = yield* Effect.forEach(
          files,
          (file) => file.bytes.pipe(Stream.decodeText(), Stream.mkString),
          { concurrency: 1 },
        );
        const pdf = yield* exportJob.documentPdf(workspaceId, job.id, documentId);
        const bytes = yield* Stream.runCollect(pdf.bytes);
        return {
          documentId,
          names: EffectArray.map(files, (file) => file.name),
          expected,
          actual,
          contentType: pdf.contentType,
          bytes,
        };
      }),
    );
    expect(result.names).toEqual([
      "reports/issued-documents.csv",
      "reports/payments.csv",
      "reports/complete-expenses.csv",
    ]);
    expect(result.actual).toEqual(result.expected);
    expect(result.actual[0]).toContain(result.documentId);
    expect(result.contentType).toBe("application/pdf");
    expect(result.bytes[0]?.byteLength).toBeGreaterThan(0);
  });

  test("a failed export stays failed even if a late finish arrives", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, ownerCaller } = yield* setupWorkspaceAndContact();
        const reports = yield* Reports;
        const job = yield* reports.startExport(ownerCaller);
        const failed = yield* exportJob.fail(workspaceId, job.id);
        const late = yield* exportJob.finish(workspaceId, job.id, 1024);
        return { id: job.id, failed, late };
      }),
    );
    expect(result.failed).toMatchObject({ id: result.id, status: "failed" });
    expect(result.late).toEqual(result.failed);
  });

  test("export status updates distinguish missing exports from unavailable storage", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId } = yield* setupWorkspaceAndContact();
        const id = ExportId.make("01960000-0000-7000-8000-000000000005");
        const service = yield* ExportJobs;
        const down = () => Effect.fail(StoreUnavailable.make({}));
        const updates = Effect.gen(function* () {
          return {
            finish: yield* Effect.flip(exportJob.finish(workspaceId, id, 1024)),
            fail: yield* Effect.flip(exportJob.fail(workspaceId, id)),
          };
        });
        const missing = yield* updates;
        const unavailable = yield* Effect.gen(function* () {
          return {
            ...(yield* updates),
            tables: yield* Effect.flip(exportJob.reportingTables(workspaceId, "cs")),
          };
        }).pipe(
          Effect.provideService(ExportJobs, {
            ...service,
            finish: down,
            fail: down,
            reportingTables: down,
          }),
        );
        return { id, missing, unavailable };
      }),
    );
    const missing = NotFound.make({ entity: "Export", id: result.id });
    const outage = StoreUnavailable.make({});
    expect(result.missing).toEqual({ finish: missing, fail: missing });
    expect(result.unavailable).toEqual({ finish: outage, fail: outage, tables: outage });
  });

  test("the PDF export step preserves missing documents, authorization and dependency failures", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, ownerCaller } = yield* setupWorkspaceAndContact();
        const reports = yield* Reports;
        const job = yield* reports.startExport(ownerCaller);
        const id = DocumentId.make("01960000-0000-7000-8000-000000000006");
        const docs = yield* Documents;
        const read = Effect.flip(exportJob.documentPdf(workspaceId, job.id, id));
        const refused = (failure: Forbidden | Unavailable) =>
          read.pipe(Effect.provideService(Documents, { ...docs, pdf: () => Effect.fail(failure) }));
        return {
          id,
          missing: yield* read,
          denied: yield* refused(Forbidden.make({ action: "document.pdf" })),
          outage: yield* refused(Unavailable.make({ dependency: "database" })),
        };
      }),
    );
    expect(result.missing).toEqual(NotFound.make({ entity: "Document", id: result.id }));
    expect(result.denied).toEqual(Forbidden.make({ action: "document.pdf" }));
    expect(result.outage).toEqual(Unavailable.make({ dependency: "database" }));
  });

  test("invitation jobs propagate failed reads and writes without expiring the invitation", async () => {
    const result = await runWithCore(
      Effect.gen(function* () {
        const { workspaceId, ownerCaller } = yield* setupWorkspaceAndContact();
        const ws = yield* Workspaces;
        const inv = yield* ws.invite(ownerCaller, "new@acme.cz", "member");
        const repo = yield* WorkspacesRepo;
        const outage = () => Effect.fail(StoreUnavailable.make({}));
        const missing = NotFound.make({ entity: "Invitation", id: inv.id });
        const read = yield* invitationJob
          .getPending(workspaceId, inv.id, "2026-04-15T10:00:00.000Z")
          .pipe(
            Effect.provideService(WorkspacesRepo, { ...repo, getInvitation: outage }),
            Effect.flip,
          );
        const expire = (failure: StoreUnavailable | NotFound) =>
          invitationJob.expirePending(workspaceId, inv.id, "2026-05-01T00:00:00.000Z").pipe(
            Effect.provideService(WorkspacesRepo, {
              ...repo,
              updateInvitation: () => Effect.fail(failure),
            }),
            Effect.flip,
          );
        const write = yield* expire(StoreUnavailable.make({}));
        const lost = yield* expire(missing);
        const row = yield* repo.getInvitation(workspaceId, inv.id);
        return { read, write, lost, missing, status: row.status };
      }),
    );
    expect(result.read).toEqual(StoreUnavailable.make({}));
    expect(result.write).toEqual(StoreUnavailable.make({}));
    expect(result.lost).toEqual(result.missing);
    expect(result.status).toBe("pending");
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
          id: inv.id,
          pendingNow,
          afterExpiry: yield* invitationJob.getPending(
            workspaceId,
            inv.id,
            "2026-05-01T00:00:00.000Z",
          ),
          repeated: yield* invitationJob.expirePending(
            workspaceId,
            inv.id,
            "2026-05-01T00:00:00.000Z",
          ),
          expiredEarly,
          expiredLater,
          statusAfter: rowAfter.status,
        };
      }),
    );

    expect(out.pendingNow).toMatchObject({ id: out.id, email: "new@acme.cz", status: "pending" });
    expect(out.afterExpiry).toBeNull();
    expect(out.repeated).toBe(false);
    expect(out.expiredEarly).toBe(false);
    expect(out.expiredLater).toBe(true);
    expect(out.statusAfter).toBe("expired");
  });
});
