import type { SettingsSection } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import {
  AlertTriangle,
  BarChart3,
  Bell,
  BellRing,
  Building2,
  Check,
  ChevronRight,
  FileInput,
  FileSpreadsheet,
  FileText,
  Hash,
  Info,
  Key,
  Landmark,
  LogOut,
  Palette,
  Plug,
  Plus,
  ReceiptText,
  Tag,
  Users,
} from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import { useTheme } from "../../theme/theme-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  type IconComponent,
  ListRow,
  LocaleSelect,
  Screen,
  Section,
  SplitRow,
  Text,
  TextField,
  useWindowSizeClass,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { AccountMenuCard } from "../account/account-menu";
import { useConfirmSignOut } from "../auth/confirm-sign-out";
import { NotificationBell } from "../notifications/notification-bell";
import { usePushEnrollment } from "../notifications/push-enrollment-context";
import { canEditWorkspaceSettings } from "../settings/permissions";
import { forkFeatureEffect } from "../ui-effect";
import {
  filterWorkspaces,
  hiddenTabItems,
  type MoreNavItem,
  roleLabelKey,
  SETTINGS_NAV_GROUPS,
  type SettingsGroupId,
  type SettingsNavGroup,
} from "./more-model";

const HIDDEN_TAB_ICON: Readonly<Record<string, IconComponent>> = {
  contacts: Users,
  templates: FileSpreadsheet,
  priceList: Tag,
  reports: BarChart3,
};

const SETTINGS_ICON: Readonly<Record<SettingsSection, IconComponent>> = {
  issuingEntity: Building2,
  taxRegime: ReceiptText,
  taxProfile: ReceiptText,
  bankAccounts: Landmark,
  branding: Palette,
  numbering: Hash,
  documentDefaults: FileText,
  reminders: Bell,
  team: Users,
  addressBooks: Users,
  apiKeys: Key,
  notifications: BellRing,
  connectedApps: Plug,
  importData: FileInput,
  dangerZone: AlertTriangle,
  about: Info,
};

function WorkspaceSwitcher() {
  const { workspace, workspaces } = useWorkspace();
  const { t } = useI18n();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [search, setSearch] = useState("");

  const visibleWorkspaces = useMemo(
    () => filterWorkspaces(workspaces, search),
    [workspaces, search],
  );
  const handleSwitchWorkspace = (targetSlug: typeof workspace.slug) => {
    setSwitcherOpen(false);
    setSearch("");
    if (targetSlug === workspace.slug) return;
    navigate({ _tag: "Dashboard", ws: targetSlug }, { replace: true });
  };

  return (
    <Section title={t("shell.workspaceSwitcher.title")}>
      <Card>
        <ListRow
          testID="workspace-switcher-toggle"
          leading={Building2}
          title={workspace.name}
          subtitle={`${workspace.slug} · ${t("shell.workspaceSwitcher.role", { role: t(roleLabelKey(workspace.role)) })}`}
          badge={
            workspace.closed ? (
              <Badge label={t("common.state.readOnly")} tone="warning" />
            ) : undefined
          }
          onPress={() => setSwitcherOpen((open) => !open)}
          expanded={switcherOpen}
        />
        {switcherOpen === true && (
          <View className="gap-2 pt-2">
            {workspaces.length > 3 && (
              <TextField
                label={t("shell.workspaceSwitcher.search")}
                value={search}
                onChangeText={setSearch}
              />
            )}
            {visibleWorkspaces.length === 0 ? (
              <Text variant="meta" color="onSurfaceVariant">
                {t("shell.workspaceSwitcher.empty")}
              </Text>
            ) : (
              renderWorkspaceOptions(visibleWorkspaces, workspace.id, t, handleSwitchWorkspace)
            )}
            <View className="items-start pt-1">
              <Button
                testID="workspace-create-button"
                kind="tonal"
                icon={Plus}
                label={t("shell.workspaceSwitcher.create")}
                onPress={() => navigate({ _tag: "Onboarding" })}
              />
            </View>
          </View>
        )}
      </Card>
    </Section>
  );
}

