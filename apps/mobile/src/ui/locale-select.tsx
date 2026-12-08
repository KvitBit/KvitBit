import { useMemo } from "react";
import { useI18n } from "../i18n/i18n-provider";
import { localeChoices } from "../i18n/locale-choices";
import { type LocaleOption, type LocaleValueProps, localeSelectModel } from "./locale-select-model";
import { SearchableSelect } from "./searchable-select";

export interface LocaleSelectProps extends LocaleValueProps {
  readonly label: string;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  /** Keeps the label for screen readers only, e.g. under a section already titled "Language". */
  readonly hideLabel?: boolean | undefined;
  /** Lists the languages under the field; set it inside another Modal (see `SearchableSelect`). */
  readonly inline?: boolean | undefined;
}

/** Language dropdown over every supported Locale (`localeChoices`), so new locales appear here. */
export function LocaleSelect(props: LocaleSelectProps) {
  const { t } = useI18n();
  const locales = useMemo(() => localeChoices(t), [t]);
  const model = localeSelectModel(locales)(props);
  return (
    <SearchableSelect<LocaleOption>
      label={props.label}
      value={model.value}
      options={model.options}
      onChange={model.onChange}
      placeholder={props.placeholder}
      disabled={props.disabled}
      testID={props.testID}
      inline={props.inline}
      hideLabel={props.hideLabel}
      searchable={false}
    />
  );
}
