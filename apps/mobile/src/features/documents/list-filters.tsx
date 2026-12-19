import type { Translator } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Clock from "lucide-react-native/icons/clock";
import Funnel from "lucide-react-native/icons/funnel";
import X from "lucide-react-native/icons/x";
import { useState } from "react";
import { View } from "react-native";
import {
  Button,
  type Choice,
  ChoiceList,
  FilterChip,
  FilterChipRow,
  FilterMenuButton,
  FilterSheet,
  SearchField,
  SegmentedChoice,
  SwitchRow,
  useWindowSizeClass,
} from "../../ui";
import {
  choiceLabel,
  type DocumentFilterChoices,
  type DocumentFilters,
  documentFilterChoices,
  type HiddenFilterChip,
  hiddenFilterChips,
  routeFilterChips,
} from "./list-filter-state";

type T = Translator["t"];

interface FilterBarProps {
  readonly filters: DocumentFilters;
  readonly choices: DocumentFilterChoices;
  readonly t: T;
}

/**
 * Documents filters: an inline pill bar on wide windows, search + funnel sheet + quick chips on
 * phones. `resultCount` is the exact match count when every page is loaded.
 */
export function DocumentFilterBar(props: {
  readonly filters: DocumentFilters;
  readonly t: T;
  readonly resultCount: number | undefined;
}) {
  const { isWide } = useWindowSizeClass();
  const choices = documentFilterChoices(props.t);
  return isWide ? (
    <WideFilterBar filters={props.filters} choices={choices} t={props.t} />
  ) : (
    <CompactFilterBar
      filters={props.filters}
      choices={choices}
      t={props.t}
      resultCount={props.resultCount}
    />
  );
}

function DocumentSearch({
  filters,
  t,
  className,
}: Omit<FilterBarProps, "choices"> & {
  readonly className: string;
}) {
  return (
    <SearchField
      label={t("documents.list.search")}
      placeholder={t("common.action.search")}
      value={filters.search}
      onChangeText={filters.setSearch}
      clearLabel={t("common.action.clear")}
      testID="documents-search-input"
      className={className}
    />
  );
}

function OverdueChip({
  filters,
  t,
  testID,
}: Omit<FilterBarProps, "choices"> & {
  readonly testID: string;
}) {
  const active = filters.overdue === true;
  return (
    <FilterChip
      label={t("enum.badge.overdue")}
      tone="overdue"
      icon={Clock}
      selected={active}
      onPress={() => filters.setOverdue(active ? undefined : true)}
      testID={testID}
    />
  );
}

function RemovableChips({
  chips,
  t,
}: {
  readonly chips: ReadonlyArray<HiddenFilterChip>;
  readonly t: T;
}) {
  return Arr.map(chips, (chip) => (
    <FilterChip
      key={chip.key}
      label={chip.label}
      selected
      kind="remove"
      trailingIcon={X}
      accessibilityLabel={t("documents.list.filter.remove", { label: chip.label })}
      onPress={chip.clear}
      testID={`documents-filter-remove-${chip.key}`}
    />
  ));
}

function WideFilterBar({ filters, choices, t }: FilterBarProps) {
  return (
    <View className="flex-row flex-wrap items-center gap-2">
      <DocumentSearch filters={filters} t={t} className="min-w-40 max-w-60 flex-1" />
      <FilterPicker
        label={t("common.field.type")}
        value={filters.kind}
        choices={choices.kind}
        onChange={filters.setKind}
        closeLabel={t("common.action.close")}
        testID="documents-filter-kind"
      />
      <FilterPicker
        label={t("documents.list.filter.status")}
        value={filters.status}
        choices={choices.status}
        onChange={filters.setStatus}
        closeLabel={t("common.action.close")}
        testID="documents-filter-status"
      />
      <FilterPicker
        label={t("documents.list.filter.settlement")}
        value={filters.settlement}
        choices={choices.settlement}
        onChange={filters.setSettlement}
        closeLabel={t("common.action.close")}
        testID="documents-filter-settlement"
      />
      <OverdueChip filters={filters} t={t} testID="documents-filter-overdue" />
      <RemovableChips chips={routeFilterChips({ filters, t })} t={t} />
      {filters.hasFilters && (
        <Button
          kind="text"
          label={t("common.action.clearFilters")}
          onPress={filters.clearFilters}
          testID="documents-filter-clear"
        />
      )}
    </View>
  );
}

