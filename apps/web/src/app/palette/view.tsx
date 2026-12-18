/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * The command palette in the shell: the rows of `rows.ts` in the `ui/command-palette` dialog,
 * the parameter and confirmation steps, and a polite live region for result counts and run
 * status. The header triggers open it too.
 */

import type { Html } from "@effect/ui/html";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import {
  type CommandId,
  commandCopy,
  commandSpec,
  copyLocale,
  type PaletteTextKey,
  paletteText,
  type Range,
} from "@kvitbit/ui-port/commands";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import {
  CommandBack,
  CommandButton,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandList,
  CommandOption,
  CommandTrigger,
  Match,
} from "../../ui/command-palette";
import type { Markup } from "../../ui/html";
import { cn } from "../../ui/styles";
import { textOf, translator } from "../i18n";
import type { Locale } from "../prefs";
import { Message, type Model } from "../root";
import { chrome } from "./copy";
import {
  type Badge,
  clampSelected,
  paletteRows,
  type Row,
  type RowGroup,
  subjectTitle,
} from "./rows";
import { PaletteKey, type PaletteState, type PaletteStep } from "./schema";

const TITLE_ID = "kb-palette-title";
const LIST_ID = "kb-palette-list";
const rowId = (index: number): string => `kb-palette-row-${index}`;

const isKey = Schema.is(PaletteKey);

const text = (locale: Locale) => paletteText(copyLocale(locale));

// --- Keyboard ------------------------------------------------------------------------------------

const inputText = (palette: PaletteState): string =>
  palette.step._tag === "Params" ? palette.draft : palette.query;

/**
 * Escape always steps back (and stops the browser's close request); the list keys only while
 * typing in the field, so Enter on a button stays a click. Backspace pops only an empty field.
 */
const keyHandler =
  (palette: PaletteState, send: Send<Message>) =>
  ({ key, composing, editable }: Html.KeyPayload) => {
    if (composing || !isKey(key)) return;
    if (key === "Escape") return send(Message.PressedPaletteKey({ key }));
    if (!editable || (key === "Backspace" && inputText(palette) !== "")) return;
    return send(Message.PressedPaletteKey({ key }));
  };

// --- Rows ----------------------------------------------------------------------------------------

/** The text split at the matched ranges. */
const highlighted = (value: string, ranges: ReadonlyArray<Range>): ReadonlyArray<Markup> => {
  const parts: Array<Markup> = [];
  let at = 0;
  for (const range of ranges) {
    if (range.start > at) parts.push(<span>{Str.slice(at, range.start)(value)}</span>);
    parts.push(<Match>{Str.slice(range.start, range.end)(value)}</Match>);
    at = range.end;
  }
  if (at < value.length) parts.push(<span>{Str.slice(at)(value)}</span>);
  return parts;
};

const BADGE_KEY: Readonly<Record<Exclude<Badge, null>, PaletteTextKey>> = {
  offline: "palette.badge.offline",
  pending: "palette.badge.pending",
  archived: "palette.badge.archived",
};

const badgeText = (locale: Locale, badge: Badge): string | null =>
  badge === null ? null : text(locale)(BADGE_KEY[badge]);

const rowView =
  (selected: number, locale: Locale, send: Send<Message>) =>
  (row: Row): Markup => (
    <CommandOption
      id={rowId(row.index)}
      selected={row.index === selected}
      disabled={row.badge === "offline"}
      title={highlighted(row.title, row.titleRanges)}
      detail={row.detail === "" ? [] : highlighted(row.detail, row.detailRanges)}
      badge={badgeText(locale, row.badge)}
      onPick={send(Message.ClickedPaletteRow({ index: row.index }))}
    />
  );

const groupView =
  (selected: number, locale: Locale, send: Send<Message>) =>
  (group: RowGroup): Markup => (
    <CommandGroup id={`kb-palette-group-${group.key}`} heading={group.heading}>
      {Arr.map(group.rows, rowView(selected, locale, send))}
    </CommandGroup>
  );

// --- Steps ---------------------------------------------------------------------------------------

const stepCommand = (step: PaletteStep): CommandId | null =>
  step._tag === "Browse" ? null : step.command;

const commandTitle = (locale: Locale, id: CommandId): string =>
  commandCopy(id, copyLocale(locale)).title;

const runOf = (id: CommandId) =>
  Option.flatMap(commandSpec(id), (spec) =>
    spec.execution._tag === "Run" ? Option.some(spec.execution) : Option.none(),
  );

const paramLabel = (locale: Locale, step: PaletteStep): string => {
  if (step._tag !== "Params") return "";
  if (step.command === "workspace.switch") return chrome(locale)("workspace");
  const param = Option.getOrUndefined(runOf(step.command))?.params[step.index];
  return param === undefined ? "" : text(locale)(`palette.param.${param.kind}`);
};

const crumbTitle = (locale: Locale, palette: PaletteState): string | null => {
  const id = stepCommand(palette.step);
  return id === null ? (palette.record?.title ?? null) : commandTitle(locale, id);
};

