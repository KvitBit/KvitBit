/** Components that render one notification hook and hand its value to a test. */

import type { PersonalWebhookView, PushDeviceView, WebhookView } from "@kvitbit/api-contract";
import type { WorkspaceId, WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  NOTIFICATION_CHANNELS,
  type OverrideRow,
  type PreferenceRow,
} from "@kvitbit/ui-port/view-models";
import { usePushEnrollment } from "../features/notifications/push-enrollment-context";
import { type Inbox, useInbox } from "../features/notifications/use-inbox";
import { useNotificationPreferences } from "../features/notifications/use-notification-preferences";
import {
  type NotificationTiming,
  type Preferences,
  useNotificationTiming,
} from "../features/notifications/use-notification-timing";
import {
  type PersonalWebhooksController,
  usePersonalWebhooks,
} from "../features/notifications/use-personal-webhooks";
import { usePushDevices } from "../features/notifications/use-push-devices";
import { useSystemNotices } from "../features/notifications/use-system-notices";
import { useUnreadPoll } from "../features/notifications/use-unread-poll";
import { useWebhooks, type Webhooks } from "../features/notifications/use-webhooks";
import { useWorkspaceOverrides } from "../features/notifications/use-workspace-overrides";

export function UnreadPollProbe(props: {
  readonly signedIn: boolean;
  readonly sink: (poll: ReturnType<typeof useUnreadPoll>) => void;
}) {
  props.sink(useUnreadPoll(props.signedIn));
  return null;
}

export function InboxProbe(props: {
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly sink: (inbox: Inbox) => void;
}) {
  props.sink(useInbox(props.workspaces));
  return null;
}

export function PreferencesProbe(props: {
  readonly loaded: ReadonlyArray<PreferenceRow> | null;
  readonly sink: (prefs: ReturnType<typeof useNotificationPreferences>) => void;
}) {
  props.sink(useNotificationPreferences({ loaded: props.loaded }));
  return null;
}

export function SystemNoticesProbe(props: {
  readonly signedIn: boolean;
  readonly sink: (notices: ReturnType<typeof useSystemNotices>) => void;
}) {
  props.sink(useSystemNotices({ signedIn: props.signedIn, retryAfter: "10 millis" }));
  return null;
}

export function PushDevicesProbe(props: {
  readonly loaded: ReadonlyArray<PushDeviceView>;
  readonly sink: (devices: ReturnType<typeof usePushDevices>) => void;
}) {
  props.sink(usePushDevices(props.loaded));
  return null;
}

export function PushEnrollmentProbe(props: {
  readonly sink: (enrollment: ReturnType<typeof usePushEnrollment>) => void;
}) {
  props.sink(usePushEnrollment());
  return null;
}

export function TimingProbe(props: {
  readonly loaded: Preferences;
  readonly sink: (timing: NotificationTiming) => void;
}) {
  props.sink(useNotificationTiming({ loaded: props.loaded, emailEnabled: () => false }));
  return null;
}

export function OverridesProbe(props: {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<OverrideRow>;
  readonly sink: (overrides: ReturnType<typeof useWorkspaceOverrides>) => void;
}) {
  props.sink(
    useWorkspaceOverrides({
      workspaceId: props.workspaceId,
      loaded: props.loaded,
      channels: NOTIFICATION_CHANNELS,
    }),
  );
  return null;
}

export function WebhooksProbe(props: {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<WebhookView>;
  readonly sink: (webhooks: Webhooks) => void;
}) {
  props.sink(useWebhooks({ workspaceId: props.workspaceId, loaded: props.loaded }));
  return null;
}

export function PersonalWebhooksProbe(props: {
  readonly loaded: ReadonlyArray<PersonalWebhookView>;
  readonly sink: (webhooks: PersonalWebhooksController) => void;
}) {
  props.sink(usePersonalWebhooks({ loaded: props.loaded }));
  return null;
}
