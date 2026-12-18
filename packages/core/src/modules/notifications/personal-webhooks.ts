/**
 * `PersonalWebhooks` (ADR-0016 §4): account-wide personal webhooks owned by the signed-in user.
 * Session-only at the HTTP edge; follows personal topic preferences, per-Workspace overrides,
 * quiet-hours deferral via `notification_deliveries`, and J3 send-time eligibility.
 */
import type {
  AlertTopic,
  Invalid,
  NotFound,
  PersonalWebhookId,
  Unavailable,
  WebhookDeliveryId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { InboxUser } from "./inbox";
import type {
  WebhookDeliveriesPage,
  WebhookDeliveriesQuery,
  WebhookRedeliverResult,
  WebhookRotateInput,
  WebhookTestResult,
} from "./webhooks";

export interface PersonalWebhookView {
  readonly id: PersonalWebhookId;
  readonly name: string;
  readonly url: string;
  readonly workspaceFilterIds: ReadonlyArray<WorkspaceId> | null;
  readonly topics: ReadonlyArray<AlertTopic>;
  readonly enabled: boolean;
  readonly previousSecretExpiresAt: string | null;
  readonly lastDeliveredAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PersonalWebhookCreateInput {
  readonly name: string;
  readonly url: string;
  readonly workspaceFilterIds?: ReadonlyArray<WorkspaceId> | null | undefined;
  readonly topics: ReadonlyArray<AlertTopic>;
}

export interface PersonalWebhookPatchInput {
  readonly name?: string | undefined;
  readonly url?: string | undefined;
  readonly workspaceFilterIds?: ReadonlyArray<WorkspaceId> | null | undefined;
  readonly topics?: ReadonlyArray<AlertTopic> | undefined;
  readonly enabled?: boolean | undefined;
}

export interface PersonalWebhookRotateResult {
  readonly webhook: PersonalWebhookView;
  readonly secret: string;
  readonly previousSecretExpiresAt: string | null;
}

export class PersonalWebhooks extends Context.Service<
  PersonalWebhooks,
  {
    readonly list: (
      user: InboxUser,
    ) => Effect.Effect<ReadonlyArray<PersonalWebhookView>, Unavailable>;
    readonly create: (
      user: InboxUser,
      input: PersonalWebhookCreateInput,
    ) => Effect.Effect<
      { readonly webhook: PersonalWebhookView; readonly secret: string },
      Invalid | Unavailable
    >;
    readonly update: (
      user: InboxUser,
      id: PersonalWebhookId,
      patch: PersonalWebhookPatchInput,
    ) => Effect.Effect<PersonalWebhookView, Invalid | NotFound | Unavailable>;
    readonly remove: (
      user: InboxUser,
      id: PersonalWebhookId,
    ) => Effect.Effect<void, NotFound | Unavailable>;
    readonly test: (
      user: InboxUser,
      id: PersonalWebhookId,
    ) => Effect.Effect<WebhookTestResult, NotFound | Unavailable>;
    readonly rotateSecret: (
      user: InboxUser,
      id: PersonalWebhookId,
      input?: WebhookRotateInput,
    ) => Effect.Effect<PersonalWebhookRotateResult, Invalid | NotFound | Unavailable>;
    readonly expirePreviousSecret: (
      user: InboxUser,
      id: PersonalWebhookId,
    ) => Effect.Effect<PersonalWebhookView, NotFound | Unavailable>;
    readonly listDeliveries: (
      user: InboxUser,
      id: PersonalWebhookId,
      query?: WebhookDeliveriesQuery,
    ) => Effect.Effect<WebhookDeliveriesPage, Invalid | NotFound | Unavailable>;
    readonly redeliver: (
      user: InboxUser,
      id: PersonalWebhookId,
      deliveryId: WebhookDeliveryId,
    ) => Effect.Effect<WebhookRedeliverResult, NotFound | Unavailable>;
  }
>()("@kvitbit/core/modules/notifications/personal-webhooks/PersonalWebhooks") {}
