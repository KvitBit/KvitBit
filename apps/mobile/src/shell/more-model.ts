import type { Role, WorkspaceSlug, WorkspaceSummary } from "@kvitbit/domain/contract";
import { Period, type Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

export {
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS,
  type SettingsGroupId,
  type SettingsNavGroup,
  type SettingsNavItem,
  WEB_ONLY_SETTINGS,
} from "../features/settings/settings-nav";

type HiddenTabLabelKey =
  | "shell.nav.bankMovements"
  | "shell.nav.contacts"
  | "shell.nav.templates"
  | "shell.nav.priceList"
  | "shell.nav.reports";
export type RoleLabelKey = `enum.role.${Role}`;

export interface MoreNavItem {
  readonly id: string;
  readonly labelKey: HiddenTabLabelKey;
  readonly route: Route;
}

const currentYearPeriod = (now: Date = DateTime.toDateUtc(DateTime.nowUnsafe())): Period =>
  Period.make(String(now.getFullYear()));

export const hiddenTabItems = ({
  ws,
  now = DateTime.toDateUtc(DateTime.nowUnsafe()),
}: {
  readonly ws: WorkspaceSlug;
  readonly now?: Date;
}): ReadonlyArray<MoreNavItem> => [
  {
    id: "bankMovements",
    labelKey: "shell.nav.bankMovements",
    route: { _tag: "BankMovements", ws, query: {} },
  },
  { id: "contacts", labelKey: "shell.nav.contacts", route: { _tag: "Contacts", ws, query: {} } },
  { id: "templates", labelKey: "shell.nav.templates", route: { _tag: "Templates", ws } },
  { id: "priceList", labelKey: "shell.nav.priceList", route: { _tag: "PriceList", ws } },
  {
    id: "reports",
    labelKey: "shell.nav.reports",
    route: { _tag: "Reports", ws, report: "revenue", period: currentYearPeriod(now) },
  },
];

export const filterWorkspaces: {
  (query: string): (workspaces: ReadonlyArray<WorkspaceSummary>) => ReadonlyArray<WorkspaceSummary>;
  (workspaces: ReadonlyArray<WorkspaceSummary>, query: string): ReadonlyArray<WorkspaceSummary>;
} = Fn.dual(
  2,
  (workspaces: ReadonlyArray<WorkspaceSummary>, query: string): ReadonlyArray<WorkspaceSummary> => {
    const q = Str.toLowerCase(Str.trim(query));
    if (q === "") return workspaces;
    return Arr.filter(
      workspaces,
      (w) => Str.includes(q)(Str.toLowerCase(w.name)) || Str.includes(q)(Str.toLowerCase(w.slug)),
    );
  },
);

export const roleLabelKey = (role: Role): RoleLabelKey => `enum.role.${role}`;
