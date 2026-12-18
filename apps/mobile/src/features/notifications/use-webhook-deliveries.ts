/** Shared delivery log paging and manual redeliver state for workspace and personal webhooks. */
import type {
  WebhookDeliveriesPage,
  WebhookDeliveryView,
  WebhookRedeliverResponse,
} from "@kvitbit/api-contract";
import type { WebhookDeliveryId } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import { prependWebhookDelivery } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useCallback, useRef, useState } from "react";
import type { ApiCall } from "../../runtime/api-context";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";

export interface RedeliverNotice {
  readonly deliveryId: WebhookDeliveryId;
  readonly delivered: boolean;
  readonly error: string | null;
}

export interface WebhookDeliveriesState<Id extends string> {
  readonly openId: Id | null;
  readonly items: ReadonlyArray<WebhookDeliveryView>;
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly redeliveringId: WebhookDeliveryId | null;
  readonly error: UiError | null;
  readonly notice: RedeliverNotice | null;
}

interface DeliveryCalls<Id extends string> {
  readonly list: (id: Id, cursor: string | null) => ApiCall<WebhookDeliveriesPage, unknown>;
  readonly redeliver: (
    id: Id,
    deliveryId: WebhookDeliveryId,
  ) => ApiCall<WebhookRedeliverResponse, unknown>;
  readonly confirmWrite?: (() => void) | undefined;
}

export function useWebhookDeliveries<Id extends string>(props: DeliveryCalls<Id>) {
  const api = useApi();
  const [state, setState] = useState<WebhookDeliveriesState<Id>>(emptyState);
  const generation = useRef(0);
  const openIdRef = useRef<Id | null>(null);
  openIdRef.current = state.openId;

  const fetchPage = usePageFetcher(api, props.list, generation, setState);
  const redeliver = useRedeliverAction(api, props.redeliver, props.confirmWrite, setState);
  const toggle = useCallback(
    (id: Id) => {
      if (openIdRef.current === id) {
        generation.current += 1;
        setState(emptyState());
        return;
      }
      setState({ ...emptyState<Id>(), openId: id, loading: true });
      fetchPage(id, null);
    },
    [fetchPage],
  );
  const closeIf = useCallback((id: Id) => {
    if (openIdRef.current !== id) return;
    generation.current += 1;
    setState(emptyState());
  }, []);
  const loadMore = useCallback(() => {
    if (state.openId === null || state.nextCursor === null || state.loading) return;
    fetchPage(state.openId, state.nextCursor);
  }, [fetchPage, state.loading, state.nextCursor, state.openId]);

  return { state, toggle, closeIf, loadMore, redeliver };
}

export type WebhookDeliveriesController<Id extends string> = ReturnType<
  typeof useWebhookDeliveries<Id>
>;

type SetState<Id extends string> = (
  update:
    | WebhookDeliveriesState<Id>
    | ((current: WebhookDeliveriesState<Id>) => WebhookDeliveriesState<Id>),
) => void;

function usePageFetcher<Id extends string>(
  api: ReturnType<typeof useApi>,
  list: DeliveryCalls<Id>["list"],
  generation: { current: number },
  setState: SetState<Id>,
) {
  return useCallback(
    (id: Id, cursor: string | null) => {
      const mine = cursor === null ? ++generation.current : generation.current;
      setState((s) => ({ ...s, openId: id, loading: true, error: null }));
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() => api.run(list(id, cursor)));
          if (mine !== generation.current) return;
          if (result._tag !== "Ok") {
            setState((s) => ({ ...s, loading: false, error: result.error }));
            return;
          }
          setState((s) => applyPage(s, cursor, result.value));
        }),
      );
    },
    [api, generation, list, setState],
  );
}

function useRedeliverAction<Id extends string>(
  api: ReturnType<typeof useApi>,
  redeliverCall: DeliveryCalls<Id>["redeliver"],
  confirmWrite: (() => void) | undefined,
  setState: SetState<Id>,
) {
  return useCallback(
    (id: Id, deliveryId: WebhookDeliveryId) => {
      setState((s) => ({ ...s, redeliveringId: deliveryId, error: null, notice: null }));
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() => api.run(redeliverCall(id, deliveryId)));
          if (result._tag !== "Ok") {
            setState((s) => ({ ...s, redeliveringId: null, error: result.error }));
            return;
          }
          confirmWrite?.();
          setState((s) => applyRedeliver(s, id, result.value.delivery));
        }),
      );
    },
    [api, confirmWrite, redeliverCall, setState],
  );
}

function emptyState<Id extends string>(): WebhookDeliveriesState<Id> {
  return {
    openId: null,
    items: [],
    nextCursor: null,
    loading: false,
    redeliveringId: null,
    error: null,
    notice: null,
  };
}

function applyPage<Id extends string>(
  state: WebhookDeliveriesState<Id>,
  cursor: string | null,
  page: WebhookDeliveriesPage,
): WebhookDeliveriesState<Id> {
  const items = cursor === null ? page.items : Arr.appendAll(state.items, page.items);
  return { ...state, loading: false, items, nextCursor: page.nextCursor };
}

function applyRedeliver<Id extends string>(
  state: WebhookDeliveriesState<Id>,
  id: Id,
  delivery: WebhookDeliveryView,
): WebhookDeliveriesState<Id> {
  if (state.openId !== id) return { ...state, redeliveringId: null };
  return {
    ...state,
    redeliveringId: null,
    items: prependWebhookDelivery({ deliveries: state.items, delivery }),
    notice: noticeFor(delivery),
  };
}

function noticeFor(delivery: WebhookDeliveryView): RedeliverNotice {
  const fallback = delivery.httpStatus === null ? null : String(delivery.httpStatus);
  return {
    deliveryId: delivery.id,
    delivered: delivery.status === "delivered",
    error: delivery.error ?? fallback,
  };
}
