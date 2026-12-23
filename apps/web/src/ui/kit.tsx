/** @jsxImportSource @kvitbit/effect-ui-jsx */
import type { Action, Children } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { type Markup, withAttributes } from "./html";
import { Icon } from "./icons";
import {
  SyncTabsScroll,
  UiAlertDialog,
  UiAlertDialogBackdrop,
  UiAlertDialogContent,
  UiAlertDialogTitle,
  UiButton,
  UiCheckbox,
  UiCheckboxIndicator,
  UiDialog,
  UiDialogBackdrop,
  UiDialogContent,
  UiDialogTitle,
  UiField,
  UiFieldDescription,
  UiFieldError,
  UiFieldLabel,
  UiInput,
  UiSegmentedControl,
  UiSegmentedControlIndicator,
  UiSegmentedControlItem,
  UiSelect,
  UiSelectContent,
  UiSelectEmpty,
  UiSelectInput,
  UiSelectItem,
  UiSelectItemIndicator,
  UiSelectItemText,
  UiSelectList,
  UiSelectTrigger,
  UiSelectValue,
  UiSeparator,
  UiTabs,
  UiTabsIndicator,
  UiTabsList,
  UiTabsTab,
  UiTextarea,
  UiToggle,
} from "./sdk";
import {
  badgeVariants,
  bannerVariants,
  buttonVariants,
  cardVariants,
  chipVariants,
  cn,
  controlVariants,
  segmentedButtonVariants,
  selectableCardVariants,
  ui,
} from "./styles";

/**
 * Shared JSX components backed by Effect UI and `@ui-sdk/web` custom elements. Pages
 * compose these instead of re-styling raw elements, so every control carries the same Tailwind v4
 * + CVA Material 3 roles, keyboard/focus behavior, ARIA attributes, and agent discoverability.
 * Helpers take already-translated strings; money and dates come pre-formatted from
 * @kvitbit/ui-port/format.
 */

type Child = Markup | string;

export type ButtonVariant = "primary" | "secondary" | "ghost" | "link" | "danger";

export interface ButtonOptions {
  readonly "data-row-primary"?: "true" | undefined;
  readonly label: string;
  readonly onClick?: Action | undefined;
  readonly variant?: ButtonVariant;
  readonly small?: boolean;
  readonly disabled?: boolean;
  readonly ariaDisabled?: boolean;
  readonly busy?: boolean;
  readonly type?: "button" | "submit";
  readonly icon?: Markup;
  readonly trailingIcon?: Markup | undefined;
  readonly ariaLabel?: string | undefined;
  readonly ariaExpanded?: boolean | undefined;
  readonly ariaControls?: string | undefined;
  readonly testId?: string | undefined;
  readonly class?: string | undefined;
}

export const Button = (o: ButtonOptions): Markup => {
  const variant = o.variant ?? "secondary";
  const inactive = o.disabled === true || o.ariaDisabled === true || o.busy === true;
  return (
    <UiButton
      disabled={o.disabled === true}
      focusableWhenDisabled={o.busy === true}
      onAction={inactive ? undefined : o.onClick}
    >
      <button
        class={cn(
          buttonVariants({ variant, size: o.small === true ? "small" : "default" }),
          o.class,
        )}
        data-variant={variant}
        type={o.type ?? "button"}
        disabled={o.disabled === true}
        aria-disabled={o.ariaDisabled === true ? true : undefined}
        aria-busy={o.busy === true ? true : undefined}
        aria-label={o.ariaLabel}
        aria-expanded={o.ariaExpanded}
        aria-controls={o.ariaControls}
        data-testid={o.testId}
        data-row-primary={o["data-row-primary"]}
      >
        {o.icon}
        {o.label}
        {o.trailingIcon}
      </button>
    </UiButton>
  );
};

/** An in-app link styled as a button; the Shell intercepts the click (internal navigation). */
export const LinkButton = (o: {
  readonly "data-row-primary"?: "true" | undefined;
  readonly label: string;
  readonly href: string;
  readonly variant?: ButtonVariant;
  readonly small?: boolean;
  readonly testId?: string | undefined;
  readonly class?: string;
}): Markup => {
  const variant = o.variant ?? "secondary";
  return (
    <UiButton>
      <a
        class={cn(
          buttonVariants({
            variant,
            size: o.small === true ? "small" : "default",
          }),
          o.class,
        )}
        data-row-primary={o["data-row-primary"]}
        data-variant={variant}
        data-testid={o.testId}
        href={o.href}
      >
        {o.label}
      </a>
    </UiButton>
  );
};

export interface FieldOptions {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onInput: (value: string) => Action;
  readonly onPaste?: (text: string) => Action | undefined;
  readonly type?: string;
  readonly placeholder?: string;
  readonly ariaLabel?: string | undefined;
  readonly hint?: string | undefined;
  readonly nativeLabel?: boolean;
  readonly error?: string | undefined;
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly mono?: boolean;
  readonly autocomplete?: string;
  readonly inputMode?: string;
  readonly action?: Markup | undefined;
  readonly labelAction?: Markup | undefined;
}