const Confirm = ({
  id,
  target,
  running,
  locale,
  send,
}: {
  readonly id: CommandId;
  /** The record it acts on, so a destructive confirmation names what it changes. */
  readonly target: string | null;
  readonly running: boolean;
  readonly locale: Locale;
  readonly send: Send<Message>;
}): Markup => {
  const destructive = Option.exists(runOf(id), (run) => run.confirm === "destructive");
  return (
    <div class="flex flex-col gap-3 px-4 py-4" data-slot="palette-confirm">
      <p class="text-sm text-on-surface">{commandTitle(locale, id)}</p>
      {target !== null && (
        <p class="truncate text-base font-semibold text-on-surface" data-slot="palette-target">
          {target}
        </p>
      )}
      {destructive && (
        <p class="text-sm text-error">{text(locale)("palette.confirm.destructive")}</p>
      )}
      <div class="flex justify-end gap-2">
        <CommandButton
          label={chrome(locale)("cancel")}
          variant="secondary"
          initial={true}
          busy={false}
          disabled={running}
          onClick={send(Message.ClickedPaletteBack())}
        />
        <CommandButton
          label={running ? chrome(locale)("running") : text(locale)("palette.confirm.run")}
          variant={destructive ? "danger" : "primary"}
          initial={false}
          busy={running}
          disabled={running}
          onClick={send(Message.ClickedPaletteConfirm())}
        />
      </div>
    </div>
  );
};

// --- Status --------------------------------------------------------------------------------------

const countText = (locale: Locale, count: number): string => {
  if (count === 0) return chrome(locale)("noResults");
  return count === 1
    ? chrome(locale)("oneResult")
    : chrome(locale)("results", { count: String(count) });
};

const statusText = (locale: Locale, palette: PaletteState, count: number): string => {
  const status = palette.status;
  if (status === null) return palette.step._tag === "Browse" ? countText(locale, count) : "";
  return status._tag === "Info" ? status.text : textOf(translator(locale), status.failure.text);
};

const Footer = ({
  palette,
  locale,
  count,
}: {
  readonly palette: PaletteState;
  readonly locale: Locale;
  readonly count: number;
}): Markup => (
  <div class="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant px-3 py-2">
    <p
      aria-live="polite"
      data-slot="palette-status"
      class={cn(
        "min-h-5 text-xs",
        palette.status?._tag === "Failed" ? "text-error" : "text-on-surface-variant",
      )}
    >
      {statusText(locale, palette, count)}
    </p>
    <span class="hidden text-xs text-on-surface-variant @[520px]:inline">
      {text(locale)("palette.hint.prefixes")}
    </span>
  </div>
);

// --- Dialog --------------------------------------------------------------------------------------

const Search = ({
  model,
  send,
}: {
  readonly model: Model;
  readonly send: Send<Message>;
}): Markup => {
  const { palette } = model;
  const { step } = palette;
  const locale = model.prefs.locale;
  const rows = paletteRows(model);
  const count = rows.rows.length;
  const selected = clampSelected({ selected: palette.selected, count });
  const activeId = count === 0 ? null : rowId(selected);
  // A parameter step lists choices only for a Workspace; other parameters take free text.
  const listed = step._tag !== "Params" || step.command === "workspace.switch";
  const label = paramLabel(locale, step);
  const placeholder =
    step._tag === "Params"
      ? chrome(locale)("paramPrompt", { label })
      : text(locale)("palette.placeholder");
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <CommandInput
        value={inputText(palette)}
        placeholder={placeholder}
        step={`${step._tag}:${step._tag === "Params" ? step.index : ""}:${palette.record?.key ?? ""}`}
        combobox={listed ? { listId: LIST_ID, activeId, labelledBy: TITLE_ID } : { label }}
        onInput={(value) => send(Message.ChangedPaletteInput({ value }))}
      />
      {listed && (
        <CommandList id={LIST_ID} labelledBy={TITLE_ID} activeId={activeId}>
          {Arr.map(rows.groups, groupView(selected, locale, send))}
        </CommandList>
      )}
      <Footer palette={palette} locale={locale} count={count} />
    </div>
  );
};

const Body = ({ model, send }: { readonly model: Model; readonly send: Send<Message> }): Markup => {
  const { palette } = model;
  const locale = model.prefs.locale;
  const crumb = crumbTitle(locale, palette);
  const asked = stepCommand(palette.step);
  const confirming = palette.step._tag === "Confirm" || palette.step._tag === "Running";
  return (
    <div class="@container flex min-h-0 flex-1 flex-col">
      <h2 id={TITLE_ID} class="sr-only">
        {chrome(locale)("title")}
      </h2>
      {crumb !== null && (
        <CommandBack
          label={text(locale)("palette.confirm.back")}
          title={crumb}
          onClick={send(Message.ClickedPaletteBack())}
        />
      )}
      {confirming && asked !== null ? (
        <div class="flex flex-col">
          <Confirm
            id={asked}
            target={subjectTitle({ model, subject: palette.step.subject })}
            running={palette.step._tag === "Running"}
            locale={locale}
            send={send}
          />
          <Footer palette={palette} locale={locale} count={0} />
        </div>
      ) : (
        <Search model={model} send={send} />
      )}
    </div>
  );
};

export const PaletteDialog = ({
  model,
  send,
}: {
  readonly model: Model;
  readonly send: Send<Message>;
}): Markup => (
  <CommandDialog
    open={model.palette.open}
    labelledBy={TITLE_ID}
    onCancel={send(Message.CancelledPalette())}
    onKey={keyHandler(model.palette, send)}
  >
    {model.palette.open && <Body model={model} send={send} />}
  </CommandDialog>
);

export const PaletteTrigger = ({
  locale,
  send,
  look,
}: {
  readonly locale: Locale;
  readonly send: Send<Message>;
  readonly look: "compact" | "subtle";
}): Markup => (
  <CommandTrigger
    label={chrome(locale)("triggerLabel")}
    text={chrome(locale)("trigger")}
    look={look}
    onClick={send(Message.ClickedPaletteTrigger())}
  />
);
