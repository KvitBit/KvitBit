import type { WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import Bell from "lucide-react-native/icons/bell";
import MonitorSmartphone from "lucide-react-native/icons/monitor-smartphone";
import Palette from "lucide-react-native/icons/palette";
import Shield from "lucide-react-native/icons/shield";
import User from "lucide-react-native/icons/user";
import { useI18n } from "../../i18n/i18n-provider";
import { openWorkspaceAccount } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import { Card, type IconComponent, ListRow } from "../../ui";
import { ACCOUNT_MENU_TABS, type AccountTab, accountTabTitleKey } from "./account-tab";

const ACCOUNT_TAB_ICON: Readonly<Record<Exclude<AccountTab, "danger">, IconComponent>> = {
  profile: User,
  appearance: Palette,
  security: Shield,
  sessions: MonitorSmartphone,
  notifications: Bell,
};

export function AccountMenuCard(props: {
  readonly ws: WorkspaceSlug;
  readonly testIdPrefix: string;
}) {
  const { t } = useI18n();
  const { state } = useSession();
  const email = state.status === "signed-in" ? state.user.email : undefined;

  return (
    <Card density="list">
      {Arr.map(ACCOUNT_MENU_TABS, (tab) => (
        <ListRow
          key={tab}
          testID={`${props.testIdPrefix}-${tab}`}
          leading={ACCOUNT_TAB_ICON[tab]}
          title={t(accountTabTitleKey(tab))}
          {...(tab === "profile" && email !== undefined ? { subtitle: email } : {})}
          onPress={() => openWorkspaceAccount({ ws: props.ws, tab })}
        />
      ))}
    </Card>
  );
}
