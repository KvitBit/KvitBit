/**
 * `Webhooks` (ADR-0011, ADR-0016): Workspace webhook configuration, dual-signature secret rotation,
 * and 30-day delivery log with manual redeliver. Reads authorize `webhook.read`; mutations
 * authorize `webhook.manage` (owners and admins, scoped via `webhooks:read` / `webhooks:write`).
 */
import type {
  AlertTopic,
  Caller,
  Forbidden,
  Invalid,
  NotFound,
  Unavailable,
  WebhookDeliveryId,
  WebhookId,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { WebhookDeliveryLogStatus } from "./webhooks-repo";

export const WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS = 86_400;
export const WEBHOOK_ROTATE_GRACE_MAX_SECONDS = 604_800;
export const WEBHOOK_DELIVERIES_DEFAULT_LIMIT = 50;
export const WEBHOOK_DELIVERIES_MAX_LIMIT = 100;

export interface WebhookView {
  readonly id: WebhookId;
  readonly name: string;
  readonly url: string;
  readonly topics: ReadonlyArray<AlertTopic>;
  readonly enabled: boolean;
  readonly previousSecretExpiresAt: string | null;
  readonly lastDeliveredAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export interface WebhookCreateInput {
  readonly name: string;
  readonly url: string;
  readonly topics: ReadonlyArray<AlertTopic>;
}

export interface WebhookPatchInput {
  readonly name?: string | undefined;
  readonly url?: string | undefined;
  readonly topics?: ReadonlyArray<AlertTopic> | undefined;
  readonly enabled?: boolean | undefined;
}

export interface WebhookTestResult {
  readonly delivered: boolean;
  readonly status: number | null;
  readonly error: string | null;
}

export interface WebhookRotateInput {
  readonly gracePeriodSeconds?: number | undefined;
}

export interface WebhookRotateResult {
  readonly webhook: WebhookView;
  readonly secret: string;
  readonly previousSecretExpiresAt: string | null;
}

export interface WebhookDeliveryView {
  readonly id: WebhookDeliveryId;
  readonly eventId: string;
  readonly topic: string;
  readonly status: WebhookDeliveryLogStatus;
  readonly httpStatus: number | null;
  readonly attempt: number;
  readonly durationMs: number | null;
  readonly error: string | null;
  readonly redeliveredFromId: WebhookDeliveryId | null;
  readonly deliveredAt: string | null;
  readonly createdAt: string;
}

export interface WebhookDeliveriesQuery {
  readonly limit?: number | undefined;
  readonly cursor?: string | null | undefined;
}

export interface WebhookDeliveriesPage {
  readonly items: ReadonlyArray<WebhookDeliveryView>;
  readonly nextCursor: string | null;
}

export interface WebhookRedeliverResult {
  readonly delivery: WebhookDeliveryView;
}

type Fail = Unavailable | Forbidden;

export class Webhooks extends Context.Service<
  Webhooks,
  {
    readonly list: (caller: Caller) => Effect.Effect<ReadonlyArray<WebhookView>, Fail>;
    readonly create: (
      caller: Caller,
      input: WebhookCreateInput,
    ) => Effect.Effect<{ readonly webhook: WebhookView; readonly secret: string }, Invalid | Fail>;
    readonly update: (
      caller: Caller,
      id: WebhookId,
      patch: WebhookPatchInput,
    ) => Effect.Effect<WebhookView, Invalid | NotFound | Fail>;
    readonly remove: (caller: Caller, id: WebhookId) => Effect.Effect<void, NotFound | Fail>;
    readonly test: (
      caller: Caller,
      id: WebhookId,
    ) => Effect.Effect<WebhookTestResult, NotFound | Fail>;
    readonly rotateSecret: (
      caller: Caller,
      id: WebhookId,
      input?: WebhookRotateInput,
    ) => Effect.Effect<WebhookRotateResult, Invalid | NotFound | Fail>;
    readonly expirePreviousSecret: (
      caller: Caller,
      id: WebhookId,
    ) => Effect.Effect<WebhookView, NotFound | Fail>;
    readonly listDeliveries: (
      caller: Caller,
      id: WebhookId,
      query?: WebhookDeliveriesQuery,
    ) => Effect.Effect<WebhookDeliveriesPage, Invalid | NotFound | Fail>;
    readonly redeliver: (
      caller: Caller,
      id: WebhookId,
      deliveryId: WebhookDeliveryId,
    ) => Effect.Effect<WebhookRedeliverResult, NotFound | Fail>;
  }
>()("@kvitbit/core/modules/notifications/webhooks") {}
