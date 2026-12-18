/** Workspace webhooks (ADR-0011): create with a one-time secret, toggle, test, delete. */
import type { WebhookView } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import {
  emptyWebhookDraft,
  upsertWebhook,
  type WebhookDraft,
  webhookCreateBody,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../shared/ui-effect";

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
  /** The signing secret of the webhook just created; shown once. */
  readonly secret: string | null;
}

const idle: WebhooksState = { busy: null, notice: null, secret: null };

type Setter<A> = (update: (current: A) => A) => void;

const upsertInto = (setWebhooks: Setter<ReadonlyArray<WebhookView>>) => (webhook: WebhookView) =>
  setWebhooks((current) => upsertWebhook({ webhooks: current, webhook }));

const dropFrom = (setWebhooks: Setter<ReadonlyArray<WebhookView>>, id: WebhookId) => () =>
  setWebhooks((current) => Arr.filter(current, (w) => w.id !== id));

const hookParams = (workspaceId: WorkspaceId, webhookId: WebhookId) => ({ workspaceId, webhookId });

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
    dropFrom(setWebhooks, id)();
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

export function useWebhooks(props: {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<WebhookView>;
  readonly confirmWrite?: () => void;
}) {
  const { workspaceId } = props;
  const rows = useWebhookRows(workspaceId, props.loaded);
  const [draft, setDraft] = useState<WebhookDraft | null>(null);
  const { state, setState, error, run } = useWebhookRunner(props.confirmWrite);
  const onCreated = (created: { readonly webhook: WebhookView; readonly secret: string }) => {
    upsertInto(rows.setWebhooks)(created.webhook);
    setDraft(null);
    setState((s) => ({ ...s, secret: created.secret }));
  };
  const create = (): void => {
    Option.map(webhookCreateBody(draft ?? emptyWebhookDraft), (payload) =>
      run(
        "new",
        (client) =>
          client.workspaceNotifications.createWebhook({ params: { workspaceId }, payload }),
        onCreated,
      ),
    );
  };
  const setEnabled = (id: WebhookId, enabled: boolean) =>
    run(
      id,
      (client) =>
        client.workspaceNotifications.updateWebhook({
          params: hookParams(workspaceId, id),
          payload: { enabled },
        }),
      upsertInto(rows.setWebhooks),
    );
  const test = (id: WebhookId) =>
    run(
      id,
      (client) =>
        client.workspaceNotifications.testWebhook({ params: hookParams(workspaceId, id) }),
      (result) => setState((s) => ({ ...s, notice: { id, ...result } })),
    );
  const remove = (id: WebhookId) =>
    run(
      id,
      (client) =>
        client.workspaceNotifications.deleteWebhook({ params: hookParams(workspaceId, id) }),
      () => rows.remove(id),
    );
  return {
    webhooks: rows.webhooks,
    draft,
    ...state,
    error,
    openDraft: () => setDraft(emptyWebhookDraft),
    editDraft: setDraft,
    cancelDraft: () => setDraft(null),
    dismissSecret: () => setState((s) => ({ ...s, secret: null })),
    create,
    setEnabled,
    test,
    remove,
  };
}

export type Webhooks = ReturnType<typeof useWebhooks>;
