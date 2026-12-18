/**
 * `WebhooksRepo`: the Workspace-scoped `workspace_webhooks` table (ADR-0011) and its in-memory
 * twin. The signing secret is stored only as ciphertext (WebhookSecretCipher). Every operation
 * is scoped to a Workspace (rule S7).
 */
import type { WebhookId, WorkspaceId } from "@kvitbit/domain/contract";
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
  /** Strings, not `AlertTopic`: a row written by a newer build still loads. */
  readonly topics: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly lastDeliveredAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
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
  }
>()("@kvitbit/core/modules/notifications/webhooks-repo/WebhooksRepo") {}

const oldestFirst = (a: WebhookRecord, b: WebhookRecord) => {
  if (a.createdAt < b.createdAt) return -1;
  if (a.createdAt > b.createdAt) return 1;
  return a.id < b.id ? -1 : 1;
};

const applyDeliveryResult = (row: WebhookRecord, result: WebhookDeliveryResult): WebhookRecord =>
  result._tag === "Delivered"
    ? { ...row, lastDeliveredAt: result.at, lastError: null }
    : { ...row, lastError: result.error };

type Rows = ReadonlyMap<WebhookId, WebhookRecord>;

const inWorkspace = (rows: Rows, workspaceId: WorkspaceId) =>
  EffectArray.filter([...rows.values()], (r) => r.workspaceId === workspaceId).sort(oldestFirst);

const findIn = (rows: Rows, workspaceId: WorkspaceId, id: WebhookId) =>
  Option.filter(Option.fromNullishOr(rows.get(id)), (r) => r.workspaceId === workspaceId);

/** In-memory `WebhooksRepo` (tests). */
export const WebhooksRepoMemory: Layer.Layer<WebhooksRepo> = Ref.make<Rows>(new Map()).pipe(
  Effect.map((rows) =>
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
        rows.pipe(
          Ref.update((m) => new Map(m).set(row.id, row)),
          Effect.as(row),
        ),
      ),
      update: Effect.fn("WebhooksRepo.update")((row) => Ref.modify(rows, (m) => updateIn(m, row))),
      remove: Effect.fn("WebhooksRepo.remove")((workspaceId, id) =>
        Ref.modify(rows, (m) => removeIn(m, workspaceId, id)),
      ),
      enabledForTopic: Effect.fn("WebhooksRepo.enabledForTopic")((workspaceId, topic) =>
        rows.pipe(
          Ref.get,
          Effect.map((m) => subscribed(inWorkspace(m, workspaceId), topic)),
        ),
      ),
      recordResult: Effect.fn("WebhooksRepo.recordResult")((workspaceId, id, result) =>
        Ref.update(rows, (m) => recordIn(m, workspaceId, id, result)),
      ),
    }),
  ),
  Layer.effect(WebhooksRepo),
);

const subscribed = (rows: ReadonlyArray<WebhookRecord>, topic: string) =>
  EffectArray.filter(rows, (r) => r.enabled && r.topics.includes(topic));

const updateIn = (m: Rows, row: WebhookRecord): [Option.Option<WebhookRecord>, Rows] => {
  const existing = findIn(m, row.workspaceId, row.id);
  if (Option.isNone(existing)) return [Option.none(), m];
  const { name, url, topics, enabled, updatedAt } = row;
  const next: WebhookRecord = { ...existing.value, name, url, topics, enabled, updatedAt };
  return [Option.some(next), new Map(m).set(row.id, next)];
};

const removeIn = (m: Rows, workspaceId: WorkspaceId, id: WebhookId): [boolean, Rows] => {
  if (Option.isNone(findIn(m, workspaceId, id))) return [false, m];
  const next = new Map(m);
  next.delete(id);
  return [true, next];
};

const recordIn = (
  m: Rows,
  workspaceId: WorkspaceId,
  id: WebhookId,
  result: WebhookDeliveryResult,
): Rows => {
  const row = findIn(m, workspaceId, id);
  return Option.isNone(row) ? m : new Map(m).set(id, applyDeliveryResult(row.value, result));
};
