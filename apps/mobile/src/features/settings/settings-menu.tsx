import { canManageWebhooks, type SettingsSection } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { router } from "expo-router";
import AlarmClock from "lucide-react-native/icons/alarm-clock";
import BellRing from "lucide-react-native/icons/bell-ring";
import BookUser from "lucide-react-native/icons/book-user";
import Building2 from "lucide-react-native/icons/building-complex";
import FileInput from "lucide-react-native/icons/file-input";
import FileText from "lucide-react-native/icons/file-text";
import Hash from "lucide-react-native/icons/hash";
import Info from "lucide-react-native/icons/info";
import Key from "lucide-react-native/icons/key";
import Landmark from "lucide-react-native/icons/landmark";
import Palette from "lucide-react-native/icons/palette";
import Plug from "lucide-react-native/icons/plug";
import ReceiptText from "lucide-react-native/icons/receipt-text";
import AlertTriangle from "lucide-react-native/icons/triangle-exclamation-point";
import Users from "lucide-react-native/icons/users";
import Webhook from "lucide-react-native/icons/webhook";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { Card, type IconComponent, ListRow, SplitRow, Text } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import {
  SETTINGS_NAV_GROUPS,
  type SettingsGroupId,
  type SettingsNavGroup,
} from "../shell/more-model";
import { canEditWorkspaceSettings } from "./permissions";

const SETTINGS_ICON: Readonly<Record<SettingsSection, IconComponent>> = {
  issuingEntity: Building2,
  taxRegime: ReceiptText,
  taxProfile: ReceiptText,
  bankAccounts: Landmark,
  branding: Palette,
  numbering: Hash,
  documentDefaults: FileText,
  reminders: AlarmClock,
  team: Users,
  addressBooks: BookUser,
  apiKeys: Key,
  notifications: BellRing,
  connectedApps: Plug,
  importData: FileInput,
  dangerZone: AlertTriangle,
  about: Info,
};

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

function SettingsGroupCard({
  group,
  isAdminOrOwner,
  testIdPrefix,
}: {
  readonly group: SettingsNavGroup;
  readonly isAdminOrOwner: boolean;
  readonly testIdPrefix: string;
}) {
  const { workspace } = useWorkspace();
  const { t, local } = useI18n();
  const items = Arr.filter(group.items, (item) => item.section !== "importData" || isAdminOrOwner);

  return (
    <View testID={`${testIdPrefix}-group-${group.id}`} className="gap-1.5">
      <Text variant="labelMedium" color="onSurfaceVariant" className="mx-1">
        {settingsGroupTitle(group.id, local)}
      </Text>
      <Card density="list">
        {Arr.map(items, (item) => (
          <ListRow
            key={item.section}
            testID={`${testIdPrefix}-${item.section}`}
            leading={SETTINGS_ICON[item.section]}
            title={t(item.labelKey)}
            onPress={() =>
              navigate({ _tag: "Settings", ws: workspace.slug, section: item.section })
            }
          />
        ))}
        {group.id === "team" && canManageWebhooks(workspace.role) && (
          <ListRow
            testID={`${testIdPrefix}-webhooks`}
            leading={Webhook}
            title={t("workspace.webhooks.title")}
            onPress={() =>
              router.push({
                pathname: "/w/[ws]/settings/[section]",
                params: { ws: workspace.slug, section: "webhooks" },
              })
            }
          />
        )}
      </Card>
    </View>
  );
}

export function SettingsMenuGroups(props: { readonly testIdPrefix: string }) {
  const { workspace } = useWorkspace();
  const isAdminOrOwner = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const groupPairs = Arr.chunksOf(SETTINGS_NAV_GROUPS, 2);

  return (
    <>
      {Arr.map(groupPairs, (pair) => {
        const [left, right] = pair;
        if (left === undefined) return null;
        if (right === undefined) {
          return (
            <SettingsGroupCard
              key={left.id}
              group={left}
              isAdminOrOwner={isAdminOrOwner}
              testIdPrefix={props.testIdPrefix}
            />
          );
        }
        return (
          <SplitRow
            key={`${left.id}-${right.id}`}
            left={
              <SettingsGroupCard
                group={left}
                isAdminOrOwner={isAdminOrOwner}
                testIdPrefix={props.testIdPrefix}
              />
            }
            right={
              <SettingsGroupCard
                group={right}
                isAdminOrOwner={isAdminOrOwner}
                testIdPrefix={props.testIdPrefix}
              />
            }
          />
        );
      })}
    </>
  );
}
