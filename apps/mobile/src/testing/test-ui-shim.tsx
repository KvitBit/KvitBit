/**
 * DOM-safe UI kit stand-in for `clientRoot` screen integration tests under Happy DOM.
 * Keeps `src/ui/button.tsx` and `src/ui/surface.tsx` untouched for `kit.test.tsx`, while allowing
 * full screen components with `useEffect`/`useRemote`/`ApiProvider` to render in react-dom without
 * React Native array/function `style` prop errors.
 */
import {
  type CurrencyCode,
  ISO_CURRENCY_OPTIONS,
  isIsoCurrencyCode,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { type ReactNode, useState } from "react";
import { useI18n } from "../i18n/i18n-provider";
import { localeChoices } from "../i18n/locale-choices";
import { useWindowSizeClass } from "../ui/layout";
import type { LocaleSelectProps } from "../ui/locale-select";
import { localeSelectModel } from "../ui/locale-select-model";
import { useOverlay } from "../ui/overlay";
import { RemoteView } from "../ui/remote-view";
import { contentMaxWidth, space, touchTarget } from "../ui/tokens";

function Button(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly testID?: string;
}) {
  return (
    <button
      type="button"
      data-testid={props.testID}
      disabled={props.disabled === true || props.busy === true}
      onClick={() => {
        if (props.disabled !== true && props.busy !== true) props.onPress();
      }}
    >
      {props.label}
    </button>
  );
}

function IconButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly testID?: string;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      disabled={props.disabled === true}
      onClick={props.onPress}
      data-testid={props.testID}
    >
      {props.label}
    </button>
  );
}

