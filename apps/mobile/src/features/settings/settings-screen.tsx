import { canManageWebhooks, type SettingsSection } from "@kvitbit/ui-port/view-models";
import { router } from "expo-router";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf, navigate } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import { Badge, EmptyState, Screen } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { ImportWizard } from "../imports/import-wizard";
import { WebhooksPanel } from "../notifications/webhooks";
import { WorkspaceNotifications } from "../notifications/workspace-notifications";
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
  const { local } = useI18n();
  const { origin } = useSession();
  const { workspace } = useWorkspace();
  const path = hrefOf({ _tag: "Settings", ws: workspace.slug, section: "taxProfile" });
  return (
    <EmptyState
      action={{
        label: local({
          cs: "Otevřít ve webové aplikaci",
          en: "Open in web app",
          pl: "Otwórz w aplikacji internetowej",
          sk: "Otvoriť vo webovej aplikácii",
          uk: "Відкрити у вебзастосунку",
          vi: "Mở trong ứng dụng web",
        }),
        onPress: () => router.push(new URL(path, origin).href),
      }}
      title={local({
        cs: "Tuto sekci zatím upravíte jen na webu",
        en: "This section can only be edited on the web for now",
        pl: "Tę sekcję można na razie edytować tylko w przeglądarce",
        sk: "Túto sekciu zatiaľ upravíte len na webe",
        uk: "Цей розділ поки що можна редагувати лише у вебверсії",
        vi: "Hiện mục này chỉ có thể chỉnh sửa trên web",
      })}
    />
  );
}

const renderSection = (section: SettingsSection) => {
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
      return <WorkspaceNotifications />;
    case "connectedApps":
      return <ConnectedAppsSection />;
    case "addressBooks":
      return <AddressBooksSection />;
    case "importData":
      return <ImportWizard />;
    case "dangerZone":
      return <DangerZoneSection />;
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
export function SettingsScreen(props: { readonly sectionParam: string | undefined }) {
  const { workspace } = useWorkspace();
  const { t, local } = useI18n();
  const section = parseSettingsSection(props.sectionParam);

  if (props.sectionParam === "webhooks" && canManageWebhooks(workspace.role)) {
    return (
      <Screen title={t("workspace.webhooks.title")} back>
        <WebhooksPanel workspaceId={workspace.id} />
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
          title={local({
            cs: "Sekce nastavení nenalezena",
            en: "Settings section not found",
            pl: "Nie znaleziono sekcji ustawień",
            sk: "Sekcia nastavení sa nenašla",
            uk: "Розділ налаштувань не знайдено",
            vi: "Không tìm thấy mục cài đặt",
          })}
          action={{
            label: t("common.action.back"),
            onPress: () => navigate({ _tag: "More", ws: workspace.slug }, { replace: true }),
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen title={t(sectionTitleKey(section))} back>
      {renderSection(section)}
    </Screen>
  );
}
