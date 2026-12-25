import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import ArrowUpDown from "lucide-react-native/icons/arrow-up-down";
import Building2 from "lucide-react-native/icons/building-complex";
import BarChart3 from "lucide-react-native/icons/chart-column";
import Check from "lucide-react-native/icons/check";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import FileSpreadsheet from "lucide-react-native/icons/file-spreadsheet";
import FileText from "lucide-react-native/icons/file-text";
import LogOut from "lucide-react-native/icons/log-out";
import Plus from "lucide-react-native/icons/plus";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Tag from "lucide-react-native/icons/tag";
import Users from "lucide-react-native/icons/users";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { AccountMenuCard } from "../features/account/account-menu";
import { NotificationBell } from "../features/notifications/notification-bell";
import { canEditWorkspaceSettings } from "../features/settings/permissions";
import { SettingsMenuGroups } from "../features/settings/settings-menu";
import { useConfirmSignOut } from "../features/shared/confirm-sign-out";
import { usePushEnrollment } from "../features/shared/push-enrollment-context";
import { forkFeatureEffect } from "../features/shared/ui-effect";
import { syncBadge } from "../features/sync/sync-model";
import { useSyncStatus } from "../features/sync/use-sync-status";
import { useI18n } from "../i18n/i18n-provider";
import { navigate, openWorkspaceSync } from "../navigation/routes";
import { useSession } from "../session/session-provider";
import { useTheme } from "../theme/theme-provider";
import {
  Badge,
  Button,
  Card,
  IconButton,
  type IconComponent,
  ListRow,
  LocaleSelect,
  Screen,
  Section,
  SplitRow,
  Text,
  TextField,
  useWindowSizeClass,
} from "../ui";
import { useWorkspace } from "../workspace/workspace-provider";
import { filterWorkspaces, hiddenTabItems, type MoreNavItem, roleLabelKey } from "./more-model";

const HIDDEN_TAB_ICON: Readonly<Record<string, IconComponent>> = {
  bankMovements: ArrowUpDown,
  contacts: Users,
  templates: FileSpreadsheet,
  priceList: Tag,
  reports: BarChart3,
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

function HiddenTabsGrid({ items }: { readonly items: ReadonlyArray<MoreNavItem> }) {
  const { t } = useI18n();
  const theme = useTheme();
  const rows = Arr.chunksOf(items, 2);

  return (
    <Section title={t("mobile.shell.workspace")}>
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

/** The compact-layout Sync row: the same count as the More dock badge, opening the Sync screen. */
function SyncRow() {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const badge = syncBadge(useSyncStatus());
  return (
    <Card>
      <ListRow
        testID="more-sync"
        leading={RefreshCw}
        title={t("mobile.sync.title")}
        badge={
          badge === undefined ? undefined : (
            <Badge tone={badge.blocked ? "danger" : "info"} label={String(badge.count)} />
          )
        }
        onPress={() => openWorkspaceSync({ ws: workspace.slug })}
        chevron
      />
    </Card>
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

  return (
    <Section
      title={t("settings.title")}
      action={
        isAdminOrOwner ? undefined : <Badge label={t("common.state.readOnly")} tone="neutral" />
      }
    >
      <View className="gap-4">
        {includeAccount && <AccountSettingsGroupCard />}
        <SettingsMenuGroups testIdPrefix="more-settings" />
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

  return (
    <Screen
      title={t("shell.nav.more")}
      onRefresh={reload}
      actions={
        <View className="flex-row items-center gap-2">
          <IconButton
            icon={LogOut}
            label={t("common.action.signOut")}
            onPress={handleSignOut}
            disabled={signingOut}
            testID="more-sign-out"
          />
          <NotificationBell />
        </View>
      }
    >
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
          <SyncRow />
          <HiddenTabsGrid items={hiddenTabs} />
          <LanguageSection />
        </>
      )}

      <MoreSettings includeAccount={!isWide} />
    </Screen>
  );
}
