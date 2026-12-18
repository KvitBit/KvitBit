/**
 * Shared delivery-log state and pure transitions for Workspace and Personal webhooks (ADR-0016).
 */
import { type WebhookDeliveriesPage, WebhookDeliveryView } from "@kvitbit/api-contract";
import { WebhookDeliveryId } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { Failure } from "../../app/api";

export const WebhookDeliveriesState = Schema.Struct({
  expanded: Schema.Boolean,
  items: Schema.Array(WebhookDeliveryView),
  nextCursor: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  loadingMore: Schema.Boolean,
  failure: Schema.NullOr(Failure),
  redeliveringId: Schema.NullOr(WebhookDeliveryId),
});
export type WebhookDeliveriesState = typeof WebhookDeliveriesState.Type;

export type WebhookDeliveriesMap = Readonly<Record<string, WebhookDeliveriesState>>;

export const emptyWebhookDeliveries: WebhookDeliveriesState = {
  expanded: false,
  items: [],
  nextCursor: null,
  loading: false,
  loadingMore: false,
  failure: null,
  redeliveringId: null,
};

export const deliveriesOf = ({
  map,
  id,
}: {
  readonly map: WebhookDeliveriesMap;
  readonly id: string;
}): WebhookDeliveriesState => map[id] ?? emptyWebhookDeliveries;

export const withDeliveries = ({
  map,
  id,
  patch,
}: {
  readonly map: WebhookDeliveriesMap;
  readonly id: string;
  readonly patch: Partial<WebhookDeliveriesState>;
}): WebhookDeliveriesMap => ({
  ...map,
  [id]: { ...deliveriesOf({ map, id }), ...patch },
});

export const withoutDeliveries = ({
  map,
  id,
}: {
  readonly map: WebhookDeliveriesMap;
  readonly id: string;
}): WebhookDeliveriesMap => Rec.remove(map, id);

export const mergeDeliveriesPage = ({
  map,
  id,
  page,
  append,
}: {
  readonly map: WebhookDeliveriesMap;
  readonly id: string;
  readonly page: WebhookDeliveriesPage;
  readonly append: boolean;
}): WebhookDeliveriesMap => {
  const existing = deliveriesOf({ map, id });
  const existingIds = new Set(Arr.map(existing.items, (d) => d.id));
  const items = append
    ? [...existing.items, ...Arr.filter(page.items, (d) => !existingIds.has(d.id))]
    : page.items;
  return withDeliveries({
    map,
    id,
    patch: {
      items,
      nextCursor: page.nextCursor,
      loading: false,
      loadingMore: false,
      failure: null,
    },
  });
};

export const prependRedelivery = ({
  map,
  id,
  delivery,
}: {
  readonly map: WebhookDeliveriesMap;
  readonly id: string;
  readonly delivery: WebhookDeliveryView;
}): WebhookDeliveriesMap => {
  const existing = deliveriesOf({ map, id });
  return withDeliveries({
    map,
    id,
    patch: {
      items: ViewModels.prependWebhookDelivery({ deliveries: existing.items, delivery }),
      redeliveringId: null,
      failure: null,
    },
  });
};
