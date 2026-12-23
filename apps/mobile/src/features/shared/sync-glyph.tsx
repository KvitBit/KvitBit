import type { RecordSyncState } from "@kvitbit/ui-port/local";
import CloudUpload from "lucide-react-native/icons/cloud-upload";
import AlertTriangle from "lucide-react-native/icons/triangle-exclamation-point";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Icon } from "../../ui/icon";

const LABELS: Readonly<
  Record<RecordSyncState, "common.state.saveFailed" | "common.state.waitingToSync" | undefined>
> = {
  synced: undefined,
  sending: undefined,
  deferred: "common.state.waitingToSync",
  attention: "common.state.saveFailed",
};

/**
 * A row's reserved trailing sync slot (ADR-0018 L1): always laid out at the same size, so a
 * record moving between synced, sending, deferred and attention never shifts the row. Sending
 * stays blank: an ordinary online save shows nothing.
 */
export function SyncGlyph({
  state,
  testID,
}: {
  readonly state: RecordSyncState;
  readonly testID?: string;
}) {
  const { t } = useI18n();
  const key = LABELS[state];
  const label = key === undefined ? undefined : t(key);
  return (
    <View
      className="size-4 items-center justify-center"
      testID={testID}
      accessible={label !== undefined}
      {...(label === undefined ? {} : { accessibilityLabel: label })}
    >
      {state === "attention" && <Icon icon={AlertTriangle} size={16} color="error" />}
      {state === "deferred" && <Icon icon={CloudUpload} size={16} />}
    </View>
  );
}
