/**
 * `WebhooksRepo`: the Workspace-scoped `workspace_webhooks` and `workspace_webhook_deliveries`
 * tables (ADR-0011, ADR-0016) and their in-memory twin. Signing secrets are stored only as
 * ciphertext (WebhookSecretCipher). Every operation is scoped to a Workspace (rule S7).
 */
import type {
  AlertEventId,
  WebhookDeliveryId,
  WebhookId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type { StoreUnavailable } from "../../store/CoreStore";

export interface WebhookRecord {
  readonly id: WebhookId;
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly url: string;
  readonly secretCiphertext: string;
  readonly previousSecretCiphertext: string | null;
  readonly previousSecretExpiresAt: string | null;
  /** Strings, not `AlertTopic`: a row written by a newer build still loads. */
  readonly topics: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly lastDeliveredAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Terminal outcome recorded in the 30-day delivery log (ADR-0016 §3.2). */
export type WebhookDeliveryLogStatus = "delivered" | "failed" | "rejected";

export interface WebhookDeliveryRecord {
  readonly id: WebhookDeliveryId;
  readonly workspaceId: WorkspaceId;
  readonly webhookId: WebhookId;
  readonly alertEventId: AlertEventId | null;
  readonly eventId: string;
  readonly topic: string;
  readonly status: WebhookDeliveryLogStatus;
  readonly httpStatus: number | null;
  readonly attempt: number;
  readonly durationMs: number | null;
  readonly payloadJson: unknown;
  readonly error: string | null;
  readonly redeliveredFromId: WebhookDeliveryId | null;
  readonly deliveredAt: string | null;
  readonly createdAt: string;
}

export interface WebhookDeliveryPageQuery {
  readonly limit: number;
  /** `[createdAt, id]` of the last row of the previous page (newest first). */
  readonly after: readonly [string, string] | null;
}

export interface WebhookRotateSecretInput {
  readonly workspaceId: WorkspaceId;
  readonly id: WebhookId;
  readonly secretCiphertext: string;
  readonly previousSecretCiphertext: string | null;
  readonly previousSecretExpiresAt: string | null;
  readonly updatedAt: string;
}

/** Outcome of one delivery: success clears `lastError`, failure keeps `lastDeliveredAt`. */
export type WebhookDeliveryResult =
  | { readonly _tag: "Delivered"; readonly at: string }
  | { readonly _tag: "Failed"; readonly at: string; readonly error: string };

type Fail = StoreUnavailable;

export class WebhooksRepo extends Context.Service<
  WebhooksRepo,
  {
    /** Webhooks of the Workspace, oldest first. */
    readonly list: (workspaceId: WorkspaceId) => Effect.Effect<ReadonlyArray<WebhookRecord>, Fail>;
    readonly find: (
      workspaceId: WorkspaceId,
      id: WebhookId,
    ) => Effect.Effect<Option.Option<WebhookRecord>, Fail>;
    readonly insert: (row: WebhookRecord) => Effect.Effect<WebhookRecord, Fail>;
    /** Stores name, url, topics, enabled and updatedAt of `row`; `None` when it is gone. */
    readonly update: (row: WebhookRecord) => Effect.Effect<Option.Option<WebhookRecord>, Fail>;
    /** `false` when the row did not exist in that Workspace. */
    readonly remove: (workspaceId: WorkspaceId, id: WebhookId) => Effect.Effect<boolean, Fail>;
    /** Enabled webhooks of the Workspace subscribed to `topic`, oldest first. */
    readonly enabledForTopic: (
      workspaceId: WorkspaceId,
      topic: string,
    ) => Effect.Effect<ReadonlyArray<WebhookRecord>, Fail>;
    /** Sets `last_delivered_at`/`last_error`; a no-op when the row is gone. */
    readonly recordResult: (
      workspaceId: WorkspaceId,
      id: WebhookId,
      result: WebhookDeliveryResult,
    ) => Effect.Effect<void, Fail>;
    /** Rotates `secretCiphertext` and sets/clears the previous secret grace pair. */
    readonly rotateSecret: (
      input: WebhookRotateSecretInput,
    ) => Effect.Effect<Option.Option<WebhookRecord>, Fail>;
    /** Clears `previousSecretCiphertext` and `previousSecretExpiresAt` immediately. */
    readonly expirePreviousSecret: (
      workspaceId: WorkspaceId,
      id: WebhookId,
      updatedAt: string,
    ) => Effect.Effect<Option.Option<WebhookRecord>, Fail>;
    /** Inserts one 30-day delivery log entry for a Workspace webhook. */
    readonly insertDelivery: (
      row: WebhookDeliveryRecord,
    ) => Effect.Effect<WebhookDeliveryRecord, Fail>;
    /** Delivery history of one webhook, newest first, keyset-paged after `page.after`. */
    readonly listDeliveries: (
      workspaceId: WorkspaceId,
      webhookId: WebhookId,
      page: WebhookDeliveryPageQuery,
    ) => Effect.Effect<ReadonlyArray<WebhookDeliveryRecord>, Fail>;
    /** One delivery log entry scoped to `(workspaceId, webhookId)`. */
    readonly findDelivery: (
      workspaceId: WorkspaceId,
      webhookId: WebhookId,
      deliveryId: WebhookDeliveryId,
    ) => Effect.Effect<Option.Option<WebhookDeliveryRecord>, Fail>;
  }
>()("@kvitbit/core/modules/notifications/webhooks-repo/WebhooksRepo") {}

const oldestFirst = (a: WebhookRecord, b: WebhookRecord) => {
  if (a.createdAt < b.createdAt) return -1;
  if (a.createdAt > b.createdAt) return 1;
  return a.id < b.id ? -1 : 1;
};

/** Compares two delivery rows newest first (`createdAt DESC, id DESC`). */
export const compareDeliveriesNewestFirst = (pair: {
  readonly a: { readonly createdAt: string; readonly id: string };
  readonly b: { readonly createdAt: string; readonly id: string };
}): -1 | 0 | 1 => {
  if (pair.a.createdAt !== pair.b.createdAt) {
    return pair.a.createdAt > pair.b.createdAt ? -1 : 1;
  }
  if (pair.a.id === pair.b.id) return 0;
  return pair.a.id > pair.b.id ? -1 : 1;
};

/** Whether `row` falls strictly after keyset cursor `[createdAt, id]` in newest-first order. */
export const isAfterDeliveryCursor = (input: {
  readonly row: { readonly createdAt: string; readonly id: string };
  readonly after: readonly [string, string] | null;
}): boolean =>
  input.after === null ||
  input.row.createdAt < input.after[0] ||
  (input.row.createdAt === input.after[0] && input.row.id < input.after[1]);

type Rows = ReadonlyMap<WebhookId, WebhookRecord>;
type DeliveryRows = ReadonlyMap<WebhookDeliveryId, WebhookDeliveryRecord>;

/** In-memory `WebhooksRepo` (tests). */
export const WebhooksRepoMemory: Layer.Layer<WebhooksRepo> = Effect.all(
  {
    rows: Ref.make<Rows>(new Map()),
    deliveries: Ref.make<DeliveryRows>(new Map()),
  },
  { concurrency: 1 },
).pipe(
  Effect.map(({ rows, deliveries }) =>
    WebhooksRepo.of({
      list: Effect.fn("WebhooksRepo.list")((workspaceId) =>
        rows.pipe(
          Ref.get,
          Effect.map((m) => inWorkspace(m, workspaceId)),
        ),
      ),
      find: Effect.fn("WebhooksRepo.find")((workspaceId, id) =>
        rows.pipe(
          Ref.get,
          Effect.map((m) => findIn(m, workspaceId, id)),
        ),
      ),
      insert: Effect.fn("WebhooksRepo.insert")((row) =>
        Ref.update(rows, (m) => insertRow(m, row)).pipe(Effect.as(row)),
      ),
      update: Effect.fn("WebhooksRepo.update")((row) => Ref.modify(rows, (m) => updateIn(m, row))),
      remove: Effect.fn("WebhooksRepo.remove")(function* (workspaceId, id) {
        const removed = yield* Ref.modify(rows, (m) => removeIn(m, workspaceId, id));
        if (removed) yield* Ref.update(deliveries, (d) => dropDeliveriesOf(d, workspaceId, id));
        return removed;
      }),
      enabledForTopic: Effect.fn("WebhooksRepo.enabledForTopic")((workspaceId, topic) =>
        rows.pipe(
          Ref.get,
          Effect.map((m) => subscribed(inWorkspace(m, workspaceId), topic)),
        ),
      ),
      recordResult: Effect.fn("WebhooksRepo.recordResult")((workspaceId, id, result) =>
        Ref.update(rows, (m) => recordIn(m, workspaceId, id, result)),
      ),
      rotateSecret: Effect.fn("WebhooksRepo.rotateSecret")((input) =>
        Ref.modify(rows, (m) => rotateIn(m, input)),
      ),
      expirePreviousSecret: Effect.fn("WebhooksRepo.expirePreviousSecret")(
        (workspaceId, id, updatedAt) =>
          Ref.modify(rows, (m) => expireIn(m, workspaceId, id, updatedAt)),
      ),
      insertDelivery: Effect.fn("WebhooksRepo.insertDelivery")((row) =>
        Ref.update(deliveries, (d) => insertDeliveryRow(d, row)).pipe(Effect.as(row)),
      ),
      listDeliveries: Effect.fn("WebhooksRepo.listDeliveries")((workspaceId, webhookId, page) =>
        deliveries.pipe(
          Ref.get,
          Effect.map((d) => deliveriesOf(d, workspaceId, webhookId, page)),
        ),
      ),
      findDelivery: Effect.fn("WebhooksRepo.findDelivery")((workspaceId, webhookId, deliveryId) =>
        deliveries.pipe(
          Ref.get,
          Effect.map((d) => findDeliveryIn(d, workspaceId, webhookId, deliveryId)),
        ),
      ),
    }),
  ),
  Layer.effect(WebhooksRepo),
);

function insertRow(m: Rows, row: WebhookRecord): Rows {
  return new Map(m).set(row.id, row);
}

function insertDeliveryRow(d: DeliveryRows, row: WebhookDeliveryRecord): DeliveryRows {
  return new Map(d).set(row.id, row);
}

function applyDeliveryResult(row: WebhookRecord, result: WebhookDeliveryResult): WebhookRecord {
  return result._tag === "Delivered"
    ? { ...row, lastDeliveredAt: result.at, lastError: null }
    : { ...row, lastError: result.error };
}

function inWorkspace(rows: Rows, workspaceId: WorkspaceId) {
  return EffectArray.filter([...rows.values()], (r) => r.workspaceId === workspaceId).sort(
    oldestFirst,
  );
}

function findIn(rows: Rows, workspaceId: WorkspaceId, id: WebhookId) {
  return Option.filter(Option.fromNullishOr(rows.get(id)), (r) => r.workspaceId === workspaceId);
}

function subscribed(rows: ReadonlyArray<WebhookRecord>, topic: string) {
  return EffectArray.filter(rows, (r) => r.enabled && r.topics.includes(topic));
}

function updateIn(m: Rows, row: WebhookRecord): [Option.Option<WebhookRecord>, Rows] {
  const existing = findIn(m, row.workspaceId, row.id);
  if (Option.isNone(existing)) return [Option.none(), m];
  const { name, url, topics, enabled, updatedAt } = row;
  const next: WebhookRecord = { ...existing.value, name, url, topics, enabled, updatedAt };
  return [Option.some(next), new Map(m).set(row.id, next)];
}

function removeIn(m: Rows, workspaceId: WorkspaceId, id: WebhookId): [boolean, Rows] {
  if (Option.isNone(findIn(m, workspaceId, id))) return [false, m];
  const next = new Map(m);
  next.delete(id);
  return [true, next];
}

function dropDeliveriesOf(
  d: DeliveryRows,
  workspaceId: WorkspaceId,
  webhookId: WebhookId,
): DeliveryRows {
  const next = new Map(d);
  for (const [id, row] of d) {
    if (row.workspaceId === workspaceId && row.webhookId === webhookId) next.delete(id);
  }
  return next;
}

function recordIn(
  m: Rows,
  workspaceId: WorkspaceId,
  id: WebhookId,
  result: WebhookDeliveryResult,
): Rows {
  const row = findIn(m, workspaceId, id);
  return Option.isNone(row) ? m : new Map(m).set(id, applyDeliveryResult(row.value, result));
}

function rotateIn(m: Rows, input: WebhookRotateSecretInput): [Option.Option<WebhookRecord>, Rows] {
  const existing = findIn(m, input.workspaceId, input.id);
  if (Option.isNone(existing)) return [Option.none(), m];
  const next: WebhookRecord = {
    ...existing.value,
    secretCiphertext: input.secretCiphertext,
    previousSecretCiphertext: input.previousSecretCiphertext,
    previousSecretExpiresAt: input.previousSecretExpiresAt,
    updatedAt: input.updatedAt,
  };
  return [Option.some(next), new Map(m).set(input.id, next)];
}

function expireIn(
  m: Rows,
  workspaceId: WorkspaceId,
  id: WebhookId,
  updatedAt: string,
): [Option.Option<WebhookRecord>, Rows] {
  const existing = findIn(m, workspaceId, id);
  if (Option.isNone(existing)) return [Option.none(), m];
  const next: WebhookRecord = {
    ...existing.value,
    previousSecretCiphertext: null,
    previousSecretExpiresAt: null,
    updatedAt,
  };
  return [Option.some(next), new Map(m).set(id, next)];
}

function deliveriesOf(
  d: DeliveryRows,
  workspaceId: WorkspaceId,
  webhookId: WebhookId,
  page: WebhookDeliveryPageQuery,
): ReadonlyArray<WebhookDeliveryRecord> {
  return EffectArray.take(
    EffectArray.filter(
      [...d.values()],
      (r) =>
        r.workspaceId === workspaceId &&
        r.webhookId === webhookId &&
        isAfterDeliveryCursor({ row: r, after: page.after }),
    ).sort((a, b) => compareDeliveriesNewestFirst({ a, b })),
    page.limit,
  );
}

function findDeliveryIn(
  d: DeliveryRows,
  workspaceId: WorkspaceId,
  webhookId: WebhookId,
  deliveryId: WebhookDeliveryId,
) {
  return Option.filter(
    Option.fromNullishOr(d.get(deliveryId)),
    (r) => r.workspaceId === workspaceId && r.webhookId === webhookId,
  );
}