const FieldShell = ({
  options: o,
  control,
}: {
  readonly options: {
    readonly id: string;
    readonly label: string;
    readonly hint?: string | undefined;
    readonly nativeLabel?: boolean;
    readonly error?: string | undefined;
    readonly disabled?: boolean;
    readonly action?: Markup | undefined;
    readonly labelAction?: Markup | undefined;
  };
  readonly control: Markup;
}): Markup => {
  const label =
    o.nativeLabel === true ? (
      <label class={ui.fieldLabel} for={o.id}>
        {o.label}
      </label>
    ) : (
      <UiFieldLabel class={ui.fieldLabel}>{o.label}</UiFieldLabel>
    );
  return (
    <UiField
      use={(builder) => (o.error === undefined ? builder.invalid(undefined) : builder)}
      class={ui.field}
      data-slot="field"
      name={o.id}
      disabled={o.disabled === true}
      invalid={o.error === undefined ? undefined : true}
    >
      {[
        o.labelAction === undefined ? (
          label
        ) : (
          <div class={ui.fieldLabelRow}>
            {label}
            {o.labelAction}
          </div>
        ),
        o.action === undefined ? (
          control
        ) : (
          <div
            data-slot="field-control"
            class="flex flex-wrap items-center gap-2.5 [&>*:first-child]:w-auto [&>*:first-child]:min-w-0 [&>*:first-child]:flex-[1_1_160px]"
          >
            {control}
            {o.action}
          </div>
        ),
        o.error !== undefined ? (
          <UiFieldError
            use={(builder) =>
              builder
                .class(ui.fieldError)
                .id(`${o.id}-error`)
                .match(true)
                .attr("match", "true")
                .attr("role", "alert")
            }
          >
            {o.error}
          </UiFieldError>
        ) : (
          o.hint !== undefined && (
            <UiFieldDescription class={ui.fieldHint} id={`${o.id}-hint`}>
              {o.hint}
            </UiFieldDescription>
          )
        ),
      ]}
    </UiField>
  );
};

const textFieldInput = (o: FieldOptions): Markup => (
  <UiInput
    value={o.value}
    onValuechange={({ value }: { readonly value: string }) =>
      value === o.value ? undefined : o.onInput(value)
    }
  >
    <input
      use={(builder) =>
        withAttributes(builder.class(), [
          (element) =>
            element.class(cn(controlVariants({ kind: "input" }), o.mono === true && ui.mono)),
          (element) => element.id(o.id),
          (element) => element.attr("name", o.id),
          (element) => element.attr("type", o.type ?? "text"),
          (element) => element.value(o.value),
          (element) =>
            element.on("input", ({ value }) => (value === o.value ? undefined : o.onInput(value))),
          (node) =>
            o.onPaste === undefined
              ? node
              : node.on("paste", ({ text }) => o.onPaste?.(text), { preventDefault: true }),
          (node) => (o.placeholder === undefined ? node : node.attr("placeholder", o.placeholder)),
          (node) => (o.ariaLabel === undefined ? node : node.attr("aria-label", o.ariaLabel)),
          (node) => (o.required === true ? node.attr("required", "") : node),
          (node) => (o.disabled === true ? node.disabled(true) : node),
          (node) =>
            o.autocomplete === undefined ? node : node.attr("autocomplete", o.autocomplete),
          (node) => (o.inputMode === undefined ? node : node.attr("inputmode", o.inputMode)),
          (node) =>
            o.error === undefined
              ? node
              : node.attr("aria-invalid", String(true)).attr("aria-describedby", `${o.id}-error`),
        ])
      }
    />
  </UiInput>
);

export const TextField = (o: FieldOptions): Markup => (
  <FieldShell options={o} control={textFieldInput(o)} />
);

export const TextArea = (o: FieldOptions): Markup => (
  <FieldShell
    options={o}
    control={
      <UiTextarea
        value={o.value}
        onValuechange={({ value }: { readonly value: string }) =>
          value === o.value ? undefined : o.onInput(value)
        }
      >
        <textarea
          use={(builder) =>
            withAttributes(builder.class(), [
              (element) => element.class(controlVariants({ kind: "textarea" })),
              (element) => element.id(o.id),
              (element) => element.attr("name", o.id),
              (element) => element.value(o.value),
              (element) =>
                element.on("input", ({ value }) =>
                  value === o.value ? undefined : o.onInput(value),
                ),
              (node) =>
                o.onPaste === undefined
                  ? node
                  : node.on("paste", ({ text }) => o.onPaste?.(text), { preventDefault: true }),
              (node) =>
                o.placeholder === undefined ? node : node.attr("placeholder", o.placeholder),
              (node) => (o.disabled === true ? node.disabled(true) : node),
              (node) => (o.error === undefined ? node : node.attr("aria-invalid", String(true))),
            ])
          }
        />
      </UiTextarea>
    }
  />
);

interface SelectEntry {
  readonly value: string;
  readonly label: string;
  /** BCP 47 tag when the label is in another language than the page, e.g. a language name. */
  readonly lang?: string;
}

interface SelectOptions {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<SelectEntry>;
  readonly onChange: (value: string) => Action | undefined;
  readonly hint?: string;
  readonly error?: string | undefined;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly searchable?: boolean;
  readonly searchPlaceholder?: string;
  readonly emptyText?: string;
  readonly class?: string;
}

// @ui-sdk/web/select treats value="" as absent; encode empty-string options with a stable sentinel.
const EMPTY_SELECT_VALUE = "__kb_empty__";
const encodeSelectValue = (value: string): string => (value === "" ? EMPTY_SELECT_VALUE : value);
const decodeSelectValue = (value: string | null): string =>
  value === null || value === EMPTY_SELECT_VALUE ? "" : value;

export const SelectField = (o: SelectOptions): Markup => (
  <FieldShell options={o} control={<Select {...o} />} />
);

