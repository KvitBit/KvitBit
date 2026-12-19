/** Workspace webhooks (ADR-0011, ADR-0016): CRUD, test, secret rotation, and delivery log. */
import { WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS, type WebhookView } from "@kvitbit/api-contract";
import type { WebhookDeliveryId, WorkspaceId } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import {
  emptyWebhookDraft,
  upsertWebhook,
  type WebhookDraft,
  webhookCreateBody,
  webhookRotateBody,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";
import { useWebhookDeliveries } from "./use-webhook-deliveries";

type WebhookId = WebhookView["id"];

export interface WebhookTestNotice {
  readonly id: WebhookId;
  readonly delivered: boolean;
  readonly status: number | null;
  readonly error: string | null;
}

export interface WebhooksState {
  /** The webhook with an action in flight, or "new" while creating. */
  readonly busy: WebhookId | "new" | null;
  readonly notice: WebhookTestNotice | null;
  /** The signing secret of the webhook just created or rotated; shown once. */
  readonly secret: string | null;
}

const idle: WebhooksState = { busy: null, notice: null, secret: null };

export function useWebhooks(props: {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<WebhookView>;
  readonly confirmWrite?: (() => void) | undefined;
}) {
  const { workspaceId } = props;
  const rows = useWebhookRows(workspaceId, props.loaded);
  const [draft, setDraft] = useState<WebhookDraft | null>(null);
  const runner = useWebhookRunner(props.confirmWrite);
  const deliveries = useWorkspaceWebhookDeliveries(workspaceId, props.confirmWrite);
  const rotation = useWebhookRotation(workspaceId, rows.setWebhooks, runner);
  const actions = useWebhookActions({
    workspaceId,
    draft,
    setDraft,
    rows,
    runner,
    onRemoved: (id) => {
      deliveries.closeIf(id);
      rotation.clearIf(id);
    },
  });

  return {
    webhooks: rows.webhooks,
    draft,
    rotatingId: rotation.rotatingId,
    rotateGraceSeconds: rotation.rotateGraceSeconds,
    deliveries: deliveries.state,
    ...runner.state,
    error: runner.error,
    openDraft: () => setDraft(emptyWebhookDraft),
    editDraft: setDraft,
    cancelDraft: () => setDraft(null),
    dismissSecret: () => runner.setState((s) => ({ ...s, secret: null })),
    openRotate: rotation.openRotate,
    setRotateGraceSeconds: rotation.setRotateGraceSeconds,
    cancelRotate: rotation.cancelRotate,
    rotateSecret: rotation.rotateSecret,
    expirePreviousSecret: rotation.expirePreviousSecret,
    ...actions,
    toggleDeliveries: deliveries.toggle,
    loadMoreDeliveries: deliveries.loadMore,
    redeliver: deliveries.redeliver,
  };
}

export type Webhooks = ReturnType<typeof useWebhooks>;

type Setter<A> = (update: (current: A) => A) => void;
type Runner = ReturnType<typeof useWebhookRunner>;

function upsertInto(setWebhooks: Setter<ReadonlyArray<WebhookView>>) {
  return (webhook: WebhookView) =>
    setWebhooks((current) => upsertWebhook({ webhooks: current, webhook }));
}

function hookParams(workspaceId: WorkspaceId, webhookId: WebhookId) {
  return { workspaceId, webhookId };
}

function useWebhookRows(workspaceId: WorkspaceId, loaded: ReadonlyArray<WebhookView>) {
  const [webhooks, setWebhooks] = useState(loaded);
  const deletedRef = useRef(new Set<WebhookId>());
  const workspaceIdRef = useRef(workspaceId);
  useEffect(() => {
    if (workspaceIdRef.current !== workspaceId) {
      workspaceIdRef.current = workspaceId;
      deletedRef.current.clear();
    }
    setWebhooks(Arr.filter(loaded, (webhook) => !deletedRef.current.has(webhook.id)));
  }, [workspaceId, loaded]);
  const remove = useCallback((id: WebhookId) => {
    deletedRef.current.add(id);
    setWebhooks((current) => Arr.filter(current, (w) => w.id !== id));
  }, []);
  return { webhooks, setWebhooks, remove };
}

/** Runs one webhook call, tracking which webhook is busy and the last failure. */
function useWebhookRunner(confirmWrite: (() => void) | undefined) {
  const api = useApi();
  const [state, setState] = useState<WebhooksState>(idle);
  const [error, setError] = useState<UiError | null>(null);
  const run = useCallback(
    <A>(
      busy: WebhooksState["busy"],
      call: Parameters<typeof api.run<A, unknown>>[0],
      onOk: (value: A) => void,
    ) => {
      setState((s) => ({ ...s, busy, notice: null }));
      setError(null);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() => api.run(call));
          // Clear only our own busy marker; another call may have started since.
          setState((s) => (s.busy === busy ? { ...s, busy: null } : s));
          if (result._tag !== "Ok") return setError(result.error);
          confirmWrite?.();
          onOk(result.value);
        }),
      );
    },
    [api, confirmWrite],
  );
  return { state, setState, error, run };
}

