/**
 * `Webhooks` (ADR-0011): Workspace webhook configuration. Owners and admins only; every
 * create, update, delete and test writes an AuditEntry without the secret. The secret is
 * generated here, stored encrypted and returned only by `create`.
 */
import type {
  AlertTopic,
  Caller,
  Forbidden,
  Invalid,
  NotFound,
  Unavailable,
  WebhookId,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface WebhookView {
  readonly id: WebhookId;
  readonly name: string;
  readonly url: string;
  readonly topics: ReadonlyArray<AlertTopic>;
  readonly enabled: boolean;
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
  }
>()("@kvitbit/core/modules/notifications/webhooks") {}