function renderWorkspaceOptions(
  workspaces: ReturnType<typeof useWorkspace>["workspaces"],
  currentId: ReturnType<typeof useWorkspace>["workspace"]["id"],
  t: ReturnType<typeof useI18n>["t"],
  onSelect: (slug: ReturnType<typeof useWorkspace>["workspace"]["slug"]) => void,
) {
  return Arr.map(workspaces, (item, index) => {
    const isCurrent = item.id === currentId;
    return (
      <ListRow
        key={item.id}
        testID={`workspace-option-${item.slug}`}
        leading={isCurrent ? Check : Building2}
        title={item.name}
        subtitle={t(roleLabelKey(item.role))}
        divider={index < workspaces.length - 1}
        badge={
          isCurrent ? (
            <Badge label={t("shell.workspaceSwitcher.current")} tone="success" />
          ) : undefined
        }
        onPress={() => onSelect(item.slug)}
      />
    );
  });
}

function settingsGroupTitle(
  id: SettingsGroupId,
  local: ReturnType<typeof useI18n>["local"],
): string {
  switch (id) {
    case "business":
      return local({
        cs: "Podnikání",
        en: "Business",
        pl: "Firma",
        sk: "Podnikanie",
        uk: "Бізнес",
        vi: "Doanh nghiệp",
      });
    case "documents":
      return local({
        cs: "Doklady",
        en: "Documents",
        pl: "Dokumenty",
        sk: "Doklady",
        uk: "Документи",
        vi: "Chứng từ",
      });
    case "team":
      return local({
        cs: "Tým a integrace",
        en: "Team & integrations",
        pl: "Zespół i integracje",
        sk: "Tím a integrácie",
        uk: "Команда та інтеграції",
        vi: "Nhóm & tích hợp",
      });
    case "system":
      return local({
        cs: "Data a systém",
        en: "Data & system",
        pl: "Dane i system",
        sk: "Dáta a systém",
        uk: "Дані та система",
        vi: "Dữ liệu & hệ thống",
      });
  }
}