function SegmentedChoice<T extends string>(props: {
  readonly label?: string;
  readonly value: T | null;
  readonly choices: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly onChange: (value: T) => void;
}) {
  return (
    <div>
      {props.label !== undefined && <span>{props.label}</span>}
      {Arr.map(props.choices, (c) => (
        <button
          key={c.value}
          type="button"
          aria-pressed={c.value === props.value}
          onClick={() => props.onChange(c.value)}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

function SearchableSelect<T extends string>(props: {
  readonly label: string;
  readonly value: T | null;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly onChange: (value: T) => void;
  readonly placeholder?: string | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
}) {
  const [query, setQuery] = useState("");
  const current = Option.getOrUndefined(
    Arr.findFirst(props.options, (option) => option.value === props.value),
  );
  const q = Str.toLowerCase(Str.trim(query));
  const filtered =
    q === ""
      ? props.options
      : Arr.filter(
          props.options,
          (option) =>
            Str.includes(q)(Str.toLowerCase(option.value)) ||
            Str.includes(q)(Str.toLowerCase(option.label)),
        );
  return (
    <div data-testid={props.testID}>
      <span>{props.label}</span>
      <select
        aria-label={props.label}
        disabled={props.disabled === true}
        value={props.value ?? ""}
        onChange={(event) => {
          const match = Option.getOrUndefined(
            Arr.findFirst(props.options, (option) => option.value === event.target.value),
          );
          if (match !== undefined) props.onChange(match.value);
        }}
      >
        {Arr.map(filtered, (option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <input
        type="search"
        aria-label={`${props.label} search`}
        placeholder={props.searchPlaceholder ?? current?.label ?? props.placeholder}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
    </div>
  );
}

/** Runs the real `localeSelectModel` over the shim select, so the "no language" mapping is tested. */
function LocaleSelect(props: LocaleSelectProps) {
  const { t } = useI18n();
  const model = localeSelectModel(localeChoices(t))(props);
  return (
    <SearchableSelect
      label={props.label}
      value={model.value}
      options={model.options}
      onChange={model.onChange}
      disabled={props.disabled}
      testID={props.testID}
    />
  );
}

function CurrencySelect(props: {
  readonly label: string;
  readonly value: CurrencyCode | string | null;
  readonly onChange: (currency: CurrencyCode) => void;
  readonly disabled?: boolean;
  readonly testID?: string;
}) {
  const selected = props.value !== null && isIsoCurrencyCode(props.value) ? props.value : null;
  return (
    <SearchableSelect<CurrencyCode>
      label={props.label}
      value={selected}
      options={ISO_CURRENCY_OPTIONS}
      onChange={props.onChange}
      disabled={props.disabled}
      testID={props.testID}
    />
  );
}

function SwitchRow(props: {
  readonly label: string;
  readonly description?: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly disabled?: boolean;
}) {
  return (
    <label>
      <span>{props.label}</span>
      {props.description !== undefined && <span>{props.description}</span>}
      <input
        type="checkbox"
        checked={props.value}
        disabled={props.disabled === true}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  );
}

function TextField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly onBlur?: () => void;
  readonly error?: string | null;
  readonly supporting?: string;
  readonly disabled?: boolean;
  readonly trailing?: ReactNode;
  readonly action?: ReactNode;
  readonly testID?: string;
  readonly placeholder?: string;
}) {
  return (
    <div>
      <span>{props.label}</span>
      <input
        data-testid={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled === true}
        onChange={(e) => props.onChangeText(e.target.value)}
        onBlur={props.onBlur}
      />
      {props.trailing}
      {props.action}
      {(props.error ?? "") !== "" && <span>{props.error}</span>}
      {(props.supporting ?? "") !== "" && <span>{props.supporting}</span>}
    </div>
  );
}

const clearLabel = "Clear";

function DateField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onBlur?: () => void;
  readonly error?: string | null;
  readonly supporting?: string;
  readonly disabled?: boolean;
  readonly clearable?: boolean;
  readonly minDate?: string;
  readonly maxDate?: string;
  readonly testID?: string;
  readonly placeholder?: string;
}) {
  return (
    <div>
      <span>{props.label}</span>
      <input
        type="date"
        aria-label={props.label}
        data-testid={props.testID}
        value={props.value}
        min={props.minDate}
        max={props.maxDate}
        placeholder={props.placeholder}
        disabled={props.disabled === true}
        onChange={(e) => props.onChange(e.target.value)}
        onBlur={props.onBlur}
      />
      {props.clearable === true && props.value !== "" && props.disabled !== true && (
        <button
          type="button"
          data-testid={props.testID === undefined ? undefined : `${props.testID}-clear`}
          onClick={() => {
            props.onChange("");
            props.onBlur?.();
          }}
        >
          {clearLabel}
        </button>
      )}
      {(props.error ?? "") !== "" && <span>{props.error}</span>}
      {(props.supporting ?? "") !== "" && <span>{props.supporting}</span>}
    </div>
  );
}

function TimeField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onBlur?: () => void;
  readonly error?: string | null;
  readonly supporting?: string;
  readonly disabled?: boolean;
  readonly testID?: string;
  readonly placeholder?: string;
}) {
  return (
    <div>
      <span>{props.label}</span>
      <input
        type="time"
        aria-label={props.label}
        data-testid={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled === true}
        onChange={(e) => props.onChange(e.target.value)}
        onBlur={props.onBlur}
      />
      {(props.error ?? "") !== "" && <span>{props.error}</span>}
      {(props.supporting ?? "") !== "" && <span>{props.supporting}</span>}
    </div>
  );
}

function Icon() {
  return null;
}

function InfoHint(props: {
  readonly text: string;
  readonly label?: string;
  readonly testID?: string;
}) {
  const [open, setOpen] = useState<boolean>(false);
  const expanded = open === true;
  return (
    <span>
      <button
        type="button"
        aria-label={props.label ?? props.text}
        aria-expanded={expanded}
        data-testid={props.testID}
        onClick={() => setOpen((current) => !current)}
      >
        {props.label ?? props.text}
      </button>
      {expanded && <span role="tooltip">{props.text}</span>}
    </span>
  );
}

function OverlayProvider(props: { readonly children: ReactNode }) {
  return <>{props.children}</>;
}

function AppBar(props: { readonly title?: string; readonly actions?: ReactNode }) {
  return (
    <div>
      <span>{props.title ?? ""}</span>
      {props.actions}
    </div>
  );
}

const refreshLabel = "Refresh screen";

function Screen(props: {
  readonly onRefresh?: () => void;
  readonly title?: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}) {
  return (
    <div>
      {props.title !== undefined && <h1>{props.title}</h1>}
      {props.onRefresh !== undefined && (
        <button type="button" onClick={props.onRefresh}>
          {refreshLabel}
        </button>
      )}
      {props.actions}
      {props.children}
      {props.footer}
    </div>
  );
}

function Badge(props: { readonly label: string }) {
  return <span>{props.label}</span>;
}

function Banner(props: {
  readonly text: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}) {
  return (
    <div role="alert">
      <span>{props.text}</span>
      {props.action !== undefined && (
        <button type="button" onClick={props.action.onPress}>
          {props.action.label}
        </button>
      )}
    </div>
  );
}

function Card(props: { readonly children: ReactNode; readonly onPress?: () => void }) {
  return props.onPress !== undefined ? (
    <button type="button" onClick={props.onPress}>
      {props.children}
    </button>
  ) : (
    <div>{props.children}</div>
  );
}

function EmptyState(props: {
  readonly title: string;
  readonly body?: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
}) {
  return (
    <div>
      <span>{props.title}</span>
      {props.body !== undefined && <span>{props.body}</span>}
      {props.action !== undefined && (
        <button type="button" onClick={props.action.onPress}>
          {props.action.label}
        </button>
      )}
    </div>
  );
}

function MetaLine(props: { readonly parts: ReadonlyArray<string> }) {
  const items = Arr.filter(props.parts, (part) => Str.trim(part) !== "");
  return items.length === 0 ? null : <span>{Arr.join(items, " · ")}</span>;
}

function ListRow(props: {
  readonly title: string;
  readonly subtitle?: string | ReadonlyArray<string>;
  readonly trailing?: string;
  readonly trailingSub?: string;
  readonly badge?: ReactNode;
  readonly onPress?: () => void;
  readonly testID?: string;
}) {
  let subtitle: ReactNode = null;
  if (props.subtitle !== undefined) {
    subtitle = Predicate.isString(props.subtitle) ? (
      <span>{props.subtitle}</span>
    ) : (
      <MetaLine parts={props.subtitle} />
    );
  }
  return (
    <div data-testid={props.testID}>
      {props.onPress !== undefined ? (
        <button type="button" onClick={props.onPress}>
          <span>{props.title}</span>
          {subtitle}
          {props.trailing !== undefined && <span>{props.trailing}</span>}
          {props.trailingSub !== undefined && <span>{props.trailingSub}</span>}
          {props.badge}
        </button>
      ) : (
        <>
          <span>{props.title}</span>
          {subtitle}
          {props.trailing !== undefined && <span>{props.trailing}</span>}
          {props.trailingSub !== undefined && <span>{props.trailingSub}</span>}
          {props.badge}
        </>
      )}
    </div>
  );
}

function Loading(props: { readonly label?: string }) {
  return <div>{props.label ?? "Loading"}</div>;
}

function Skeleton() {
  return <div aria-hidden="true" />;
}

function ListSkeleton(props: { readonly label?: string }) {
  return <div role="progressbar" aria-label={props.label} />;
}

function DashboardOverviewSkeleton(props: { readonly label?: string }) {
  return <div role="progressbar" aria-label={props.label} />;
}

function ScreenSkeleton(props: { readonly label?: string }) {
  return <div role="progressbar" aria-label={props.label} />;
}

function Section(props: {
  readonly title?: string;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <section>
      {props.title !== undefined && <h2>{props.title}</h2>}
      {props.action}
      {props.children}
    </section>
  );
}

function Text(props: { readonly children?: ReactNode; readonly testID?: string }) {
  return <span data-testid={props.testID}>{props.children}</span>;
}

function SearchField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly clearLabel: string;
  readonly placeholder?: string;
  readonly testID?: string;
}) {
  return (
    <div>
      <input
        aria-label={props.label}
        data-testid={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChangeText(e.target.value)}
      />
      {props.value !== "" && (
        <button type="button" aria-label={props.clearLabel} onClick={() => props.onChangeText("")}>
          {props.clearLabel}
        </button>
      )}
    </div>
  );
}

