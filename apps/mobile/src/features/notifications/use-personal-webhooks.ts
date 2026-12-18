/** Account-wide personal webhooks (ADR-0016): CRUD, test, secret rotation, and delivery log. */
import {
  type PersonalWebhookView,
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
} from "@kvitbit/api-contract";
import type { WebhookDeliveryId } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import {
  emptyPersonalWebhookDraft,
  type PersonalWebhookDraft,
  personalWebhookCreateBody,
  personalWebhookDraftFromView,
  personalWebhookPatchBody,
  upsertPersonalWebhook,
  webhookRotateBody,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";
import { useWebhookDeliveries } from "./use-webhook-deliveries";

type PersonalWebhookId = PersonalWebhookView["id"];

export interface PersonalWebhookTestNotice {
  readonly id: PersonalWebhookId;
  readonly delivered: boolean;
  readonly status: number | null;
  readonly error: string | null;
}

export interface PersonalWebhooksState {
  /** The personal webhook with an action in flight, or "new" while creating. */
  readonly busy: PersonalWebhookId | "new" | null;
  readonly notice: PersonalWebhookTestNotice | null;
  /** The signing secret of the personal webhook just created or rotated; shown once. */
  readonly secret: string | null;
}

const idle: PersonalWebhooksState = { busy: null, notice: null, secret: null };

export function usePersonalWebhooks(props: {
  readonly loaded: ReadonlyArray<PersonalWebhookView>;
  readonly confirmWrite?: (() => void) | undefined;
}) {
  const rows = usePersonalWebhookRows(props.loaded);
  const runner = usePersonalWebhookRunner(props.confirmWrite);
  const deliveries = usePersonalWebhookDeliveries(props.confirmWrite);
  const draftState = usePersonalWebhookDraft(rows.setWebhooks, runner);
  const rotation = usePersonalWebhookRotation(rows.setWebhooks, runner);
  const actions = usePersonalWebhookActions(rows, runner, (id) => {
    deliveries.closeIf(id);
    rotation.clearIf(id);
    draftState.clearIf(id);
  });

  return {
    webhooks: rows.webhooks,
    draft: draftState.draft,
    editingId: draftState.editingId,
    rotatingId: rotation.rotatingId,
    rotateGraceSeconds: rotation.rotateGraceSeconds,
    deliveries: deliveries.state,
    ...runner.state,
    error: runner.error,
    openDraft: draftState.openDraft,
    openEdit: draftState.openEdit,
    editDraft: draftState.editDraft,
    cancelDraft: draftState.cancelDraft,
    dismissSecret: () => runner.setState((s) => ({ ...s, secret: null })),
    openRotate: rotation.openRotate,
    setRotateGraceSeconds: rotation.setRotateGraceSeconds,
    cancelRotate: rotation.cancelRotate,
    create: draftState.create,
    saveEdit: draftState.saveEdit,
    rotateSecret: rotation.rotateSecret,
    expirePreviousSecret: rotation.expirePreviousSecret,
    ...actions,
    toggleDeliveries: deliveries.toggle,
    loadMoreDeliveries: deliveries.loadMore,
    redeliver: deliveries.redeliver,
  };
}

export type PersonalWebhooksController = ReturnType<typeof usePersonalWebhooks>;

type Setter<A> = (update: (current: A) => A) => void;
type Runner = ReturnType<typeof usePersonalWebhookRunner>;

function upsertInto(setWebhooks: Setter<ReadonlyArray<PersonalWebhookView>>) {
  return (webhook: PersonalWebhookView) =>
    setWebhooks((current) => upsertPersonalWebhook({ webhooks: current, webhook }));
}

function usePersonalWebhookRows(loaded: ReadonlyArray<PersonalWebhookView>) {
  const [webhooks, setWebhooks] = useState(loaded);
  const deletedRef = useRef(new Set<PersonalWebhookId>());
  useEffect(() => {
    setWebhooks(Arr.filter(loaded, (webhook) => !deletedRef.current.has(webhook.id)));
  }, [loaded]);
  const remove = useCallback((id: PersonalWebhookId) => {
    deletedRef.current.add(id);
    setWebhooks((current) => Arr.filter(current, (w) => w.id !== id));
  }, []);
  return { webhooks, setWebhooks, remove };
}

function usePersonalWebhookRunner(confirmWrite: (() => void) | undefined) {
  const api = useApi();
  const [state, setState] = useState<PersonalWebhooksState>(idle);
  const [error, setError] = useState<UiError | null>(null);
  const run = useCallback(
    <A>(
      busy: PersonalWebhooksState["busy"],
      call: Parameters<typeof api.run<A, unknown>>[0],
      onOk: (value: A) => void,
    ) => {
      setState((s) => ({ ...s, busy, notice: null }));
      setError(null);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() => api.run(call));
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

function usePersonalWebhookDraft(
  setWebhooks: Setter<ReadonlyArray<PersonalWebhookView>>,
  runner: Runner,
) {
  const [draft, setDraft] = useState<PersonalWebhookDraft | null>(null);
  const [editingId, setEditingId] = useState<PersonalWebhookId | null>(null);
  const upsert = upsertInto(setWebhooks);

  const openDraft = () => {
    setEditingId(null);
    setDraft(emptyPersonalWebhookDraft);
  };
  const openEdit = (webhook: PersonalWebhookView) => {
    setEditingId(webhook.id);
    setDraft(personalWebhookDraftFromView(webhook));
  };
  const cancelDraft = () => {
    setEditingId(null);
    setDraft(null);
  };
  const clearIf = (id: PersonalWebhookId) => {
    if (editingId !== id) return;
    setEditingId(null);
    setDraft(null);
  };
  const create = (): void => {
    const body = personalWebhookCreateBody(draft ?? emptyPersonalWebhookDraft);
    if (Option.isNone(body)) return;
    runner.run(
      "new",
      (client) => client.notifications.createPersonalWebhook({ payload: body.value }),
      (created) => {
        upsert(created.webhook);
        cancelDraft();
        runner.setState((s) => ({ ...s, secret: created.secret }));
      },
    );
  };
  const saveEdit = (): void => {
    if (editingId === null || draft === null) return;
    const body = personalWebhookPatchBody(draft);
    if (Option.isNone(body)) return;
    runner.run(
      editingId,
      (client) =>
        client.notifications.updatePersonalWebhook({
          params: { webhookId: editingId },
          payload: body.value,
        }),
      (updated) => {
        upsert(updated);
        cancelDraft();
      },
    );
  };

  return {
    draft,
    editingId,
    openDraft,
    openEdit,
    editDraft: setDraft,
    cancelDraft,
    clearIf,
    create,
    saveEdit,
  };
}

function usePersonalWebhookActions(
  rows: ReturnType<typeof usePersonalWebhookRows>,
  runner: Runner,
  onRemoved: (id: PersonalWebhookId) => void,
) {
  const upsert = upsertInto(rows.setWebhooks);
  const setEnabled = (webhookId: PersonalWebhookId, enabled: boolean) =>
    runner.run(
      webhookId,
      (client) =>
        client.notifications.updatePersonalWebhook({
          params: { webhookId },
          payload: { enabled },
        }),
      upsert,
    );
  const test = (webhookId: PersonalWebhookId) =>
    runner.run(
      webhookId,
      (client) => client.notifications.testPersonalWebhook({ params: { webhookId } }),
      (result) => runner.setState((s) => ({ ...s, notice: { id: webhookId, ...result } })),
    );
  const remove = (webhookId: PersonalWebhookId) =>
    runner.run(
      webhookId,
      (client) => client.notifications.deletePersonalWebhook({ params: { webhookId } }),
      () => {
        rows.remove(webhookId);
        onRemoved(webhookId);
      },
    );
  return { setEnabled, test, remove };
}

function usePersonalWebhookRotation(
  setWebhooks: Setter<ReadonlyArray<PersonalWebhookView>>,
  runner: Runner,
) {
  const [rotatingId, setRotatingId] = useState<PersonalWebhookId | null>(null);
  const [rotateGraceSeconds, setRotateGraceSeconds] = useState(
    WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  );
  const upsert = upsertInto(setWebhooks);

  const openRotate = (id: PersonalWebhookId) => {
    setRotateGraceSeconds(WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS);
    setRotatingId(id);
  };
  const cancelRotate = () => setRotatingId(null);
  const clearIf = (id: PersonalWebhookId) =>
    setRotatingId((current) => (current === id ? null : current));
  const rotateSecret = (webhookId: PersonalWebhookId, gracePeriodSeconds?: number): void => {
    const body = webhookRotateBody(gracePeriodSeconds ?? rotateGraceSeconds);
    if (Option.isNone(body)) return;
    runner.run(
      webhookId,
      (client) =>
        client.notifications.rotatePersonalWebhookSecret({
          params: { webhookId },
          payload: body.value,
        }),
      (rotated) => {
        upsert(rotated.webhook);
        setRotatingId(null);
        runner.setState((s) => ({ ...s, secret: rotated.secret }));
      },
    );
  };
  const expirePreviousSecret = (webhookId: PersonalWebhookId) =>
    runner.run(
      webhookId,
      (client) =>
        client.notifications.expirePersonalWebhookPreviousSecret({ params: { webhookId } }),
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

function usePersonalWebhookDeliveries(confirmWrite: (() => void) | undefined) {
  const list = useCallback(
    (webhookId: PersonalWebhookId, cursor: string | null) =>
      (client: Parameters<Parameters<ReturnType<typeof useApi>["run"]>[0]>[0]) =>
        client.notifications.listPersonalWebhookDeliveries({
          params: { webhookId },
          query: cursor === null ? {} : { cursor },
        }),
    [],
  );
  const redeliver = useCallback(
    (webhookId: PersonalWebhookId, deliveryId: WebhookDeliveryId) =>
      (client: Parameters<Parameters<ReturnType<typeof useApi>["run"]>[0]>[0]) =>
        client.notifications.redeliverPersonalWebhookDelivery({
          params: { webhookId, deliveryId },
        }),
    [],
  );
  return useWebhookDeliveries({ list, redeliver, confirmWrite });
}