/** A bare select (no label wrapper), e.g. for toolbars. Needs an accessible name via `label`. */
export const Select = (o: SelectOptions): Markup => {
  const encoded = encodeSelectValue(o.value);
  const current = Option.getOrUndefined(
    Arr.findFirst(o.options, (option) => option.value === o.value),
  );
  const items = Arr.map<ReadonlyArray<SelectEntry>, Markup>(o.options, (option) => {
    const itemValue = encodeSelectValue(option.value);
    return (
      <UiSelectItem
        key={itemValue}
        class="flex min-h-11 cursor-pointer select-none items-center justify-between gap-2 rounded-[calc(var(--kb-shape-control)-2px)] md:min-h-8 px-2.5 py-1.5 text-sm text-on-surface data-[disabled]:cursor-not-allowed data-[highlighted]:bg-surface-container data-[selected]:font-medium data-[selected]:text-primary data-[disabled]:opacity-45"
        value={itemValue}
        label={option.label}
      >
        <UiSelectItemText lang={option.lang}>{option.label}</UiSelectItemText>
        <UiSelectItemIndicator class="inline-flex flex-none text-primary">
          <Icon name="check" size={14} />
        </UiSelectItemIndicator>
      </UiSelectItem>
    );
  });

  return (
    <UiSelect
      class={cn("block min-w-0", o.compact === true ? "w-auto" : "w-full", o.class)}
      data-slot="select"
      id={o.id}
      name={o.id}
      value={encoded}
      disabled={o.disabled === true}
      onValuechange={({ value }: { readonly value: string | null }) => {
        const decoded = decodeSelectValue(value);
        const match = Option.getOrUndefined(
          Arr.findFirst(o.options, (entry) => entry.value === decoded),
        );
        return decoded === o.value || match === undefined ? undefined : o.onChange(match.value);
      }}
    >
      <UiSelectTrigger>
        <button
          class={cn(
            controlVariants({ kind: "select", compact: o.compact === true }),
            "group inline-flex cursor-pointer items-center justify-between gap-2 text-left",
          )}
          type="button"
          aria-label={o.label}
          disabled={o.disabled === true}
          aria-invalid={o.error === undefined ? undefined : true}
        >
          <UiSelectValue class="overflow-hidden text-ellipsis whitespace-nowrap">
            {current?.label ?? ""}
          </UiSelectValue>
          <span
            class="inline-flex flex-none text-on-surface-variant transition-transform duration-[var(--kb-motion-duration-micro)] ease-[var(--kb-motion-ease-standard)] group-data-[open]:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          >
            <Icon name="chevron" size={14} />
          </span>
        </button>
      </UiSelectTrigger>
      <UiSelectContent
        use={(builder) =>
          builder
            .class(
              cn(
                "max-h-[min(320px,var(--available-height,320px))] min-w-[max(var(--anchor-width,160px),160px)] overflow-auto rounded-control border border-outline-variant bg-surface-container-lowest p-1 text-on-surface shadow-[0_8px_24px_-12px_color-mix(in_srgb,var(--md-sys-color-shadow)_40%,transparent)]",
                ui.popupMotion,
              ),
            )
            .attr("side-offset", "4")
            .attr("hidden", "")
        }
      >
        {o.searchable === true && [
          <UiSelectInput class="block px-0.5 pt-0.5 pb-1.5">
            <input
              class={controlVariants({ kind: "input", compact: true })}
              type="search"
              aria-label={o.searchPlaceholder ?? o.label}
              placeholder={o.searchPlaceholder ?? o.label}
            />
          </UiSelectInput>,
          <UiSelectEmpty class="block px-2.5 py-2 text-center text-xs text-on-surface-variant">
            {o.emptyText ?? "—"}
          </UiSelectEmpty>,
        ]}
        <UiSelectList class="flex flex-col gap-px">{items}</UiSelectList>
      </UiSelectContent>
    </UiSelect>
  );
};

export const Checkbox = (o: {
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly onToggle: (checked: boolean) => Action;
  readonly disabled?: boolean;
  /** Render a native `<input type="checkbox">` associated with `<label for={id}>`. */
  readonly native?: boolean;
  /** Persistent helper text under the label, announced as the box's description. */
  readonly hint?: string | undefined;
}): Markup => {
  const hintId = o.hint === undefined ? undefined : `${o.id}-hint`;
  const box =
    o.native === true ? (
      <label
        class="inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 md:min-h-8"
        for={o.id}
      >
        <input
          class="size-4.5 flex-none cursor-pointer rounded-sm accent-primary disabled:cursor-not-allowed disabled:opacity-45"
          id={o.id}
          name={o.id}
          type="checkbox"
          checked={o.checked}
          disabled={o.disabled === true}
          aria-describedby={hintId}
          onChange={() => o.onToggle(!o.checked)}
        />
        <span id={`${o.id}-label`}>{o.label}</span>
      </label>
    ) : (
      // biome-ignore lint/a11y/noLabelWithoutControl: UiCheckbox supplies the control.
      <label class="inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 md:min-h-8">
        <UiCheckbox
          class="group inline-flex size-4.5 flex-none cursor-pointer items-center justify-center rounded-sm border-2 border-outline bg-surface-container-lowest text-on-primary transition-[background-color,border-color] duration-[var(--kb-motion-duration-micro)] ease-[var(--kb-motion-ease-standard)] aria-[checked=true]:border-primary aria-[checked=true]:bg-primary data-[checked]:border-primary data-[checked]:bg-primary data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45"
          id={o.id}
          checked={o.checked}
          role="checkbox"
          aria-checked={o.checked}
          aria-labelledby={`${o.id}-label`}
          aria-describedby={hintId}
          disabled={o.disabled === true}
          onCheckedchange={({ value }: { readonly value: boolean | "indeterminate" }) => {
            const next = value === true;
            return next === o.checked ? undefined : o.onToggle(next);
          }}
        >
          <UiCheckboxIndicator class="hidden items-center justify-center group-aria-[checked=true]:inline-flex group-data-[checked]:inline-flex">
            <Icon name="check" size={12} />
          </UiCheckboxIndicator>
        </UiCheckbox>
        <span id={`${o.id}-label`}>{o.label}</span>
      </label>
    );
  return o.hint === undefined ? (
    box
  ) : (
    <div class="flex flex-col gap-0.5">
      {box}
      <span class={cn(ui.fieldHint, "pl-6.5")} id={hintId}>
        {o.hint}
      </span>
    </div>
  );
};

export type BadgeTone = "neutral" | "paid" | "proforma" | "overdue" | "draft" | "error" | "outline";

/**
 * Queued edits on a record (ADR-0014 pending overlay): nothing when there are none, a neutral
 * "waiting to sync" chip, or an error chip when one waits on the user.
 */
