/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Language control shared by the top bar and public header.
 */
import { byLocale, type Localized } from "@kvitbit/domain";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n } from "@kvitbit/ui-port";
import type { Markup } from "../ui/html";
import { Select } from "../ui/kit";
import { localeOptions } from "./locales";
import type { Prefs } from "./prefs";

const LANGUAGE_LABEL: Localized<string> = {
  cs: "Jazyk",
  en: "Language",
  pl: "Język",
  sk: "Jazyk",
  uk: "Мова",
  vi: "Ngôn ngữ",
};

const LocaleSelect = ({
  prefs,
  onChange,
}: {
  readonly prefs: Prefs;
  readonly onChange: (p: Prefs) => Action;
}): Markup => (
  <Select
    {...{
      id: "kb-locale",
      label: byLocale(prefs.locale, LANGUAGE_LABEL),
      value: prefs.locale,
      options: localeOptions,
      onChange: (v: string) => (I18n.isLocale(v) ? onChange({ ...prefs, locale: v }) : undefined),
      compact: true,
    }}
  />
);

/** Top-bar cluster: language selector. */
export const CompactPrefs = ({
  prefs,
  onChange,
}: {
  readonly prefs: Prefs;
  readonly onChange: (p: Prefs) => Action;
}): Markup => (
  <div class="flex items-center gap-1.5">
    <LocaleSelect prefs={prefs} onChange={onChange} />
  </div>
);
