/** Connected push devices (ADR-0010): list, send a test push, remove. */
import type { PushDeviceId } from "@kvitbit/domain/contract";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import { formatDateTime } from "@kvitbit/ui-port/format";
import { type PushDeviceRow, pushDeviceRows, pushTestText } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import { Banner, Button, EmptyState, RemoteView, Section, Text } from "../../ui";
import { Skeleton } from "../../ui/skeleton";
import type { PushPermission } from "./native-push";
import { usePushEnrollment } from "./push-enrollment-context";
import { type PushDevicesState, usePushDevices } from "./use-push-devices";

const listDevices = (api: KvitbitApiClient) => api.notifications.listPushDevices();

export function PushDevicesView(
  props: PushDevicesState & {
    readonly rows: ReadonlyArray<PushDeviceRow>;
    readonly error: UiError | null;
    readonly enrollment?: EnrollmentProps;
    readonly onTest: (id: PushDeviceId) => void;
    readonly onRemove: (id: PushDeviceId) => void;
  },
) {
  const { t, text, locale } = useI18n();
  return (
    <PushDevicesSection>
      {props.error !== null && <Banner tone="error" text={text(describeError(props.error).text)} />}
      {props.enrollment !== undefined && <Enrollment {...props.enrollment} />}
      {props.rows.length === 0 && <EmptyState title={t("account.pushDevices.empty")} />}
      {Arr.map(props.rows, (row) => (
        <View key={row.id} className="gap-2 py-2">
          <Text variant="row">{row.label}</Text>
          <Text variant="bodySmall" color="onSurfaceVariant">
            {`${text(row.platform)} · ${t("account.pushDevices.lastSeen", {
              date: formatDateTime({ locale, instant: row.lastSeenAt }),
            })}`}
          </Text>
          {props.notice?.id === row.id && (
            <Banner
              tone={props.notice.sent ? "info" : "error"}
              text={text(pushTestText(props.notice.sent))}
            />
          )}
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={t("account.pushDevices.test")}
              kind="tonal"
              busy={props.busyId === row.id}
              disabled={props.busyId !== null || props.enrollment?.enrolling === true}
              onPress={() => props.onTest(row.id)}
            />
            <Button
              label={t("account.pushDevices.remove")}
              kind="danger"
              disabled={props.busyId !== null || props.enrollment?.enrolling === true}
              onPress={() => props.onRemove(row.id)}
            />
          </View>
        </View>
      ))}
    </PushDevicesSection>
  );
}

function PushDevicesSection(props: { readonly children: ReactNode }) {
  const { t } = useI18n();
  return (
    <Section title={t("account.pushDevices.title")}>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("account.pushDevices.intro")}
      </Text>
      {props.children}
    </Section>
  );
}

function PushDevicesLoading() {
  const enrollment = usePushEnrollment();
  return (
    <PushDevicesSection>
      <Enrollment
        permission={enrollment.permission}
        enrolling={false}
        disabled
        onEnroll={enrollment.enroll}
        onOpenSettings={enrollment.openSettings}
      />
      <View className="gap-2 py-2">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-4 w-48" />
        <View className="flex-row gap-2">
          <Skeleton className="h-12 w-28" />
          <Skeleton className="h-12 w-28" />
        </View>
      </View>
    </PushDevicesSection>
  );
}

interface EnrollmentProps {
  readonly permission: PushPermission | null;
  readonly enrolling: boolean;
  readonly disabled: boolean;
  readonly onEnroll: () => void;
  readonly onOpenSettings: () => void;
}

function Enrollment(props: EnrollmentProps) {
  const { t } = useI18n();
  if (props.permission === "unsupported") {
    return <Text color="onSurfaceVariant">{t("account.pushDevices.unsupported")}</Text>;
  }
  return (
    <View className="gap-2">
      <Button
        label={t("account.pushDevices.enroll")}
        busy={props.enrolling}
        disabled={props.disabled}
        onPress={props.onEnroll}
      />
      <PushPermissionNotice permission={props.permission} onOpenSettings={props.onOpenSettings} />
    </View>
  );
}

function PushPermissionNotice(props: Pick<EnrollmentProps, "permission" | "onOpenSettings">) {
  const { t } = useI18n();
  if (props.permission === "blocked") {
    return (
      <View className="gap-2">
        <Banner tone="info" text={t("account.pushDevices.blocked")} />
        <Button
          kind="tonal"
          label={t("account.pushDevices.openSettings")}
          onPress={props.onOpenSettings}
        />
      </View>
    );
  }
  if (props.permission === "denied") {
    return <Banner tone="info" text={t("account.pushDevices.denied")} />;
  }
  return null;
}

function LoadedDevices(props: { readonly loaded: Parameters<typeof usePushDevices>[0] }) {
  const devices = usePushDevices(props.loaded);
  return (
    <PushDevicesView
      rows={pushDeviceRows(devices.devices)}
      busyId={devices.busyId}
      notice={devices.notice}
      error={devices.error}
      enrollment={{
        permission: devices.permission,
        enrolling: devices.enrolling,
        disabled: devices.busyId !== null,
        onEnroll: devices.enroll,
        onOpenSettings: devices.openSettings,
      }}
      onTest={devices.test}
      onRemove={devices.remove}
    />
  );
}

export function PushDevices() {
  const remote = useRemote(listDevices);
  return (
    <RemoteView state={remote.state} onRetry={remote.reload} loading={<PushDevicesLoading />}>
      {(value) => <LoadedDevices loaded={value.devices} />}
    </RemoteView>
  );
}
