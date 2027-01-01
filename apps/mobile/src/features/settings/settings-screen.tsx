import type { WorkspaceId } from "@kvitbit/domain/contract";
import { canManageWebhooks, type SettingsSection } from "@kvitbit/ui-port/view-models";
import { router } from "expo-router";
import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf, navigate } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import { Badge, EmptyState, Screen } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import {
  type ScreenHeaderOverride,
  ScreenHeaderOverrideContext,
} from "../shared/screen-header-override";
import { AboutSection } from "./about-section";
import { AddressBooksSection } from "./address-books-section";
import { ApiKeysSection } from "./api-keys-section";
import { BankAccountsSection } from "./bank-accounts-section";
import { BrandingSection } from "./branding-section";
import { ConnectedAppsSection } from "./connected-apps-section";
import { DangerZoneSection } from "./danger-zone-section";
import { DocumentDefaultsSection } from "./document-defaults-section";
import { IssuingEntitySection } from "./issuing-entity-section";
import { NumberingSection } from "./numbering-section";
import { canEditWorkspaceSettings } from "./permissions";
import { RemindersSection } from "./reminders-section";
import { SettingsMenuGroups } from "./settings-menu";
import { TaxRegimeSection } from "./tax-regime-section";
import { TeamSection } from "./team-section";
import { parseSettingsSection, sectionTitleKey } from "./workspace-data";

/** A deep link to a section that has no mobile screen yet (`WEB_ONLY_SETTINGS`). */
function WebOnlySection() {
  const { t } = useI18n();
  const { origin } = useSession();
  const { workspace } = useWorkspace();
  const path = hrefOf({ _tag: "Settings", ws: workspace.slug, section: "taxProfile" });
  return (
    <EmptyState
      action={{
        label: t("mobile.settings.openInWebApp"),
        onPress: () => router.push(new URL(path, origin).href),
      }}
      title={t("mobile.settings.thisSectionCanOnlyBe")}
    />
  );
}

export interface SettingsExternalPanels {
  readonly notifications?: ReactNode;
  readonly webhooks?: (workspaceId: WorkspaceId) => ReactNode;
  readonly importData?: ReactNode;
  readonly dataExport?: (workspaceId: WorkspaceId) => ReactNode;
  readonly deleteAccount?: (returnTo: string) => ReactNode;
}

const renderSection = (
  section: SettingsSection,
  workspaceId: WorkspaceId,
  panels?: SettingsExternalPanels,
) => {
  switch (section) {
    case "issuingEntity":
      return <IssuingEntitySection />;
    case "taxRegime":
      return <TaxRegimeSection />;
    case "taxProfile":
      return <WebOnlySection />;
    case "bankAccounts":
      return <BankAccountsSection />;
    case "branding":
      return <BrandingSection />;
    case "numbering":
      return <NumberingSection />;
    case "documentDefaults":
      return <DocumentDefaultsSection />;
    case "reminders":
      return <RemindersSection />;
    case "team":
      return <TeamSection />;
    case "apiKeys":
      return <ApiKeysSection />;
    case "notifications":
      return panels?.notifications ?? null;
    case "connectedApps":
      return <ConnectedAppsSection />;
    case "addressBooks":
      return <AddressBooksSection />;
    case "importData":
      return panels?.importData ?? null;
    case "dangerZone":
      return (
        <DangerZoneSection
          dataExport={panels?.dataExport?.(workspaceId)}
          deleteAccount={panels?.deleteAccount}
        />
      );
    case "about":
      return <AboutSection />;
  }
};

/** Index screen for `/w/[ws]/settings` (wide sidebar lands here; sections push on top). */
export function SettingsIndexScreen() {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const isAdminOrOwner = canEditWorkspaceSettings(workspace.role, workspace.closed);

  return (
    <Screen
      title={t("settings.title")}
      back="compact-only"
      actions={
        isAdminOrOwner ? undefined : <Badge label={t("common.state.readOnly")} tone="neutral" />
      }
    >
      <View className="gap-4">
        <SettingsMenuGroups testIdPrefix="settings-nav" />
      </View>
    </Screen>
  );
}

/** Dispatcher for `/w/[ws]/settings/[section]`. */
export function SettingsScreen(props: {
  readonly sectionParam: string | undefined;
  readonly panels?: SettingsExternalPanels;
}) {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const [headerOverride, setHeaderOverride] = useState<ScreenHeaderOverride | null>(null);
  const section = parseSettingsSection(props.sectionParam);

  if (props.sectionParam === "webhooks" && canManageWebhooks(workspace.role)) {
    return (
      <Screen title={t("workspace.webhooks.title")} back>
        {props.panels?.webhooks?.(workspace.id) ?? null}
      </Screen>
    );
  }

  if (section === null) {
    return (
      <Screen
        title={t("settings.title")}
        back={() => navigate({ _tag: "More", ws: workspace.slug }, { replace: true })}
      >
        <EmptyState
          title={t("mobile.settings.settingsSectionNotFound")}
          action={{
            label: t("common.action.back"),
            onPress: () => navigate({ _tag: "More", ws: workspace.slug }, { replace: true }),
          }}
        />
      </Screen>
    );
  }

  return (
    <ScreenHeaderOverrideContext.Provider value={setHeaderOverride}>
      <Screen
        title={headerOverride?.title ?? t(sectionTitleKey(section))}
        back={headerOverride?.onBack ?? true}
      >
        {renderSection(section, workspace.id, props.panels)}
      </Screen>
    </ScreenHeaderOverrideContext.Provider>
  );
}
