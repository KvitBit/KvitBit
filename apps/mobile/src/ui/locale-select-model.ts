import type { Locale } from "@kvitbit/ui-port/i18n";
import type { LocaleChoice } from "../i18n/locale-choices";
import type { Choice } from "./controls";

/** Option value standing for "no language"; never a Locale. */
const NO_LOCALE = "";
export type LocaleOption = Locale | typeof NO_LOCALE;

/** A leading choice that clears the language, such as "Workspace default". */
export interface LocaleClearChoice {
  readonly label: string;
  readonly onSelect: () => void;
}

export interface LocaleValueProps {
  /** null selects `clear` when given, else shows the placeholder. */
  readonly value: Locale | null;
  readonly onChange: (locale: Locale) => void;
  readonly clear?: LocaleClearChoice | undefined;
}

export interface LocaleSelectModel {
  readonly value: LocaleOption;
  readonly options: ReadonlyArray<Choice<LocaleOption>>;
  readonly onChange: (next: LocaleOption) => void;
}

/** Maps a language value onto select options, with the optional clear choice first. */
export const localeSelectModel =
  (locales: ReadonlyArray<LocaleChoice>) =>
  (props: LocaleValueProps): LocaleSelectModel => {
    const clear = props.clear;
    return {
      value: props.value ?? NO_LOCALE,
      options:
        clear === undefined ? locales : [{ value: NO_LOCALE, label: clear.label }, ...locales],
      onChange: (next) => (next === NO_LOCALE ? clear?.onSelect() : props.onChange(next)),
    };
  };