export const PendingBadge = ({
  edits,
  label,
  attentionLabel,
}: {
  readonly edits: ReadonlyArray<{ readonly attention: boolean }>;
  readonly label: string;
  readonly attentionLabel: string;
}): Markup | null => {
  if (edits.length === 0) return null;
  const attention = Arr.some(edits, (edit) => edit.attention);
  return (
    <span class={badgeVariants({ tone: attention ? "error" : "outline" })} data-pending="">
      <Icon name={attention ? "alert" : "upload"} />
      {attention ? attentionLabel : label}
    </span>
  );
};

const ROW_SYNC_CLASS = {
  sending: "text-on-surface-variant opacity-50",
  deferred: "text-on-surface-variant",
  attention: "text-error",
} as const;

/**
 * A row's reserved trailing sync slot (ADR-0018 L1): always the same size, so a record moving
 * between synced, sending, deferred and attention never resizes or shifts its row.
 */
export const RowSyncGlyph = ({
  sync,
  label,
  attentionLabel,
}: {
  readonly sync: "synced" | "sending" | "deferred" | "attention";
  readonly label: string;
  readonly attentionLabel: string;
}): Markup =>
  sync === "synced" ? (
    <span class="inline-flex size-4 flex-none align-middle" data-slot="row-sync" data-sync={sync} />
  ) : (
    <span
      class={cn("inline-flex size-4 flex-none align-middle", ROW_SYNC_CLASS[sync])}
      data-slot="row-sync"
      data-sync={sync}
      role="img"
      aria-label={sync === "attention" ? attentionLabel : label}
      title={sync === "attention" ? attentionLabel : label}
    >
      <Icon name={sync === "attention" ? "alert" : "upload"} size={16} />
    </span>
  );

/** With `onClear`, a small × chip overlays the badge corner; it shows on hover, focus, or touch. */
export const Badge = ({
  label,
  tone = "neutral",
  onClear,
  clearLabel,
}: {
  readonly label: string;
  readonly tone?: BadgeTone | undefined;
  readonly onClear?: Action | undefined;
  readonly clearLabel?: string | undefined;
}): Markup =>
  onClear === undefined ? (
    <span class={badgeVariants({ tone })}>{label}</span>
  ) : (
    <span class="inline-flex items-center">
      <span class={badgeVariants({ tone })}>{label}</span>
      <UiButton onAction={onClear}>
        <button
          type="button"
          aria-label={clearLabel}
          title={clearLabel}
          class="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-on-surface-variant hover:bg-surface-container-high md:min-h-8 md:min-w-8"
        >
          <Icon name="close" />
        </button>
      </UiButton>
    </span>
  );

export function Card({
  flat = false,
  tone = "default",
  padding = "default",
  class: cardClass,
  children,
  ...data
}: {
  readonly children?: Children;
  readonly flat?: boolean | undefined;
  readonly tone?: "default" | "danger" | undefined;
  readonly padding?: "default" | "comfortable" | "spacious" | "responsive" | undefined;
  readonly class?: string | undefined;
  readonly [name: `data-${string}`]: string | undefined;
}): Markup {
  return (
    <section
      class={cn(cardVariants({ flat, tone, padding }), cardClass)}
      data-slot="card"
      {...data}
    >
      {children}
    </section>
  );
}

export const CardTitle = ({
  title,
  actions = [],
}: {
  readonly title: string;
  readonly actions?: ReadonlyArray<Child> | undefined;
}): Markup => (
  <div class="flex items-center justify-between gap-2" data-slot="card-title">
    <h2>{title}</h2>
    {actions.length !== 0 && <div class={ui.row}>{actions}</div>}
  </div>
);

export const CardActions = ({
  children,
  start,
}: {
  readonly children?: Children<never>;
  readonly start?: Markup | undefined;
}): Markup => {
  if (start === undefined) {
    return (
      <div
        data-slot="card-actions"
        class="mt-1 flex flex-wrap items-center justify-end gap-2 border-t border-outline-variant pt-3"
      >
        {children}
      </div>
    );
  }
  return (
    <div
      data-slot="card-actions"
      class="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-3"
    >
      {start}
      <div class={ui.row}>{children}</div>
    </div>
  );
};

export function Page({ children }: { readonly children?: Children }): Markup {
  return (
    <div class="@container mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 pt-4 pb-8 @3xl:px-7 @3xl:pt-6 @3xl:pb-12">
      {children}
    </div>
  );
}

export const PageHeader = (o: {
  readonly title: string;
  readonly subtitle?: string;
  readonly headingClass?: string;
  readonly actions?: ReadonlyArray<Child>;
  readonly eyebrow?: Markup;
}): Markup => (
  <header class="flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-1">
      {o.eyebrow !== undefined && o.eyebrow}
      <h1 class={o.headingClass}>{o.title}</h1>
      {o.subtitle !== undefined && <p class={ui.muted}>{o.subtitle}</p>}
    </div>
    {o.actions !== undefined && o.actions.length !== 0 && (
      <div class="flex flex-wrap gap-2">{o.actions}</div>
    )}
  </header>
);

export interface Column<Row> {
  readonly header: string;
  readonly cell: (row: Row) => Child;
  readonly align?: "start" | "end";
  readonly numeric?: boolean;
}