function FilterChip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly tone?: "neutral" | "overdue";
  readonly kind?: "toggle" | "picker" | "remove";
  readonly expanded?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}) {
  return (
    <button
      type="button"
      data-testid={props.testID}
      data-tone={props.tone ?? "neutral"}
      data-kind={props.kind ?? "toggle"}
      aria-expanded={props.kind === "picker" ? props.expanded === true : undefined}
      aria-label={props.accessibilityLabel ?? props.label}
      aria-pressed={props.selected}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  );
}

function FilterMenuButton(props: {
  readonly label: string;
  readonly count: number;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  return (
    <button
      type="button"
      data-testid={props.testID}
      aria-label={props.label}
      onClick={props.onPress}
    >
      {props.count > 0 && (
        <span data-testid={`${props.testID ?? "filters"}-count`}>{props.count}</span>
      )}
    </button>
  );
}

function FilterChipRow(props: { readonly children: ReactNode; readonly testID?: string }) {
  return <div data-testid={props.testID}>{props.children}</div>;
}

function FilterSheet(props: {
  readonly visible: boolean;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly headerAction?: ReactNode;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  if (!props.visible) return null;
  return (
    <div role="dialog" aria-label={props.title} data-testid={props.testID}>
      <span>{props.title}</span>
      {props.headerAction}
      <button type="button" aria-label={props.closeLabel} onClick={props.onClose}>
        {props.closeLabel}
      </button>
      {props.children}
      {props.footer}
    </div>
  );
}

export const uiShim = {
  ChoiceList: SegmentedChoice,
  FilterChip,
  FilterChipRow,
  FilterMenuButton,
  FilterSheet,
  SearchField,
  useWindowSizeClass,
  Button,
  CurrencySelect,
  DateField,
  IconButton,
  LocaleSelect,
  SearchableSelect,
  SegmentedChoice,
  SwitchRow,
  TextField,
  TimeField,
  Icon,
  InfoHint,
  useOverlay,
  OverlayProvider,
  RemoteView,
  AppBar,
  Screen,
  Badge,
  Banner,
  Card,
  EmptyState,
  ListRow,
  MetaLine,
  ListSkeleton,
  Loading,
  DashboardOverviewSkeleton,
  ScreenSkeleton,
  Skeleton,
  Section,
  Text,
  textStyle: () => ({}),
  contentMaxWidth,
  space,
  touchTarget,
};
