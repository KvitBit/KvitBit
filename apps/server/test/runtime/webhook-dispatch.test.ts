import { expect, test } from "bun:test";
import { DEV_WEBHOOK_SECRET_KEY, layerWebhookSecretCipher } from "@kvitbit/adapters/webhook";
import { CoreStore, NotificationsRepo, WebhooksRepo } from "@kvitbit/core";
import { AlertEventId, Caller, UserId, WebhookId, Workspaces } from "@kvitbit/domain/contract";
import {
  type OutboundWebhook,
  WebhookNotAccepted,
  WebhookRejected,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schedule from "effect/Schedule";
import * as Str from "effect/String";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { AlertFanoutWorkflow, makeWorkflowHandlersLayer } from "../../src/runtime/workflows";
import { runSqlCore } from "../persistence/conformance/sqlCore";
import { DisabledPushPortsForTests } from "./disabledPorts";

const owner = {
  userId: UserId.make("01950000-0000-7000-8000-000000000001"),
  name: "Owner",
  email: "owner@example.test",
};
const EVENT = AlertEventId.make("01950000-0000-7000-8000-0000000000e1");
const FLAKY = WebhookId.make("01950000-0000-7000-8000-0000000000b1");
const PRIVATE = WebhookId.make("01950000-0000-7000-8000-0000000000b2");
const OTHER_TOPIC = WebhookId.make("01950000-0000-7000-8000-0000000000b3");
const CORRUPT = WebhookId.make("01950000-0000-7000-8000-0000000000b4");

const hook = (id: WebhookId, url: string, topics: ReadonlyArray<string>, secret: string) => ({
  id,
  name: id,
  url,
  secretCiphertext: secret,
  previousSecretCiphertext: null,
  previousSecretExpiresAt: null,
  topics,
  enabled: true,
  lastDeliveredAt: null,
  lastError: null,
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
});

test("AlertFanout POSTs to matching webhooks; not-accepted retries, a refused address does not", async () => {
  const attempts: Array<OutboundWebhook> = [];
  const sender = WebhookSender.of({
    enabled: true,
    send: (message) =>
      Effect.suspend(
        (): Effect.Effect<{ readonly status: number }, WebhookRejected | WebhookNotAccepted> => {
          attempts.push(message);
          if (Str.includes("10.0.0.1")(message.url)) {
            return Effect.fail(WebhookRejected.make({ reason: "private address" }));
          }
          const flakyTries = Arr.filter(attempts, (m) => m.url === message.url).length;
          return flakyTries === 1
            ? Effect.fail(WebhookNotAccepted.make({ status: 502 }))
            : Effect.succeed({ status: 200 });
        },
      ),
  });
  const ports = Layer.mergeAll(
    DisabledPushPortsForTests,
    Layer.succeed(WebhookSender, sender),
    layerWebhookSecretCipher(DEV_WEBHOOK_SECRET_KEY),
  );
  const workflow = makeWorkflowHandlersLayer({ deliveryRetrySchedule: Schedule.recurs(2) }).pipe(
    Layer.provideMerge(ports),
    Layer.provideMerge(WorkflowEngine.layerMemory),
  );
  const exit = await runSqlCore({
    effect: Effect.gen(function* () {
      const workspaces = yield* Workspaces;
      const { workspaceId } = yield* workspaces.create(
        Caller.account({ ...owner, channel: "web", locale: "cs" }),
        { name: "Webhook fixture" },
      );
      const cipher = yield* Effect.provide(WebhookSecretCipher, ports);
      const secret = yield* cipher.encrypt("whsec");
      const repo = yield* WebhooksRepo;
      yield* repo.insert({
        ...hook(FLAKY, "https://hooks.example.com/a", ["member.joined"], secret),
        workspaceId,
      });
      yield* repo.insert({
        ...hook(PRIVATE, "https://10.0.0.1/b", ["member.joined"], secret),
        workspaceId,
      });
      yield* repo.insert({
        ...hook(OTHER_TOPIC, "https://hooks.example.com/c", ["export.failed"], secret),
        workspaceId,
      });
      // Undecryptable secret: recorded as final, and the other webhooks still deliver.
      yield* repo.insert({
        ...hook(CORRUPT, "https://hooks.example.com/d", ["member.joined"], "not-a-ciphertext"),
        workspaceId,
      });
      const store = yield* CoreStore;
      const notifications = yield* NotificationsRepo;
      yield* store.transaction(
        notifications.insertEvent({
          id: EVENT,
          workspaceId,
          revision: 1,
          topic: "member.joined",
          severity: "info",
          actorUserId: null,
          params: { memberName: "Petr" },
          resourceType: null,
          resourceId: null,
          dedupeKey: "webhook-fixture",
          status: "pending",
          workflowAttempt: 0,
          updatedAt: "2026-11-20T10:00:00.000Z",
          createdAt: "2026-11-20T10:00:00.000Z",
        }),
      );
      const status = yield* AlertFanoutWorkflow.execute({ workspaceId, alertEventId: EVENT }).pipe(
        Effect.provide(workflow),
      );
      const rows = yield* repo.list(workspaceId);
      return { status, rows };
    }),
    options: { users: [owner] },
  });
  expect(exit._tag).toBe("Success");
  if (exit._tag !== "Success") return;
  const { status, rows } = exit.value;
  expect(status).toBe("fanned_out");
  const urls = Arr.map(attempts, (m) => m.url);
  // Deliveries run concurrently, so only the multiset of POSTs is fixed.
  expect(Arr.sort(urls, Order.String)).toEqual([
    "https://10.0.0.1/b",
    "https://hooks.example.com/a",
    "https://hooks.example.com/a",
  ]);
  expect(Arr.every(attempts, (m) => m.secret === "whsec" && m.eventId === EVENT)).toBe(true);
  const byId = (id: WebhookId) => Option.getOrThrow(Arr.findFirst(rows, (r) => r.id === id));
  expect(byId(FLAKY)).toMatchObject({ lastError: null });
  expect(byId(FLAKY).lastDeliveredAt).not.toBeNull();
  expect(byId(PRIVATE)).toMatchObject({
    lastDeliveredAt: null,
    lastError: "rejected: private address",
  });
  expect(byId(CORRUPT)).toMatchObject({
    lastDeliveredAt: null,
    lastError: "rejected: secret_unreadable",
  });
  expect(byId(OTHER_TOPIC)).toMatchObject({ lastDeliveredAt: null, lastError: null });
}, 30_000);
