/** Workspace Settings → Notifications: own overrides (ADR-0011). */
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { describeError, inWorkspace, type UiError } from "@kvitbit/ui-port/api";
import { CachedCollection, type OnlineClient } from "@kvitbit/ui-port/local";
import {
  BUSINESS_ALERT_TOPICS,
  notificationChannels,
  OPERATIONAL_ALERT_TOPICS,
  type OverrideIntent,
  type OverrideRow,
  overrideRows,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useMemo } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import {
  Banner,
  Button,
  CachedReadNotice,
  Card,
  RemoteView,
  Section,
  SwitchRow,
  Text,
  ToggleListSkeleton,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { useWorkspaceOverrides } from "./use-workspace-overrides";

function OverrideTopicCard(props: {
  readonly row: OverrideRow;
  readonly busy: boolean;
  readonly onToggle: (intent: OverrideIntent, enabled: boolean) => void;
  readonly onReset: (intent: OverrideIntent) => void;
}) {
  const { t, text } = useI18n();
  const { row } = props;
  return (
    <Card className="gap-1">
      <Text variant="titleSmall">{text(row.label)}</Text>
      <View>
        {Arr.map(row.cells, (cell) => {
          const intent = { topic: row.topic, channel: cell.channel };
          return (
            <View key={cell.channel}>
              <SwitchRow
                label={text(cell.label)}
                description={text(cell.source)}
                value={cell.enabled}
                disabled={cell.locked || props.busy}
                onChange={(enabled) => props.onToggle(intent, enabled)}
              />
              {!cell.inherited && (
                <View className="flex-row items-center">
                  <Button
                    label={t("workspace.notifications.reset")}
                    kind="text"
                    disabled={props.busy}
                    className="-ml-3"
                    onPress={() => props.onReset(intent)}
                  />
                </View>
              )}
            </View>
          );
        })}
      </View>
    </Card>
  );
}

export function WorkspaceOverridesView(props: {
  readonly rows: ReadonlyArray<OverrideRow>;
  readonly error: UiError | null;
  readonly busy: boolean;
  readonly onToggle: (intent: OverrideIntent, enabled: boolean) => void;
  readonly onReset: (intent: OverrideIntent) => void;
}) {
  const { t, text } = useI18n();
  const operational = Arr.filter(props.rows, (r) => OPERATIONAL_ALERT_TOPICS.includes(r.topic));
  const business = Arr.filter(props.rows, (r) => BUSINESS_ALERT_TOPICS.includes(r.topic));
  return (
    <View className="gap-6">
      {props.error !== null && <Banner tone="error" text={text(describeError(props.error).text)} />}
      {operational.length > 0 && (
        <Section title={t("account.notifications.group.operational")}>
          {Arr.map(operational, (row) => (
            <OverrideTopicCard
              key={row.topic}
              row={row}
              busy={props.busy}
              onToggle={props.onToggle}
              onReset={props.onReset}
            />
          ))}
        </Section>
      )}
      {business.length > 0 && (
        <Section title={t("account.notifications.group.business")}>
          {Arr.map(business, (row) => (
            <OverrideTopicCard
              key={row.topic}
              row={row}
              busy={props.busy}
              onToggle={props.onToggle}
              onReset={props.onReset}
            />
          ))}
        </Section>
      )}
    </View>
  );
}

function LoadedOverrides(props: Parameters<typeof useWorkspaceOverrides>[0]) {
  const overrides = useWorkspaceOverrides(props);
  return (
    <WorkspaceOverridesView
      rows={overrides.rows}
      error={overrides.error}
      busy={overrides.busy}
      onToggle={overrides.toggle}
      onReset={overrides.reset}
    />
  );
}

function LoadedWorkspaceOverrides(props: {
  readonly workspaceId: WorkspaceId;
  readonly prefs: Parameters<typeof overrideRows>[0]["prefs"];
  readonly push: boolean;
  readonly confirmWrite: () => void;
}) {
  const channels = useMemo(
    () => notificationChannels({ push: props.push, webhook: true }),
    [props.push],
  );
  const loaded = useMemo(
    () => overrideRows({ prefs: props.prefs, channels }),
    [props.prefs, channels],
  );
  return (
    <>
      <CachedReadNotice value={props.prefs} />
      <LoadedOverrides
        workspaceId={props.workspaceId}
        loaded={loaded}
        channels={channels}
        confirmWrite={props.confirmWrite}
      />
    </>
  );
}

/** Overrides plus whether push is on; a failed status check reads as push disabled. */
const loadOverrides = (workspaceId: WorkspaceId) => (api: OnlineClient) =>
  Effect.all(
    {
      prefs: api.workspaceNotifications.getPreferences({ params: inWorkspace(workspaceId) }),
      push: api.notifications.vapidPublicKey().pipe(
        Effect.map((v) => v.enabled),
        Effect.orElseSucceed(() => false),
      ),
    },
    { concurrency: "unbounded" },
  );

export function WorkspaceNotifications() {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const remote = useRemote({
    call: useMemo(() => loadOverrides(workspace.id), [workspace.id]),
    workspaceId: workspace.id,
    collections: CachedCollection.literals,
  });
  return (
    <View className="gap-4">
      <Text variant="titleMedium">{t("workspace.notifications.title")}</Text>
      <RemoteView
        state={remote.state}
        onRetry={remote.reload}
        loading={<ToggleListSkeleton rows={4} label={t("common.state.loading")} />}
      >
        {({ prefs, push }) => (
          <LoadedWorkspaceOverrides
            workspaceId={workspace.id}
            prefs={prefs}
            push={push}
            confirmWrite={remote.confirmWrite}
          />
        )}
      </RemoteView>
    </View>
  );
}
