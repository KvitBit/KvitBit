/** Account → Active sessions: every signed-in device, this one first, each signed out inline. */
import { formatDate } from "@kvitbit/ui-port/format";
import type { Translator } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import Monitor from "lucide-react-native/icons/monitor";
import MonitorSmartphone from "lucide-react-native/icons/monitor-smartphone";
import Smartphone from "lucide-react-native/icons/smartphone";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import Tablet from "lucide-react-native/icons/tablet";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  type IconComponent,
  ListRow,
  ListSkeleton,
  Section,
} from "../../ui";
import type { SessionView } from "../shared/auth-port";
import {
  describeSession,
  lastActiveDate,
  orderSessions,
  type SessionDevice,
  type SessionDeviceForm,
} from "./session-format";

const FORM_ICONS = {
  phone: Smartphone,
  tablet: Tablet,
  computer: Monitor,
  terminal: SquareTerminal,
  unknown: MonitorSmartphone,
} satisfies Record<SessionDeviceForm, IconComponent>;

export interface AccountSessionsProps {
  /** Null while the list loads. */
  readonly sessions: ReadonlyArray<SessionView> | null;
  readonly failed?: boolean;
  readonly busy: boolean;
  /** Signs out one session by id, or every other session with `"others"`. */
  readonly onRevoke: (id: string) => void;
  readonly onRetry?: () => void;
}

export function AccountSessions(props: AccountSessionsProps) {
  const { t } = useI18n();
  const hasOthers = props.sessions !== null && Arr.some(props.sessions, (s) => !s.current);
  return (
    <Section
      title={t("account.security.sessions")}
      action={
        <Button
          kind="text"
          label={t("account.security.signOutOthers")}
          onPress={() => props.onRevoke("others")}
          disabled={props.busy || !hasOthers}
          testID="sessions-revoke-others"
        />
      }
    >
      <SessionList {...props} />
    </Section>
  );
}

function SessionList(props: AccountSessionsProps) {
  const { t } = useI18n();
  if (props.sessions === null) {
    if (props.failed === true) {
      return (
        <Card>
          <EmptyState
            title={t("account.security.sessions")}
            {...(props.onRetry === undefined
              ? {}
              : { action: { label: t("common.action.retry"), onPress: props.onRetry } })}
          />
        </Card>
      );
    }
    return <ListSkeleton rows={2} trailing="action" label={t("common.state.loading")} />;
  }
  if (props.sessions.length === 0) {
    return (
      <Card>
        <EmptyState title={t("common.state.empty")} />
      </Card>
    );
  }
  // Card drops the divider under its last row.
  return (
    <Card density="list">
      {Arr.map(orderSessions(props.sessions), (session) => (
        <SessionRow
          key={session.id}
          session={session}
          busy={props.busy}
          onRevoke={props.onRevoke}
        />
      ))}
    </Card>
  );
}

const sessionTitle = (device: SessionDevice, t: Translator["t"]): string => {
  switch (device.client._tag) {
    case "Named":
      return device.client.name;
    case "KvitbitApp":
      return t("account.security.mobileApp");
    case "Unknown":
      return device.system ?? t("enum.device.unknown");
  }
};

function SessionRow(props: {
  readonly session: SessionView;
  readonly busy: boolean;
  readonly onRevoke: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const { session } = props;
  const device = describeSession(session.userAgent);
  // The system names the row when the client is unknown, so it is not repeated below.
  const system = device.client._tag === "Unknown" ? null : device.system;
  const lastActive = Option.map(lastActiveDate(session), (date) =>
    t("account.security.lastActive", { date: formatDate({ locale, date }) }),
  );
  return (
    <ListRow
      testID={`session-row-${session.id}`}
      leading={FORM_ICONS[device.form]}
      title={sessionTitle(device, t)}
      subtitle={[system ?? "", session.ipAddress ?? "", Option.getOrElse(lastActive, () => "")]}
      badge={
        session.current ? <Badge tone="info" label={t("account.security.thisDevice")} /> : undefined
      }
      action={
        session.current ? undefined : (
          <Button
            kind="outlined"
            label={t("account.security.revokeSession")}
            onPress={() => props.onRevoke(session.id)}
            disabled={props.busy}
            testID={`session-revoke-${session.id}`}
          />
        )
      }
    />
  );
}
