import type { SettingsSection } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";

type SettingsNavLabelKey = `settings.nav.${SettingsSection}`;

export interface SettingsNavItem {
  readonly section: SettingsSection;
  readonly labelKey: SettingsNavLabelKey;
  readonly ownerOnly?: boolean;
}

export type SettingsGroupId = "business" | "documents" | "team" | "system";

export interface SettingsNavGroup {
  readonly id: SettingsGroupId;
  readonly items: ReadonlyArray<SettingsNavItem>;
}

export const SETTINGS_NAV_GROUPS: ReadonlyArray<SettingsNavGroup> = [
  {
    id: "business",
    items: [
      { section: "issuingEntity", labelKey: "settings.nav.issuingEntity" },
      { section: "taxRegime", labelKey: "settings.nav.taxRegime" },
      { section: "bankAccounts", labelKey: "settings.nav.bankAccounts" },
      { section: "branding", labelKey: "settings.nav.branding" },
    ],
  },
  {
    id: "documents",
    items: [
      { section: "numbering", labelKey: "settings.nav.numbering" },
      { section: "documentDefaults", labelKey: "settings.nav.documentDefaults" },
      { section: "reminders", labelKey: "settings.nav.reminders" },
      { section: "notifications", labelKey: "settings.nav.notifications" },
    ],
  },
  {
    id: "team",
    items: [
      { section: "team", labelKey: "settings.nav.team" },
      { section: "addressBooks", labelKey: "settings.nav.addressBooks" },
      { section: "apiKeys", labelKey: "settings.nav.apiKeys" },
      { section: "connectedApps", labelKey: "settings.nav.connectedApps" },
    ],
  },
  {
    id: "system",
    items: [
      { section: "importData", labelKey: "settings.nav.importData" },
      { section: "dangerZone", labelKey: "settings.nav.dangerZone", ownerOnly: true },
      { section: "about", labelKey: "settings.nav.about" },
    ],
  },
];

export const SETTINGS_NAV_ITEMS: ReadonlyArray<SettingsNavItem> = Arr.flatMap(
  SETTINGS_NAV_GROUPS,
  (group) => group.items,
);

/** Sections with no mobile screen yet (capability gaps in capabilities.ts); kept out of the list. */
export const WEB_ONLY_SETTINGS: ReadonlyArray<SettingsSection> = ["taxProfile"];