function useWebhookActions(input: {
  readonly workspaceId: WorkspaceId;
  readonly draft: WebhookDraft | null;
  readonly setDraft: (draft: WebhookDraft | null) => void;
  readonly rows: ReturnType<typeof useWebhookRows>;
  readonly runner: Runner;
  readonly onRemoved: (id: WebhookId) => void;
}) {
  const { workspaceId, draft, setDraft, rows, runner, onRemoved } = input;
  const upsert = upsertInto(rows.setWebhooks);
  const create = (): void => {
    const body = webhookCreateBody(draft ?? emptyWebhookDraft);
    if (Option.isNone(body)) return;
    runner.run(
      "new",
      (client) =>
        client.workspaceWebhooks.createWebhook({ params: { workspaceId }, payload: body.value }),
      (created) => {
        upsert(created.webhook);
        setDraft(null);
        runner.setState((s) => ({ ...s, secret: created.secret }));
      },
    );
  };
  const setEnabled = (id: WebhookId, enabled: boolean) =>
    runner.run(
      id,
      (client) =>
        client.workspaceWebhooks.updateWebhook({
          params: hookParams(workspaceId, id),
          payload: { enabled },
        }),
      upsert,
    );
  const test = (id: WebhookId) =>
    runner.run(
      id,
      (client) => client.workspaceWebhooks.testWebhook({ params: hookParams(workspaceId, id) }),
      (result) => runner.setState((s) => ({ ...s, notice: { id, ...result } })),
    );
  const remove = (id: WebhookId) =>
    runner.run(
      id,
      (client) => client.workspaceWebhooks.deleteWebhook({ params: hookParams(workspaceId, id) }),
      () => {
        rows.remove(id);
        onRemoved(id);
      },
    );
  return { create, setEnabled, test, remove };
}

function useWebhookRotation(
  workspaceId: WorkspaceId,
  setWebhooks: Setter<ReadonlyArray<WebhookView>>,
  runner: Runner,
) {
  const [rotatingId, setRotatingId] = useState<WebhookId | null>(null);
  const [rotateGraceSeconds, setRotateGraceSeconds] = useState(
    WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  );
  const upsert = upsertInto(setWebhooks);

  const openRotate = (id: WebhookId) => {
    setRotateGraceSeconds(WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS);
    setRotatingId(id);
  };
  const cancelRotate = () => setRotatingId(null);
  const clearIf = (id: WebhookId) => setRotatingId((current) => (current === id ? null : current));
  const rotateSecret = (id: WebhookId, gracePeriodSeconds?: number): void => {
    const body = webhookRotateBody(gracePeriodSeconds ?? rotateGraceSeconds);
    if (Option.isNone(body)) return;
    runner.run(
      id,
      (client) =>
        client.workspaceWebhooks.rotateWebhookSecret({
          params: hookParams(workspaceId, id),
          payload: body.value,
        }),
      (rotated) => {
        upsert(rotated.webhook);
        setRotatingId(null);
        runner.setState((s) => ({ ...s, secret: rotated.secret }));
      },
    );
  };
  const expirePreviousSecret = (id: WebhookId) =>
    runner.run(
      id,
      (client) =>
        client.workspaceWebhooks.expireWebhookPreviousSecret({
          params: hookParams(workspaceId, id),
        }),
      upsert,
    );

  return {
    rotatingId,
    rotateGraceSeconds,
    openRotate,
    setRotateGraceSeconds,
    cancelRotate,
    clearIf,
    rotateSecret,
    expirePreviousSecret,
  };
}

function useWorkspaceWebhookDeliveries(
  workspaceId: WorkspaceId,
  confirmWrite: (() => void) | undefined,
) {
  const list = useCallback(
    (id: WebhookId, cursor: string | null) =>
      (client: Parameters<Parameters<ReturnType<typeof useApi>["run"]>[0]>[0]) =>
        client.workspaceWebhooks.listWebhookDeliveries({
          params: hookParams(workspaceId, id),
          query: cursor === null ? {} : { cursor },
        }),
    [workspaceId],
  );
  const redeliver = useCallback(
    (id: WebhookId, deliveryId: WebhookDeliveryId) =>
      (client: Parameters<Parameters<ReturnType<typeof useApi>["run"]>[0]>[0]) =>
        client.workspaceWebhooks.redeliverWebhookDelivery({
          params: { workspaceId, webhookId: id, deliveryId },
        }),
    [workspaceId],
  );
  return useWebhookDeliveries({ list, redeliver, confirmWrite });
}