export const Table = <Row,>(o: {
  readonly caption: string;
  readonly columns: ReadonlyArray<Column<Row>>;
  readonly rows: ReadonlyArray<Row>;
  readonly rowKey: (row: Row) => string;
}): Markup => (
  <div class="overflow-x-auto rounded-panel border border-outline-variant bg-surface-container-lowest">
    <table class="w-full border-collapse text-xs">
      <caption class="sr-only">{o.caption}</caption>
      <thead>
        <tr>
          {Arr.map(o.columns, (c) => (
            <th
              use={(builder) =>
                builder
                  .class(
                    cn(
                      "whitespace-nowrap border-b border-outline-variant bg-surface-container-low px-3 py-2 text-left text-xs font-medium text-on-surface-variant",
                      c.align === "end" && "text-right",
                    ),
                  )
                  .attr("scope", "col")
              }
            >
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Arr.map(o.rows, (row) => (
          <tr
            key={o.rowKey(row)}
            class="hover:bg-surface-container-low [&:last-child>td]:border-b-0"
          >
            {Arr.map(o.columns, (c) => (
              <td
                class={cn(
                  "h-11 border-b border-outline-variant px-3 py-2.5 align-middle",
                  c.align === "end" && "text-right",
                  c.numeric === true && ui.num,
                )}
              >
                {c.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export type SkeletonHeader =
  | string
  | { readonly label: string; readonly align?: "start" | "end" | undefined };

const SKELETON_COL_WIDTHS = ["68%", "52%", "78%", "58%", "64%", "48%", "60%"] as const;

const normalizeSkeletonHeader = (
  header: SkeletonHeader,
): { readonly label: string; readonly end: boolean } =>
  Predicate.isString(header)
    ? { label: header, end: false }
    : { label: header.label, end: header.align === "end" };

/** A loading table that mirrors the loaded chrome (zero-CLS): same headers, same row height. */
export const SkeletonTable = ({
  headers,
  rows = 6,
}: {
  readonly headers: ReadonlyArray<SkeletonHeader>;
  readonly rows?: number | undefined;
}): Markup => {
  const cols = Arr.map(headers, normalizeSkeletonHeader);
  return (
    <div
      class="overflow-x-auto rounded-panel border border-outline-variant bg-surface-container-lowest"
      aria-busy={String(true)}
    >
      <table class="w-full border-collapse text-xs">
        <thead>
          <tr>
            {Arr.map(cols, (col) => (
              <th
                use={(builder) =>
                  builder
                    .class(
                      cn(
                        "whitespace-nowrap border-b border-outline-variant bg-surface-container-low px-3 py-2 text-left text-xs font-medium text-on-surface-variant",
                        col.end && "text-right",
                      ),
                    )
                    .attr("scope", "col")
                }
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, i) => (
            <tr key={`s${i}`} class={"[&:last-child>td]:border-b-0"}>
              {Arr.map(cols, (col, colIndex) => {
                const width =
                  SKELETON_COL_WIDTHS[(colIndex + i) % SKELETON_COL_WIDTHS.length] ?? "68%";
                return (
                  <td
                    class={cn(
                      "h-11 border-b border-outline-variant px-3 py-2.5 align-middle",
                      col.end && "text-right",
                    )}
                  >
                    <span class={cn("kb-skeleton block", col.end && "ml-auto")} style={{ width }}>
                      {"\u00A0"}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const SKELETON_RADIUS_CLASS = {
  default: "",
  control: "rounded-control",
  panel: "rounded-panel",
} as const;

export const Skeleton = ({
  width = "100%",
  height = "1em",
  radius = "default",
  class: skeletonClass,
}: {
  readonly width?: string | undefined;
  readonly height?: string | undefined;
  readonly radius?: "default" | "control" | "panel" | undefined;
  readonly class?: string | undefined;
}): Markup => (
  <span
    class={cn("kb-skeleton block", SKELETON_RADIUS_CLASS[radius], skeletonClass)}
    style={{ width, height }}
    aria-hidden={String(true)}
  >
    {"\u00A0"}
  </span>
);

export const EmptyState = (o: {
  readonly title: string;
  readonly body?: string;
  readonly action?: Markup | undefined;
  readonly art?: Markup;
}): Markup => (
  <div class="flex flex-col items-center gap-2 px-4 py-12 text-center text-on-surface-variant">
    {o.art !== undefined && o.art}
    <p class="font-semibold text-on-surface">{o.title}</p>
    {o.body !== undefined && <p>{o.body}</p>}
    {o.action !== undefined && o.action}
  </div>
);

export const Banner = (o: {
  readonly text: string;
  readonly tone?: "neutral" | "error" | "info" | "warning";
  readonly action?: Markup | undefined;
}): Markup => (
  <div
    class={bannerVariants({ tone: o.tone ?? "neutral" })}
    role={o.tone === "error" ? "alert" : "status"}
  >
    <span class="flex-1">{o.text}</span>
    {o.action !== undefined && o.action}
  </div>
);

export const Tabs = (o: {
  readonly label: string;
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly href: string;
  }>;
  readonly selected: string;
}): Markup => {
  const items = Arr.map(
    o.items,
    (it): Markup => (
      <UiTabsTab key={it.id} value={it.id}>
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: The tab custom element supplies the role on the link. */}
        <a
          class="inline-flex min-h-11 cursor-pointer items-center whitespace-nowrap border-0 border-b-2 border-transparent bg-transparent px-3.5 py-2.5 font-medium text-on-surface-variant no-underline hover:text-on-surface focus-visible:-outline-offset-2 aria-[selected=true]:text-on-surface data-[selected]:text-on-surface md:min-h-9 [&[aria-selected=true]:not([data-selected])]:border-b-primary"
          href={it.href}
          aria-selected={it.id === o.selected}
          aria-current={it.id === o.selected ? "page" : undefined}
        >
          {it.label}
        </a>
      </UiTabsTab>
    ),
  );
  const tabKey = Arr.join(
    Arr.map(o.items, (it) => it.id),
    "\0",
  );
  return (
    <UiTabs class="block" value={o.selected}>
      <UiTabsList
        use={(builder) =>
          builder
            .class(
              "relative flex gap-0.5 overflow-x-auto overflow-y-hidden border-b border-outline-variant",
            )
            .attr("data-slot", "tabs")
            .attr("aria-label", o.label)
            .onMount(SyncTabsScroll({ tabKey, selected: o.selected }))
        }
      >
        {items}
        <UiTabsIndicator class="pointer-events-none absolute bottom-0 left-[var(--active-tab-left,0)] h-0.5 w-[var(--active-tab-width,0)] bg-primary transition-[left,width] duration-[var(--kb-motion-duration-indicator)] ease-[var(--kb-motion-ease-standard)] data-[activation-direction=none]:transition-none motion-reduce:transition-none" />
      </UiTabsList>
    </UiTabs>
  );
};

interface SegmentChoice {
  readonly id: string;
  readonly label: string;
}

interface SegmentedOptions {
  readonly label: string;
  readonly items: ReadonlyArray<SegmentChoice>;
  readonly selected: string;
  readonly onSelect: (id: string) => Action | undefined;
  readonly fill?: boolean;
  readonly sizing?: "equal" | "auto";
  readonly class?: string;
}

export const Segmented = (o: SegmentedOptions): Markup => (
  <UiSegmentedControl
    class={cn(
      "relative isolate inline-flex max-w-full overflow-hidden rounded-control border border-outline-variant bg-surface-container-lowest",
      o.fill === true && "w-full",
      o.class,
    )}
    aria-label={o.label}
    value={o.selected}
    onValuechange={({ value }: { readonly value: string | null }) => {
      const item = Option.getOrUndefined(
        Arr.findFirst(o.items, (candidate) => candidate.id === value),
      );
      return item === undefined || item.id === o.selected ? undefined : o.onSelect(item.id);
    }}
  >
    {[
      <UiSegmentedControlIndicator class="pointer-events-none absolute top-[var(--segmented-control-indicator-top,0)] left-[var(--segmented-control-indicator-left,0)] -z-10 h-[var(--segmented-control-indicator-height,0)] w-[var(--segmented-control-indicator-width,0)] bg-primary-container transition-[top,left,width,height] duration-[var(--kb-motion-duration-indicator)] ease-[var(--kb-motion-ease-standard)] data-[activation-direction=none]:transition-none motion-reduce:transition-none" />,
      ...Arr.map<ReadonlyArray<SegmentChoice>, Markup>(o.items, (it) => (
        <UiSegmentedControlItem
          key={it.id}
          class={segmentedButtonVariants({ sizing: o.sizing ?? "equal" })}
          value={it.id}
          role="radio"
          aria-checked={it.id === o.selected}
        >
          {it.label}
        </UiSegmentedControlItem>
      )),
    ]}
  </UiSegmentedControl>
);

export const ToggleChip = (o: {
  readonly label: string;
  readonly pressed: boolean;
  readonly onPress: Action;
  readonly disabled?: boolean;
}): Markup => (
  <UiToggle
    pressed={o.pressed}
    disabled={o.disabled === true}
    onPressedchange={o.disabled === true ? undefined : () => o.onPress}
  >
    <button
      class={chipVariants({ active: o.pressed })}
      type="button"
      aria-pressed={o.pressed}
      disabled={o.disabled === true}
    >
      {o.label}
    </button>
  </UiToggle>
);

// Mouse-only like the native cancel button: keyboard users clear with Escape, and a
// focusable button would drop focus to <body> once clearing removes it.
const SearchClearButton = (o: { readonly label: string; readonly onClear: Action }): Markup => (
  <button
    type="button"
    aria-label={o.label}
    title={o.label}
    class="absolute top-1/2 right-0.5 inline-flex min-h-11 min-w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-on-surface-variant transition-colors duration-[var(--kb-motion-duration-micro)] ease-[var(--kb-motion-ease-standard)] hover:bg-surface-container-high hover:text-on-surface md:min-h-8 md:min-w-8"
    use={(builder) =>
      builder
        .attr("tabindex", "-1")
        .attr("data-search-clear", "")
        // A press never moves focus here, so a focused field stays focused.
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("click", () => o.onClear)
    }
  >
    <Icon name="close" size={14} />
  </button>
);

/**
 * `type="search"` field with its own clear button, shown only while the field has text.
 * WebKit's native cancel button is hidden so there is never a second ×; Escape clears too.
 */
export const SearchInput = (o: {
  readonly value: string;
  readonly placeholder: string;
  readonly clearLabel: string;
  readonly onInput: (value: string) => Action;
  /** Defaults to `onInput("")`; pass it when clearing must also apply the search. */
  readonly onClear?: Action | undefined;
  readonly name?: string;
  readonly ariaLabel?: string;
  readonly class?: string;
  readonly inputClassName?: string;
}): Markup => {
  const clear = o.onClear ?? o.onInput("");
  return (
    <div class={cn("relative block w-full", o.class)}>
      <UiInput
        use={(builder) =>
          builder
            .class("block w-full")
            .value(o.value)
            .on("valuechange", ({ value }) => o.onInput(value))
        }
      >
        <input
          use={(builder) =>
            withAttributes(builder.class(), [
              (element) =>
                element.class(
                  cn(
                    controlVariants({ kind: "input" }),
                    "pr-12 md:pr-9 [&::-webkit-search-cancel-button]:hidden",
                    o.inputClassName,
                  ),
                ),
              (element) => element.attr("type", "search"),
              (element) => element.attr("placeholder", o.placeholder),
              (element) => element.attr("aria-label", o.ariaLabel ?? o.placeholder),
              (element) => element.value(o.value),
              // Only a non-empty field claims Escape, so an empty one leaves it to ancestors.
              (node) =>
                o.value === ""
                  ? node
                  : node.on(
                      "keydown",
                      ({ key, composing }) => (key === "Escape" && !composing ? clear : undefined),
                      { preventDefault: true },
                    ),
              (node) => (o.name === undefined ? node : node.attr("name", o.name)),
            ])
          }
        />
      </UiInput>
      {o.value !== "" && <SearchClearButton label={o.clearLabel} onClear={clear} />}
    </div>
  );
};

type SeparatorOptions = {
  readonly orientation?: "horizontal" | "vertical";
  readonly decorative?: boolean;
};

export const Separator = (o: SeparatorOptions = {}): Markup => (
  <UiSeparator
    class={ui.divider}
    orientation={o.orientation}
    decorative={o.decorative === true ? true : undefined}
  />
);

export const Kpi = (o: {
  readonly label: string;
  readonly value: string;
  readonly note?: Markup | string;
}): Markup => (
  <Card class="@container min-w-0">
    <div class="flex min-w-0 flex-col gap-1.5">
      <span class="text-xs text-on-surface-variant">{o.label}</span>
      <span
        class={cn(
          "font-display text-base leading-6 break-words @card-compact:text-xl @card-compact:leading-7",
          ui.num,
          "whitespace-normal @card-compact:whitespace-nowrap",
        )}
      >
        {o.value}
      </span>
      {o.note !== undefined && <span class={cn(ui.small, ui.muted)}>{o.note}</span>}
    </div>
  </Card>
);

export const Dl = ({
  rows,
}: {
  readonly rows: ReadonlyArray<readonly [string, Child]>;
}): Markup => (
  <dl class="grid grid-cols-[minmax(120px,max-content)_1fr] gap-x-4 gap-y-1.5 text-xs">
    {Arr.flatMap(rows, ([k, v]) => [
      <dt class="text-on-surface-variant">{k}</dt>,
      <dd class="m-0">{v}</dd>,
    ])}
  </dl>
);

const DIALOG_BACKDROP_CLASS =
  "fixed inset-0 bg-[color-mix(in_srgb,var(--md-sys-color-scrim)_40%,transparent)] transition-opacity duration-[var(--kb-motion-duration-dialog-enter)] ease-[var(--kb-motion-ease-standard-decelerate)] data-[ending-style]:duration-[var(--kb-motion-duration-exit)] data-[ending-style]:ease-[var(--kb-motion-ease-standard-accelerate)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:duration-[var(--kb-motion-duration-micro)] motion-reduce:data-[ending-style]:duration-[var(--kb-motion-duration-exit-quick)]";
// Insets set to the safe-area insets make m-auto centre the dialog inside the safe area.
const DIALOG_SURFACE_CLASS =
  "fixed inset-[var(--kb-inset-top)_var(--kb-inset-right)_var(--kb-inset-bottom)_var(--kb-inset-left)] m-auto h-fit max-h-[calc(100dvh-32px-var(--kb-inset-top)-var(--kb-inset-bottom))] w-[min(520px,calc(100vw-32px-var(--kb-inset-left)-var(--kb-inset-right)))] overflow-auto rounded-panel border border-outline-variant bg-surface-container-lowest p-5 text-on-surface shadow-[0_12px_32px_-12px_color-mix(in_srgb,var(--md-sys-color-shadow)_35%,transparent)]";
const DIALOG_CONTENT_CLASS = cn(
  DIALOG_SURFACE_CLASS,
  "transition-[opacity,translate,scale] duration-[var(--kb-motion-duration-dialog-enter)] ease-[var(--kb-motion-ease-emphasized-decelerate)] data-[ending-style]:duration-[var(--kb-motion-duration-exit)] data-[ending-style]:ease-[var(--kb-motion-ease-emphasized-accelerate)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-safe:data-[starting-style]:translate-y-2 motion-safe:data-[starting-style]:scale-[0.97] motion-safe:data-[ending-style]:translate-y-1 motion-safe:data-[ending-style]:scale-[0.98] motion-reduce:duration-[var(--kb-motion-duration-micro)] motion-reduce:data-[ending-style]:duration-[var(--kb-motion-duration-exit-quick)]",
);
const DIALOG_TITLE_CLASS =
  "mb-3 block font-display text-sm leading-5 font-[var(--kb-font-display-weight)] tracking-[-0.01em]";

interface DialogOptions {
  readonly id: string;
  readonly title: string;
  readonly body: ReadonlyArray<Child>;
  readonly actions: ReadonlyArray<Markup>;
  readonly onClose: Action;
  readonly contentClass?: string;
}

export const NativeDialog = (o: DialogOptions): Markup => (
  <dialog
    id={o.id}
    modal={true}
    onCancel={o.onClose}
    aria-labelledby={`${o.id}-title`}
    class={cn("kb-dialog", DIALOG_SURFACE_CLASS, o.contentClass)}
  >
    <h2 class={DIALOG_TITLE_CLASS} id={`${o.id}-title`}>
      {o.title}
    </h2>
    <div class={ui.stack}>{o.body}</div>
    <div class="mt-4 flex justify-end gap-2">{o.actions}</div>
  </dialog>
);

export const Dialog = (o: DialogOptions & { readonly alert?: boolean }): Markup => {
  if (o.alert === true) {
    return (
      <UiAlertDialog
        id={`${o.id}-root`}
        open
        onOpenchange={({ value }: { readonly value: boolean }) =>
          value === false ? o.onClose : undefined
        }
      >
        <UiAlertDialogBackdrop class={DIALOG_BACKDROP_CLASS} />
        <UiAlertDialogContent
          use={(builder) =>
            builder
              .class(cn(DIALOG_CONTENT_CLASS, o.contentClass))
              .id(o.id)
              .attr("role", "alertdialog")
              .attr("aria-modal", String(true))
              .attr("aria-labelledby", `${o.id}-title`)
          }
        >
          <UiAlertDialogTitle class={DIALOG_TITLE_CLASS} id={`${o.id}-title`}>
            {o.title}
          </UiAlertDialogTitle>
          <div class={ui.stack}>{o.body}</div>
          <div class="mt-4 flex justify-end gap-2">{o.actions}</div>
        </UiAlertDialogContent>
      </UiAlertDialog>
    );
  }
  return (
    <UiDialog
      id={`${o.id}-root`}
      open
      onOpenchange={({ value }: { readonly value: boolean }) =>
        value === false ? o.onClose : undefined
      }
    >
      <UiDialogBackdrop class={DIALOG_BACKDROP_CLASS} />
      <UiDialogContent
        use={(builder) =>
          builder
            .class(cn(DIALOG_CONTENT_CLASS, o.contentClass))
            .id(o.id)
            .attr("role", "dialog")
            .attr("aria-modal", String(true))
            .attr("aria-labelledby", `${o.id}-title`)
        }
      >
        <UiDialogTitle class={DIALOG_TITLE_CLASS} id={`${o.id}-title`}>
          {o.title}
        </UiDialogTitle>
        <div class={ui.stack}>{o.body}</div>
        <div class="mt-4 flex justify-end gap-2">{o.actions}</div>
      </UiDialogContent>
    </UiDialog>
  );
};

export const Mono = ({ value }: { readonly value: string }): Markup => (
  <span class={ui.mono}>{value}</span>
);

/**
 * Compact ⓘ toggletip backed by native Popover API (`popover="auto"`) and CSS Anchor Positioning
 * (`.kb-infotip`). Keeps explainers off the main layout while remaining keyboard and touch friendly.
 */
export const InfoTip = ({
  id,
  label,
  text,
}: {
  readonly id: string;
  readonly label: string;
  readonly text: string;
}): Markup => (
  <span class="inline-flex items-center">
    <button
      type="button"
      class="inline-flex size-4.5 flex-none cursor-pointer items-center justify-center rounded-full border border-outline-variant bg-transparent text-xs leading-none font-semibold text-on-surface-variant transition-colors duration-[var(--kb-motion-duration-micro)] ease-[var(--kb-motion-ease-standard)] hover:border-primary hover:text-primary"
      aria-label={label}
      title={text}
      {...{ popovertarget: id }}
    >
      i
    </button>
    <div id={id} class="kb-infotip" role="tooltip" {...{ popover: "auto" }}>
      {text}
    </div>
  </span>
);

export const Amount = ({ value }: { readonly value: string }): Markup => (
  <span class={ui.num}>{value}</span>
);

const inputToneClass = (tone: "default" | "mono" | "num" | "monoNum"): string => {
  switch (tone) {
    case "mono":
      return ui.mono;
    case "num":
      return ui.num;
    case "monoNum":
      return cn(ui.mono, "tabular-nums");
    default:
      return "";
  }
};

export const Input = ({
  tone = "default",
  class: inputClass,
  ...rest
}: {
  readonly tone?: "default" | "mono" | "num" | "monoNum" | undefined;
  readonly class?: string | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly type?: string | undefined;
  readonly value?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onInput?: ((event: { readonly value: string }) => Action | undefined) | undefined;
  readonly [name: `aria-${string}`]: string | undefined;
  readonly [name: `data-${string}`]: string | undefined;
  readonly inputmode?: string | undefined;
  readonly spellcheck?: string | undefined;
  readonly autocomplete?: string | undefined;
  readonly min?: string | undefined;
  readonly max?: string | undefined;
  readonly step?: string | undefined;
}): Markup => (
  <input
    class={cn(controlVariants({ kind: "input" }), inputToneClass(tone), inputClass)}
    {...rest}
  />
);

export const CellCheckbox = ({
  checked,
  disabled,
  onChange,
  ...aria
}: {
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  readonly onChange?: (() => Action | undefined) | undefined;
  readonly [name: `aria-${string}`]: string | undefined;
}): Markup => (
  <label class="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center md:min-h-8 md:min-w-8">
    <input
      class="size-4 accent-primary"
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      {...aria}
    />
  </label>
);

export type ActionButtonLook =
  | "notification"
  | "iconGhost"
  | "menuTrigger"
  | "menuButton"
  | "menuItem"
  | "dangerMenuItem"
  | "nav"
  | "step"
  | "choiceCard"
  | "pill"
  | "removeChip";

const actionButtonClass = (o: {
  readonly look: ActionButtonLook;
  readonly unread?: boolean | undefined;
  readonly layout?: "row" | "column" | undefined;
  readonly selected?: boolean | undefined;
}): string => {
  switch (o.look) {
    case "notification":
      return cn(
        "flex min-h-11 w-full cursor-pointer flex-col gap-0.5 rounded-control border-0 bg-transparent px-3 py-2 text-left text-on-surface hover:bg-surface-container md:min-h-9",
        o.unread === true ? "font-medium" : "text-on-surface-variant",
      );
    case "iconGhost":
      return cn(buttonVariants({ variant: "ghost", size: "icon" }), "relative");
    case "menuTrigger":
      return "flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface-container-lowest px-2.5 py-2 text-left md:min-h-9";
    case "menuItem":
      return ui.menuItem;
    case "dangerMenuItem":
      return cn(ui.menuItem, "text-error");
    case "menuButton":
      return cn(buttonVariants({ variant: "secondary" }), "gap-1.5");
    case "nav":
      return cn(ui.navItem, "cursor-pointer border-0 bg-transparent");
    case "step":
      return "flex min-h-11 cursor-pointer items-center gap-2 rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2 text-left text-xs text-on-surface-variant aria-[current=step]:border-primary aria-[current=step]:bg-primary-container aria-[current=step]:font-semibold aria-[current=step]:text-on-primary-container md:min-h-9";
    case "choiceCard":
      return o.layout !== undefined || o.selected !== undefined
        ? selectableCardVariants({
            layout: o.layout ?? "column",
            selected: o.selected === true,
          })
        : "flex cursor-pointer flex-col gap-1.5 rounded-panel border border-outline-variant bg-surface-container-lowest p-3.5 text-left aria-[pressed=true]:border-primary aria-[pressed=true]:bg-primary-container aria-[pressed=true]:text-on-primary-container";
    case "pill":
      return "inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-control border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 text-xs aria-[current=true]:border-primary aria-[current=true]:bg-primary-container aria-[current=true]:text-on-primary-container md:min-h-8 md:min-w-8";
    case "removeChip":
      return "inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface md:min-h-8 md:min-w-8";
  }
};

export function ActionButton({
  look,
  unread,
  layout,
  selected,
  class: buttonClass,
  children,
  ...rest
}: {
  readonly look: ActionButtonLook;
  readonly unread?: boolean | undefined;
  readonly layout?: "row" | "column" | undefined;
  readonly selected?: boolean | undefined;
  readonly class?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onClick?: Action | undefined;
  readonly children?: Children;
  readonly [name: `aria-${string}`]: string | undefined;
  readonly [name: `data-${string}`]: string | undefined;
}): Markup {
  return (
    <button
      type="button"
      class={cn(actionButtonClass({ look, unread, layout, selected }), buttonClass)}
      {...rest}
    >
      {children}
    </button>
  );
}