function HiddenTabsGrid({ items }: { readonly items: ReadonlyArray<MoreNavItem> }) {
  const { t, local } = useI18n();
  const theme = useTheme();
  const rows = Arr.chunksOf(items, 2);

  return (
    <Section
      title={local({
        cs: "Agenda",
        en: "Workspace",
        pl: "Przestrzeń robocza",
        sk: "Pracovný priestor",
        uk: "Робочий простір",
        vi: "Không gian làm việc",
      })}
    >
      <View className="gap-2">
        {Arr.map(rows, (pair) => (
          <View
            key={Arr.join(
              Arr.map(pair, (item) => item.id),
              "-",
            )}
            className="flex-row gap-2"
          >
            {Arr.map(pair, (item) => {
              const Icon = HIDDEN_TAB_ICON[item.id] ?? FileText;
              const label = t(item.labelKey);
              return (
                <Pressable
                  key={item.id}
                  testID={`more-nav-${item.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  onPress={() => navigate(item.route)}
                  className="min-h-14 flex-1 flex-row items-center gap-2.5 rounded-panel border border-outline-variant bg-surface-container px-3.5 py-3 active:opacity-85"
                >
                  <Icon size={18} color={theme.colors.onSurfaceVariant} />
                  <Text variant="row" numberOfLines={2} className="flex-1">
                    {label}
                  </Text>
                  <ChevronRight size={16} color={theme.colors.onSurfaceVariant} />
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </Section>
  );
}

function SettingsGroupCard({
  group,
  isAdminOrOwner,
}: {
  readonly group: SettingsNavGroup;
  readonly isAdminOrOwner: boolean;
}) {
  const { workspace } = useWorkspace();
  const { t, local } = useI18n();
  const items = Arr.filter(group.items, (item) => item.section !== "importData" || isAdminOrOwner);

  return (
    <View testID={`more-settings-group-${group.id}`} className="gap-1.5">
      <Text variant="labelMedium" color="onSurfaceVariant" className="mx-1">
        {settingsGroupTitle(group.id, local)}
      </Text>
      <Card density="list">
        {Arr.map(items, (item) => (
          <ListRow
            key={item.section}
            testID={`more-settings-${item.section}`}
            leading={SETTINGS_ICON[item.section]}
            title={t(item.labelKey)}
            onPress={() =>
              navigate({ _tag: "Settings", ws: workspace.slug, section: item.section })
            }
          />
        ))}
      </Card>
    </View>
  );
}

function AccountSettingsGroupCard() {
  const { workspace } = useWorkspace();
  const { t } = useI18n();

  return (
    <View testID="more-settings-group-account" className="gap-1.5">
      <Text variant="labelMedium" color="onSurfaceVariant" className="mx-1">
        {t("account.title")}
      </Text>
      <AccountMenuCard ws={workspace.slug} testIdPrefix="more-account" />
    </View>
  );
}

function MoreSettings({ includeAccount }: { readonly includeAccount: boolean }) {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const isAdminOrOwner = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const groupPairs = Arr.chunksOf(SETTINGS_NAV_GROUPS, 2);

  return (
    <Section
      title={t("settings.title")}
      action={
        isAdminOrOwner ? undefined : <Badge label={t("common.state.readOnly")} tone="neutral" />
      }
    >
      <View className="gap-4">
        {includeAccount && <AccountSettingsGroupCard />}
        {Arr.map(groupPairs, (pair) => {
          const [left, right] = pair;
          if (left === undefined) return null;
          if (right === undefined) {
            return <SettingsGroupCard key={left.id} group={left} isAdminOrOwner={isAdminOrOwner} />;
          }
          return (
            <SplitRow
              key={`${left.id}-${right.id}`}
              left={<SettingsGroupCard group={left} isAdminOrOwner={isAdminOrOwner} />}
              right={<SettingsGroupCard group={right} isAdminOrOwner={isAdminOrOwner} />}
            />
          );
        })}
      </View>
    </Section>
  );
}

function LanguageSection() {
  const { t, locale, setLocale } = useI18n();
  return (
    <Section title={t("account.profile.language")}>
      <Card>
        <LocaleSelect
          label={t("account.profile.language")}
          value={locale}
          onChange={setLocale}
          testID="more-language"
          hideLabel
        />
      </Card>
    </Section>
  );
}

/** Mobile More tab (M18): workspace switcher, hidden tabs, settings sections, account & sign out. */
export function MoreScreen() {
  const { workspace, reload } = useWorkspace();
  const session = useSession();
  const pushEnrollment = usePushEnrollment();
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const confirmSignOut = useConfirmSignOut();

  const [signingOut, setSigningOut] = useState(false);

  const hiddenTabs = useMemo(() => hiddenTabItems({ ws: workspace.slug }), [workspace.slug]);
  const handleSignOut = () =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const confirmed = yield* confirmSignOut();
        if (confirmed === false) return;
        setSigningOut(true);
        yield* pushEnrollment.revokeCurrent().pipe(
          Effect.andThen(
            Effect.promise(() =>
              session.auth("/sign-out", { method: "POST" }).catch(() => undefined),
            ),
          ),
          Effect.andThen(Effect.promise(session.clear)),
          Effect.tap(() => Effect.sync(() => navigate({ _tag: "SignIn" }, { replace: true }))),
          Effect.ensuring(Effect.sync(() => setSigningOut(false))),
        );
      }),
    );

  const signOutButton = (
    <Button
      testID="more-sign-out"
      kind="danger"
      icon={LogOut}
      label={t("common.action.signOut")}
      busy={signingOut}
      onPress={() => {
        handleSignOut();
      }}
    />
  );

  return (
    <Screen title={t("shell.nav.more")} onRefresh={reload} actions={<NotificationBell />}>
      {workspace.closed && <Banner text={t("shell.closedWorkspace")} tone="warning" />}

      {isWide ? (
        <SplitRow
          left={<WorkspaceSwitcher />}
          right={<LanguageSection />}
          leftSpan={5}
          rightSpan={3}
        />
      ) : (
        <>
          <WorkspaceSwitcher />
          <HiddenTabsGrid items={hiddenTabs} />
        </>
      )}

      <MoreSettings includeAccount={!isWide} />

      {isWide ? (
        <View className="items-end pt-1">{signOutButton}</View>
      ) : (
        <>
          <LanguageSection />
          <View className="pt-1">{signOutButton}</View>
        </>
      )}
    </Screen>
  );
}