function FilterPicker<V extends string>(props: {
  readonly label: string;
  readonly value: V;
  readonly choices: ReadonlyArray<Choice<V>>;
  readonly onChange: (value: V) => void;
  readonly closeLabel: string;
  readonly testID: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <FilterChip
        label={`${props.label}: ${choiceLabel({ choices: props.choices, value: props.value })}`}
        selected={props.value !== "all"}
        kind="picker"
        expanded={open}
        trailingIcon={ChevronDown}
        onPress={() => setOpen(true)}
        testID={props.testID}
      />
      <FilterSheet
        visible={open}
        placement="center"
        title={props.label}
        closeLabel={props.closeLabel}
        onClose={() => setOpen(false)}
        testID={`${props.testID}-sheet`}
      >
        <ChoiceList
          value={props.value}
          choices={props.choices}
          onChange={(next) => {
            props.onChange(next);
            setOpen(false);
          }}
        />
      </FilterSheet>
    </>
  );
}

function CompactFilterBar(props: FilterBarProps & { readonly resultCount: number | undefined }) {
  const { filters, t } = props;
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-2">
        <DocumentSearch filters={filters} t={t} className="flex-1" />
        <FilterMenuButton
          icon={Funnel}
          label={t("documents.list.filter.title")}
          count={filters.activeFilterCount}
          onPress={() => setOpen(true)}
          testID="documents-filters-open"
        />
      </View>
      <QuickFilterStrip filters={filters} choices={props.choices} t={t} />
      <FiltersSheet
        visible={open}
        onClose={() => setOpen(false)}
        filters={filters}
        choices={props.choices}
        t={t}
        resultCount={props.resultCount}
      />
    </View>
  );
}

const toggle =
  <V extends string>(current: V, quick: V, set: (value: V | "all") => void) =>
  () =>
    set(current === quick ? "all" : quick);

function QuickFilterStrip({ filters, choices, t }: FilterBarProps) {
  return (
    <FilterChipRow testID="documents-quick-filters">
      <RemovableChips chips={hiddenFilterChips({ filters, choices, t })} t={t} />
      <FilterChip
        label={choiceLabel({ choices: choices.settlement, value: "unpaid" })}
        selected={filters.settlement === "unpaid"}
        onPress={toggle(filters.settlement, "unpaid", filters.setSettlement)}
        testID="documents-quick-unpaid"
      />
      <OverdueChip filters={filters} t={t} testID="documents-quick-overdue" />
      <FilterChip
        label={choiceLabel({ choices: choices.status, value: "draft" })}
        selected={filters.status === "draft"}
        onPress={toggle(filters.status, "draft", filters.setStatus)}
        testID="documents-quick-draft"
      />
      <FilterChip
        label={choiceLabel({ choices: choices.kind, value: "proforma" })}
        selected={filters.kind === "proforma"}
        onPress={toggle(filters.kind, "proforma", filters.setKind)}
        testID="documents-quick-proforma"
      />
    </FilterChipRow>
  );
}

function FiltersSheet({
  visible,
  onClose,
  filters,
  choices,
  t,
  resultCount,
}: FilterBarProps & {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly resultCount: number | undefined;
}) {
  return (
    <FilterSheet
      visible={visible}
      title={t("documents.list.filter.title")}
      closeLabel={t("common.action.close")}
      onClose={onClose}
      testID="documents-filters-sheet"
      headerAction={
        filters.hasNonSearchFilters ? (
          <Button
            kind="text"
            label={t("common.action.reset")}
            onPress={filters.resetFilters}
            testID="documents-filters-reset"
          />
        ) : null
      }
      footer={
        <Button
          kind="filled"
          label={
            resultCount === undefined
              ? t("common.action.apply")
              : t("documents.list.filter.showResults", { count: resultCount })
          }
          onPress={onClose}
          testID="documents-filters-apply"
        />
      }
    >
      <SegmentedChoice
        label={t("common.field.type")}
        value={filters.kind}
        choices={choices.kind}
        onChange={filters.setKind}
      />
      <SegmentedChoice
        label={t("documents.list.filter.status")}
        value={filters.status}
        choices={choices.status}
        onChange={filters.setStatus}
      />
      <SegmentedChoice
        label={t("documents.list.filter.settlement")}
        value={filters.settlement}
        choices={choices.settlement}
        onChange={filters.setSettlement}
      />
      <SwitchRow
        label={t("documents.list.filter.overdue")}
        value={filters.overdue === true}
        onChange={(checked) => filters.setOverdue(checked ? true : undefined)}
      />
    </FilterSheet>
  );
}
