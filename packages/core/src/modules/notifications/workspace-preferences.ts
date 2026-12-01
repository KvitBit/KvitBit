/**
 * `WorkspaceAlertPreferences` (ADR-0011): a member's own per-Workspace overrides of topic and
 * channel preferences. Resolution: mandatory rule, then the override, then the user
 * preference, then the topic default. Personal, so no AuditEntry.
 */
import type {
  AlertTopic,
  Caller,
  DigestMode,
  Forbidden,
  Invalid,
  NotificationChannel,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface WorkspacePreferenceView {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly digestMode: DigestMode;
  readonly mandatory: boolean;
  /** No override stored; the values shown are the effective personal ones. */
  readonly inherited: boolean;
}

export interface WorkspacePreferenceChange {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly digestMode?: DigestMode | undefined;
  /** `true` drops the override. */
  readonly inherit?: boolean | undefined;
}

export class WorkspaceAlertPreferences extends Context.Service<
  WorkspaceAlertPreferences,
  {
    readonly get: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<WorkspacePreferenceView>, Unavailable | Forbidden>;
    readonly set: (
      caller: Caller,
      changes: ReadonlyArray<WorkspacePreferenceChange>,
    ) => Effect.Effect<ReadonlyArray<WorkspacePreferenceView>, Invalid | Unavailable | Forbidden>;
  }
>()("@kvitbit/core/modules/notifications/workspace-preferences/WorkspaceAlertPreferences") {}
