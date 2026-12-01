/** Connected push devices (ADR-0010): list, send a test push, remove. */
import type { PushDeviceId } from "@kvitbit/domain/contract";
import { describeError, type KvitbitApiClient, type UiError } from "@kvitbit/ui-port/api";
import { formatDateTime } from "@kvitbit/ui-port/format";
import { type PushDeviceRow, pushDeviceRows, pushTestText } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import { Banner, Button, EmptyState, RemoteView, Section, Text } from "../../ui";
import { type PushDevicesState, usePushDevices } from "./use-push-devices";

const listDevices = (api: KvitbitApiClient) => api.notifications.listPushDevices();

export function PushDevicesView(
  props: PushDevicesState & {
    readonly rows: ReadonlyArray<PushDeviceRow>;
    readonly error: UiError | null;
    readonly onTest: (id: PushDeviceId) => void;
    readonly onRemove: (id: PushDeviceId) => void;
  },
) {
  const { t, text, locale } = useI18n();
  return (
    <Section title={t("account.pushDevices.title")}>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("account.pushDevices.intro")}
      </Text>
      {props.error === null ? null : (
        <Banner tone="error" text={text(describeError(props.error).text)} />
      )}
      {props.rows.length === 0 ? <EmptyState title={t("account.pushDevices.empty")} /> : null}
      {Arr.map(props.rows, (row) => (
        <View key={row.id} className="gap-2 py-2">
          <Text variant="row">{row.label}</Text>
          <Text variant="bodySmall" color="onSurfaceVariant">
            {`${text(row.platform)} · ${t("account.pushDevices.lastSeen", {
              date: formatDateTime({ locale, instant: row.lastSeenAt }),
            })}`}
          </Text>
          {props.notice?.id === row.id ? (
            <Banner
              tone={props.notice.sent ? "info" : "error"}
              text={text(pushTestText(props.notice.sent))}
            />
          ) : null}
          <View className="flex-row gap-2">
            <Button
              label={t("account.pushDevices.test")}
              kind="tonal"
              busy={props.busyId === row.id}
              disabled={props.busyId !== null}
              onPress={() => props.onTest(row.id)}
            />
            <Button
              label={t("account.pushDevices.remove")}
              kind="danger"
              disabled={props.busyId !== null}
              onPress={() => props.onRemove(row.id)}
            />
          </View>
        </View>
      ))}
    </Section>
  );
}

function LoadedDevices(props: { readonly loaded: Parameters<typeof usePushDevices>[0] }) {
  const devices = usePushDevices(props.loaded);
  return (
    <PushDevicesView
      rows={pushDeviceRows(devices.devices)}
      busyId={devices.busyId}
      notice={devices.notice}
      error={devices.error}
      onTest={devices.test}
      onRemove={devices.remove}
    />
  );
}

export function PushDevices() {
  const remote = useRemote(listDevices);
  return (
    <RemoteView state={remote.state} onRetry={remote.reload}>
      {(value) => <LoadedDevices loaded={value.devices} />}
    </RemoteView>
  );
}
