import type { DocumentKind, DocumentSettlement, DocumentStatus } from "@kvitbit/domain/contract";
import { cleanFilters } from "@kvitbit/ui-port/api";
import { enumKey, type Translator } from "@kvitbit/ui-port/i18n";
import type { DocumentListQuery } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Str from "effect/String";
import { useMemo, useState } from "react";
import type { Choice } from "../../ui";

export type FilterValue<T extends string> = T | "all";

export function useDocumentFilters(initialQuery: DocumentListQuery) {
  const [search, setSearch] = useState(initialQuery.text ?? "");
  const [kind, setKind] = useState<FilterValue<DocumentKind>>(initialQuery.kind ?? "all");
  const [status, setStatus] = useState<FilterValue<DocumentStatus>>(initialQuery.status ?? "all");
  const [settlement, setSettlement] = useState<FilterValue<DocumentSettlement>>(
    initialQuery.settlement ?? "all",
  );
  const [overdue, setOverdue] = useState(initialQuery.overdue);
  const [routeFilters, setRouteFilters] = useState(() =>
    cleanFilters({ contact: initialQuery.contact, from: initialQuery.from, to: initialQuery.to }),
  );

  const trimmedSearch = Str.trim(search);

  const query = useMemo<DocumentListQuery>(
    () =>
      cleanFilters({
        ...routeFilters,
        text: trimmedSearch,
        kind: kind === "all" ? undefined : kind,
        status: status === "all" ? undefined : status,
        settlement: settlement === "all" ? undefined : settlement,
        overdue,
      }),
    [routeFilters, trimmedSearch, kind, status, settlement, overdue],
  );
  const queryKeys = EffectRecord.keys<string, DocumentListQuery[keyof DocumentListQuery]>(query);
  // Route-only filters (contact, period) count for reset but have no chip of their own.
  const activeFilterCount = Arr.filter(
    [kind !== "all", status !== "all", settlement !== "all", overdue === true],
    (active) => active,
  ).length;

  /** Resets everything the filters sheet controls, keeping the search text. */
  const resetFilters = () => {
    setKind("all");
    setStatus("all");
    setSettlement("all");
    setOverdue(undefined);
    setRouteFilters({});
  };

  const clearFilters = () => {
    setSearch("");
    resetFilters();
  };

  return {
    query,
    hasFilters: queryKeys.length > 0,
    hasNonSearchFilters: Arr.some(queryKeys, (key) => key !== "text"),
    activeFilterCount,
    clearFilters,
    resetFilters,
    search,
    setSearch,
    kind,
    setKind,
    status,
    setStatus,
    settlement,
    setSettlement,
    overdue,
    setOverdue,
  };
}

export type DocumentFilters = ReturnType<typeof useDocumentFilters>;

export interface DocumentFilterChoices {
  readonly kind: ReadonlyArray<Choice<FilterValue<DocumentKind>>>;
  readonly status: ReadonlyArray<Choice<FilterValue<DocumentStatus>>>;
  readonly settlement: ReadonlyArray<Choice<FilterValue<DocumentSettlement>>>;
}

const KINDS: ReadonlyArray<DocumentKind> = [
  "invoice",
  "proforma",
  "payment_tax_document",
  "credit_note",
];
const STATUSES: ReadonlyArray<DocumentStatus> = ["draft", "issued", "cancelled"];
const SETTLEMENTS: ReadonlyArray<DocumentSettlement> = [
  "unpaid",
  "partially_paid",
  "paid",
  "overpaid",
  "credited",
];

export const documentFilterChoices = (t: Translator["t"]): DocumentFilterChoices => {
  const all = { value: "all", label: t("common.state.all") } as const;
  return {
    kind: [
      all,
      ...Arr.map(KINDS, (value) => ({
        value,
        label: t(enumKey({ name: "documentKindPlural", value })),
      })),
    ],
    status: [
      all,
      ...Arr.map(STATUSES, (value) => ({
        value,
        label: t(enumKey({ name: "documentStatus", value })),
      })),
    ],
    settlement: [
      all,
      ...Arr.map(SETTLEMENTS, (value) => ({
        value,
        label: t(enumKey({ name: "settlement", value })),
      })),
    ],
  };
};

export const choiceLabel = <T extends string>({
  choices,
  value,
}: {
  readonly choices: ReadonlyArray<Choice<T>>;
  readonly value: T;
}) =>
  Option.getOrElse(
    Option.map(
      Arr.findFirst(choices, (choice) => choice.value === value),
      (choice) => choice.label,
    ),
    () => value,
  );

export interface HiddenFilterChip {
  readonly key: "kind" | "status" | "settlement";
  readonly label: string;
  readonly clear: () => void;
}

const hiddenChip = <T extends string>(
  key: HiddenFilterChip["key"],
  value: FilterValue<T>,
  quick: T,
  choices: ReadonlyArray<Choice<FilterValue<T>>>,
  clear: () => void,
): ReadonlyArray<HiddenFilterChip> =>
  value === "all" || value === quick
    ? []
    : [{ key, label: choiceLabel({ choices, value }), clear }];

/** Sheet-only filter values that no quick chip shows, surfaced as removable chips. */
export const hiddenFilterChips = ({
  filters,
  choices,
}: {
  readonly filters: DocumentFilters;
  readonly choices: DocumentFilterChoices;
}): ReadonlyArray<HiddenFilterChip> => [
  ...hiddenChip("kind", filters.kind, "proforma", choices.kind, () => filters.setKind("all")),
  ...hiddenChip("status", filters.status, "draft", choices.status, () => filters.setStatus("all")),
  ...hiddenChip("settlement", filters.settlement, "unpaid", choices.settlement, () =>
    filters.setSettlement("all"),
  ),
];
