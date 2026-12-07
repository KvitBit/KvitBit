import { expect, test } from "bun:test";
import { escapeHtml } from "@kvitbit/adapters/templates/email";
import { DeliveryJobs, ShareLinkKeys } from "@kvitbit/core";
import { shareLinkKeysTest } from "@kvitbit/core/testing";
import {
  Caller,
  ContactId,
  Contacts,
  CurrencyCode,
  DeliveryId,
  Documents,
  IsoDate,
  PublicShareLinks,
  ShareToken,
  UserId,
  VisitorHash,
  WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import { EmailNotAccepted, EmailSender, type OutboundEmail } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as DurableClock from "effect/workflow/DurableClock";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { PgliteTestDatabase } from "../../src/persistence";
import {
  DEFAULT_DELIVERY_RETRY_SCHEDULE,
  DisabledPushPortsForTests,
  DisabledWebhookPortsForTests,
  DocumentDeliveryWorkflow,
  makeWorkflowHandlersLayer,
} from "../../src/runtime/workflows";
import { DeliveryEmailRendererLive } from "../../src/wiring/delivery-email";
import { DeliveryJobsLive } from "../../src/wiring/workflows";
import { runSqlCore } from "../persistence/conformance/sqlCore";

test.each([
  {
    succeeds: true,
    expired: false,
    expectedAttempts: 2,
    terminal: "sent",
    purpose: "reminder" as const,
  },
  {
    succeeds: false,
    expired: false,
    expectedAttempts: 3,
    terminal: "failed",
    purpose: "document" as const,
  },
  {
    succeeds: false,
    expired: true,
    expectedAttempts: 0,
    terminal: "failed",
    purpose: "document" as const,
  },
])(
  "delivery persists $terminal after $expectedAttempts attempts",
  async ({ succeeds, expired, expectedAttempts, terminal, purpose }) => {
    const user = {
      userId: UserId.make("01950000-0000-7000-8000-000000000001"),
      name: "Owner",
      email: "owner@example.test",
    };
    const attemptedKeys: string[] = [];
    const messages: OutboundEmail[] = [];
    const workflow = makeWorkflowHandlersLayer({ deliveryRetrySchedule: Schedule.recurs(2) }).pipe(
      Layer.provide([DisabledPushPortsForTests, DisabledWebhookPortsForTests]),
      Layer.provideMerge(WorkflowEngine.layerMemory),
    );
    const email = EmailSender.of({
      send: (message, { idempotencyKey }) =>
        Effect.suspend(() => {
          attemptedKeys.push(idempotencyKey);
          messages.push(message);
          return succeeds && attemptedKeys.length === 2
            ? Effect.succeed({ provider: "fixture", providerMessageId: "sent" })
            : Effect.fail(EmailNotAccepted.make({}));
        }),
    });
    const exit = await runSqlCore({
      effect: Effect.gen(function* () {
        const workspaces = yield* Workspaces;
        const contacts = yield* Contacts;
        const documents = yield* Documents;
        const caller = yield* workspaces.create(
          Caller.account({ ...user, channel: "web", locale: "cs" }),
          { name: "Delivery fixture" },
        );
        const contact = yield* contacts.save(caller, { name: "Buyer", roles: ["customer"] });
        const contactId = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
        const doc = yield* documents.issue(caller, {
          input: {
            kind: "invoice",
            contact: contactId,
            issuedOn: IsoDate.make("2026-11-23"),
            currency: CurrencyCode.make("CZK"),
            due: { inDays: 14 },
            paymentMethod: "cash",
            lines: [
              {
                description: "Fixture",
                quantity: BigDecimal.fromBigInt(1n),
                unitPrice: BigDecimal.fromBigInt(50n),
              },
            ],
          },
        });
        const current = yield* workspaces.current(caller);
        yield* workspaces.updateSettings(
          caller,
          {
            emailTexts: {
              [purpose]: { en: { subject: "Custom subject", body: "Ordinary custom copy" } },
            },
          },
          current.revision,
        );
        const share = yield* PublicShareLinks;
        yield* TestClock.setTime(Date.UTC(2026, 11, 10, 9));
        const { deliveryId: id } = yield* documents.send(caller, doc.id, {
          language: "en",
          purpose,
          to: ["buyer@example.test"],
        });
        const sentDocument = yield* documents.get(caller, doc.id);
        const url = sentDocument.share?.url;
        if (url === undefined) return yield* Effect.die("Sending should create a share link");
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql`SELECT subject, body, email_link_snapshot, render_model
          FROM deliveries WHERE id = ${id}`;
        expect(JSON.stringify(rows)).not.toContain(url);
        const token = ShareToken.make(Str.split("/")(new URL(url).pathname).at(-1) ?? "");
        const visitor = Caller.shareLinkVisitor({
          token,
          visitor: VisitorHash.make("fixture"),
          locale: "en",
        });
        yield* share.open(visitor);
        yield* share.revoke(caller, doc.id);
        const revoked = yield* Effect.flip(share.open(visitor));
        expect(revoked).toMatchObject({ _tag: "NotFound" });
        if (expired) {
          // A recovered intent keeps its original time budget even without a live execution.
          yield* sql`UPDATE deliveries SET workflow_started_at = '2020-01-01T00:00:00Z'
                WHERE workspace_id = ${caller.workspaceId} AND id = ${id}`;
        }
        const outcome = yield* DocumentDeliveryWorkflow.execute({
          workspaceId: caller.workspaceId,
          deliveryId: id,
        }).pipe(
          Effect.provide([workflow, DeliveryEmailRendererLive]),
          Effect.provideService(EmailSender, email),
          Effect.provideService(ShareLinkKeys, shareLinkKeysTest(2)),
        );
        const first = Arr.head(messages);
        for (const message of messages) {
          expect(message).toEqual(Option.getOrThrow(first));
          expect(message.subject).toBe("Custom subject");
          expect(message.html).toContain(`href="${url}"`);
          expect(message.html).toContain("Ordinary custom copy");
          expect(message.text).toContain(url);
          expect(message.text).toContain("Ordinary custom copy");
          expect(message.text).toContain(purpose === "reminder" ? "Amount overdue" : "Total due");
          const layoutText = purpose === "reminder" ? "3 days overdue" : "View invoice";
          expect(message.text).toContain(layoutText);
          expect(message.html).toContain(escapeHtml(layoutText));
        }
        const updated = yield* documents.get(caller, doc.id);
        return {
          id,
          outcome,
          status: Option.getOrUndefined(
            Arr.findFirst(updated.deliveries, (entry) => entry.id === id),
          )?.status,
        };
      }),
      options: { users: [user] },
    });
    expect(exit).toMatchObject({
      _tag: "Success",
      value: { outcome: terminal, status: terminal },
    });
    expect(attemptedKeys).toHaveLength(expectedAttempts);
    expect(new Set(attemptedKeys).size).toBe(expired ? 0 : 1);
  },
  30_000,
);

test("reconciliation tracks active retries even when older workflow history was pruned", async () => {
  const workspaceId = WorkspaceId.make("01950000-0000-7000-8000-000000000001");
  const deliveryId = DeliveryId.make("01950000-0000-7000-8000-000000000002");
  const prunedDeliveryId = DeliveryId.make("01950000-0000-7000-8000-000000000003");
  const contactId = "01950000-0000-7000-8000-000000000004";
  const documentId = "01950000-0000-7000-8000-000000000005";
  const launched: number[] = [];
  const workflows = DocumentDeliveryWorkflow.toLayer(({ attempt = 0 }) =>
    Effect.gen(function* () {
      launched.push(attempt);
      if (attempt === 0) return yield* Effect.die(new Error("synthetic completed worker failure"));
      yield* DurableClock.sleep({ name: "recovery-backoff", duration: "1 hour" });
      return "sent" as const;
    }),
  ).pipe(Layer.provideMerge(WorkflowEngine.layerMemory));
  await Effect.runPromise(
    Effect.gen(function* () {
      const jobs = yield* DeliveryJobs;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO workspaces (id, slug, name) VALUES (${workspaceId}, 'fixture', 'Fixture')`;
      yield* sql`INSERT INTO contacts (id, workspace_id, name) VALUES (${contactId}, ${workspaceId}, 'Fixture')`;
      yield* sql`INSERT INTO documents (id, workspace_id, kind, contact_id, currency, language, payment_method)
        VALUES (${documentId}, ${workspaceId}, 'invoice', ${contactId}, 'CZK', 'cs', 'bank_transfer')`;
      yield* sql`INSERT INTO deliveries (id, workspace_id, document_id, document_revision, sequence,
          status, purpose, recipients, language, subject, render_model, workflow_attempt)
        VALUES (${deliveryId}, ${workspaceId}, ${documentId}, 1, 1, 'sending', 'document',
          '{buyer@example.test}', 'cs', 'Fixture', '{}', 0),
          (${prunedDeliveryId}, ${workspaceId}, ${documentId}, 1, 2, 'sending', 'document',
          '{buyer@example.test}', 'cs', 'Fixture', '{}', 4)`;

      const awaitResult = (id: DeliveryId, attempt: number) =>
        Effect.gen(function* () {
          const executionId = yield* DocumentDeliveryWorkflow.executionId({
            workspaceId,
            deliveryId: id,
            attempt,
          });
          for (let wait = 0; wait < 100; wait++) {
            const result = yield* DocumentDeliveryWorkflow.poll(executionId);
            if (Option.isSome(result)) return result.value;
            yield* Effect.promise(() => Bun.sleep(10));
          }
          return yield* Effect.die(new Error("The workflow did not publish its result"));
        });

      yield* jobs.start(workspaceId, deliveryId);
      expect((yield* awaitResult(deliveryId, 0))._tag).toBe("Complete");
      yield* Effect.all(
        [jobs.start(workspaceId, deliveryId), jobs.start(workspaceId, deliveryId)],
        { concurrency: 2 },
      );
      expect((yield* awaitResult(deliveryId, 1))._tag).toBe("Suspended");
      yield* jobs.start(workspaceId, prunedDeliveryId);
      expect((yield* awaitResult(prunedDeliveryId, 4))._tag).toBe("Suspended");
      yield* TestClock.adjust("3 minutes");
      yield* jobs.start(workspaceId, deliveryId);
      yield* jobs.start(workspaceId, prunedDeliveryId);
      yield* Effect.promise(() => Bun.sleep(50));
    }).pipe(
      Effect.provide(
        DeliveryJobsLive.pipe(
          Layer.provideMerge(workflows),
          Layer.provideMerge(TestClock.layer()),
          Layer.provideMerge(PgliteTestDatabase),
        ),
      ),
    ),
  );
  expect(launched).toEqual([0, 1, 4]);
}, 30_000);

test("the default delivery retry policy caps spacing and total elapsed time", async () => {
  const waits = await Effect.runPromise(
    Effect.gen(function* () {
      const schedule = yield* Schedule.toStep(DEFAULT_DELIVERY_RETRY_SCHEDULE);
      const delays: number[] = [];
      let elapsed = 0;
      const nextStep = (time: number) =>
        schedule(time, undefined).pipe(Effect.catchIf(Cause.isDone, () => Effect.succeed(null)));
      let next = yield* nextStep(elapsed);
      while (next !== null) {
        const delay = Duration.toMillis(next[1]);
        delays.push(delay);
        elapsed += delay;
        next = yield* nextStep(elapsed);
      }
      return delays;
    }),
  );
  expect(waits[0]).toBe(30_000);
  expect(waits[1]).toBe(60_000);
  expect(Math.max(...waits)).toBe(3_600_000);
  const total = Arr.reduce(waits, 0, (sum, delay) => sum + delay);
  expect(total).toBeLessThanOrEqual(86_400_000);
  expect(total).toBeGreaterThan(86_400_000 - 3_600_000);
});
