import type { ConnectedAppView } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { inWorkspace } from "@kvitbit/ui-port/api";
import { formatInstantDate } from "@kvitbit/ui-port/format";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import Unplug from "lucide-react-native/icons/unplug";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi, useRemote } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  ListSkeleton,
  RemoteView,
  Section,
  Text,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect } from "../shared/ui-effect";
import { canRevokeConnectedApp } from "./permissions";
import { type FormErrorState, formErrorFrom, noFormError } from "./settings-feedback";

/** Settings -> Connected apps (flow 10.9): MCP OAuth grants list + revoke. */
export function ConnectedAppsSection() {
  const { workspace } = useWorkspace();
  const session = useSession();
  const { t } = useI18n();

  const currentUserId = session.state.status === "signed-in" ? session.state.user.id : null;
  const remote = useRemote(
    useCallback(
      (client: OnlineClient) =>
        client.connectedApps.listConnectedApps({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );

  const { revokingId, errorState, revoke } = useConnectedAppRevocation(workspace.id, remote.reload);

  return (
    <View className="gap-4">
      {errorState.banner !== null && <Banner text={errorState.banner} tone="error" />}

      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("settings.connectedApps.intro")}
      </Text>

      <RemoteView
        state={remote.state}
        onRetry={remote.reload}
        loading={<ListSkeleton rows={3} showLeading={false} label={t("common.state.loading")} />}
      >
        {(apps) => (
          <ConnectedAppsList
            apps={apps}
            revokingId={revokingId}
            canRevoke={(app) =>
              canRevokeConnectedApp(
                workspace.role,
                app.member.userId,
                currentUserId,
                workspace.closed,
              )
            }
            onRevoke={revoke}
          />
        )}
      </RemoteView>
    </View>
  );
}

function useConnectedAppRevocation(workspaceId: WorkspaceId, reload: () => void) {
  const api = useApi();
  const i18n = useI18n();
  const { t } = i18n;
  const overlay = useOverlay();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  const handleRevoke = Effect.fn("connected-apps-section.handleRevoke")(function* (
    app: ConnectedAppView,
  ) {
    const confirmed = yield* Effect.promise(() =>
      overlay.confirm({
        title: t("settings.connectedApps.revokeTitle", { name: app.client.name }),
        body: t("settings.connectedApps.revokeBody"),
        confirmLabel: t("common.action.revoke"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
    if (!confirmed) return;
    setRevokingId(app.grantId);
    setErrorState(noFormError);
    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.connectedApps.revokeConnectedApp({
          params: inWorkspace(workspaceId, { grantId: app.grantId }),
        }),
      ),
    );
    setRevokingId(null);
    if (result._tag === "Ok") {
      reload();
      overlay.toast(t("common.toast.deleted"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  return {
    revokingId,
    errorState,
    revoke: (app: ConnectedAppView) => forkFeatureEffect(handleRevoke(app)),
  };
}

function ConnectedAppsList(props: {
  readonly apps: ReadonlyArray<ConnectedAppView>;
  readonly revokingId: string | null;
  readonly canRevoke: (app: ConnectedAppView) => boolean;
  readonly onRevoke: (app: ConnectedAppView) => void;
}) {
  const { t } = useI18n();
  if (props.apps.length === 0) {
    return (
      <EmptyState
        title={t("settings.connectedApps.title")}
        body={t("settings.connectedApps.empty")}
      />
    );
  }
  return (
    <Section title={t("settings.connectedApps.title")}>
      {Arr.map(props.apps, (app) => (
        <ConnectedAppCard
          key={app.grantId}
          app={app}
          revocable={props.canRevoke(app)}
          busy={props.revokingId === app.grantId}
          onRevoke={() => props.onRevoke(app)}
        />
      ))}
    </Section>
  );
}

function ConnectedAppCard(props: {
  readonly app: ConnectedAppView;
  readonly revocable: boolean;
  readonly busy: boolean;
  readonly onRevoke: () => void;
}) {
  const { locale, t } = useI18n();
  const { app, revocable, busy, onRevoke } = props;
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <Text variant="titleSmall">{app.client.name}</Text>
          <Text variant="meta" color="onSurfaceVariant">
            {app.client.redirectHost} ·{" "}
            {t("settings.connectedApps.member", { name: app.member.name })}
          </Text>
        </View>
        <Badge label={t(`enum.accessMode.${app.access}`)} tone="info" />
      </View>
      <Text variant="meta" color="onSurfaceVariant">
        {t("common.field.created")}: {formatInstantDate({ locale, instant: app.createdAt })} ·{" "}
        {t("common.field.lastUsed")}:{" "}
        {app.lastUsedAt === null
          ? t("common.time.never")
          : formatInstantDate({ locale, instant: app.lastUsedAt })}
      </Text>
      {revocable && (
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID={`revoke-app-${app.grantId}`}
            kind="text"
            icon={Unplug}
            label={t("common.action.revoke")}
            busy={busy}
            onPress={onRevoke}
          />
        </View>
      )}
    </Card>
  );
}
