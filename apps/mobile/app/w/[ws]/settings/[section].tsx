import { useLocalSearchParams } from "expo-router";
import { DeleteAccountSection } from "../../../../src/features/account/account-danger";
import { ImportWizard } from "../../../../src/features/imports/import-wizard";
import { WebhooksPanel } from "../../../../src/features/notifications/webhooks";
import { WorkspaceNotifications } from "../../../../src/features/notifications/workspace-notifications";
import { DataExportCard } from "../../../../src/features/reports/data-export";
import { SettingsScreen } from "../../../../src/features/settings/settings-screen";
import { param } from "../../../../src/navigation/routes";

export default function Route() {
  const { section } = useLocalSearchParams<{ section: string }>();
  return (
    <SettingsScreen
      sectionParam={param(section)}
      panels={{
        notifications: <WorkspaceNotifications />,
        webhooks: (workspaceId) => <WebhooksPanel workspaceId={workspaceId} />,
        importData: <ImportWizard />,
        dataExport: (workspaceId) => <DataExportCard key={workspaceId} workspaceId={workspaceId} />,
        deleteAccount: (returnTo) => <DeleteAccountSection returnTo={returnTo} />,
      }}
    />
  );
}
