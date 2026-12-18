/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Command palette primitives: a native modal `<dialog>` (the browser supplies the top layer,
 * the inert page, focus containment and focus return), an ARIA 1.2 combobox over a grouped
 * listbox (`aria-activedescendant`: focus stays in the field), and the trigger button. They take
 * already-translated strings and Actions; `app/palette/view.tsx` composes them.
 */

import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";

import {
  DismissOutside,
  FocusOnMount,
  FocusOnStep,
  RevealSelected,
} from "./command-palette-mounts";
import type { Markup } from "./html";
import { Icon } from "./icons";
import { ariaKeyshortcuts, formatShortcut } from "./sdk";
import { buttonVariants, cn, ui } from "./styles";

export const CommandDialog = ({
  open,
  labelledBy,
  onCancel,
  onKey,
  children,
}: {
  readonly open: boolean;
  readonly labelledBy: string;
  /** Escape where the field does not take it, the back gesture, a click outside. */
  readonly onCancel: Action;
  /** One keydown handler for the dialog; a returned Action also prevents the default. */
  readonly onKey: (payload: Html.KeyPayload) => Action | undefined;
  readonly children?: Markup | null | false;
}): Markup => (
  <dialog
    class="kb-palette"
    data-slot="command-palette"
    aria-labelledby={labelledBy}
    modal={open}
    onCancel={onCancel}
    onMount={DismissOutside({}).pipe(Mount.map(() => onCancel))}
    use={(node) => node.on("keydown", onKey, { preventDefault: true })}
    {...{ closedby: "any" }}
  >
    {children}
  </dialog>
);

/**
 * The palette's field. Over a list it is an ARIA combobox; a parameter step without choices
 * takes free text, so it is a plain text field named by `label`. `step` changes when the step
 * does; the field takes focus back then.
 */
export const CommandInput = ({
  value,
  placeholder,
  step,
  combobox,
  onInput,
}: {
  readonly value: string;
  readonly placeholder: string;
  readonly step: string;
  readonly combobox:
    | {
        readonly listId: string;
        /** The highlighted option's id; `null` when the list is empty. */
        readonly activeId: string | null;
        readonly labelledBy: string;
      }
    | { readonly label: string };
  readonly onInput: (value: string) => Action;
}): Markup => (
  <div class="flex items-center gap-2 border-b border-outline-variant px-3 text-on-surface-variant">
    <Icon name="search" />
    <input
      type="text"
      placeholder={placeholder}
      class="min-h-12 w-full min-w-0 flex-1 bg-transparent text-base text-on-surface outline-none placeholder:text-on-surface-variant"
      value={value}
      onMount={FocusOnStep({ key: step })}
      onInput={(payload) => onInput(payload.value)}
      {...("label" in combobox
        ? { "aria-label": combobox.label }
        : {
            role: "combobox",
            "aria-expanded": combobox.activeId === null ? "false" : "true",
            "aria-controls": combobox.listId,
            "aria-autocomplete": "list",
            "aria-activedescendant": combobox.activeId ?? undefined,
            "aria-labelledby": combobox.labelledBy,
          })}
      {...{ autofocus: true, autocomplete: "off", spellcheck: "false" }}
    />
    <kbd class={ui.kbd}>Esc</kbd>
  </div>
);

export const CommandList = ({
  id,
  labelledBy,
  activeId,
  children,
}: {
  readonly id: string;
  readonly labelledBy: string;
  readonly activeId: string | null;
  readonly children?: Markup | ReadonlyArray<Markup>;
}): Markup => (
  <div
    id={id}
    role="listbox"
    aria-labelledby={labelledBy}
    class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
    onMount={RevealSelected({ id: activeId ?? "" })}
  >
    {children}
  </div>
);

/** A titled group of options (a `fieldset` is the native `group` role). */
export const CommandGroup = ({
  id,
  heading,
  children,
}: {
  readonly id: string;
  readonly heading: string;
  readonly children?: Markup | ReadonlyArray<Markup>;
}): Markup => (
  <fieldset aria-labelledby={id} class="m-0 flex min-w-0 flex-col border-0 p-0">
    <div id={id} class="px-3 pt-3 pb-1 text-xs font-semibold text-on-surface-variant">
      {heading}
    </div>
    {children}
  </fieldset>
);

/** A matched part of an option's text. */
export const Match = ({ children }: { readonly children?: string }): Markup => (
  // The text keeps the row's colour (contrast on a selected row); weight and an underline mark it.
  <mark class="bg-transparent font-semibold">{children}</mark>
);

export const CommandOption = ({
  id,
  selected,
  disabled,
  title,
  detail,
  badge,
  onPick,
}: {
  readonly id: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly title: ReadonlyArray<Markup>;
  readonly detail: ReadonlyArray<Markup>;
  readonly badge: string | null;
  readonly onPick: Action;
}): Markup => (
  <div
    id={id}
    role="option"
    tabIndex={-1}
    aria-selected={selected ? "true" : "false"}
    aria-disabled={disabled ? "true" : undefined}
    data-slot="palette-row"
    class={cn(
      "flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-3 py-2 text-sm md:min-h-10",
      selected
        ? "bg-secondary-container text-on-secondary-container"
        : "text-on-surface hover:bg-surface-container-high",
      disabled ? "opacity-70" : undefined,
    )}
    // The keyboard path is the combobox (arrows + Enter on the field); a press keeps focus
    // there, and a click picks the option.
    use={(node) =>
      node.on("mousedown", () => undefined, { preventDefault: "always" }).on("click", onPick)
    }
  >
    <span class="flex min-w-0 flex-1 flex-col">
      <span class="truncate">{title}</span>
      {detail.length > 0 && <span class="truncate text-xs text-on-surface-variant">{detail}</span>}
    </span>
    {badge !== null && (
      <span class="flex-none rounded-full border border-outline-variant px-2 py-0.5 text-xs text-on-surface-variant">
        {badge}
      </span>
    )}
  </div>
);

/**
 * A palette step's button. `initial`: focused when it appears (the safe Cancel of a
 * confirmation), since `autofocus` only applies when the dialog opens. `disabled` is
 * `aria-disabled`: the button keeps focus while a command runs, and the update ignores it.
 */
export const CommandButton = ({
  label,
  variant,
  initial,
  busy,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly variant: "primary" | "secondary" | "danger" | "ghost";
  readonly initial: boolean;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onClick: Action;
}): Markup => (
  <button
    type="button"
    class={cn(
      buttonVariants({ variant }),
      "aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
    )}
    data-variant={variant}
    aria-disabled={disabled ? "true" : undefined}
    aria-busy={busy ? "true" : undefined}
    onMount={initial ? FocusOnMount({}) : undefined}
    onClick={onClick}
    {...(initial ? { autofocus: true } : {})}
  >
    {label}
  </button>
);

/** The step back from a drill-down or a command's parameter step. */
export const CommandBack = ({
  label,
  title,
  onClick,
}: {
  readonly label: string;
  readonly title: string;
  readonly onClick: Action;
}): Markup => (
  <div class="flex items-center gap-2 border-b border-outline-variant px-3 py-2 text-sm">
    <button
      type="button"
      class={buttonVariants({ variant: "ghost", size: "small" })}
      aria-label={label}
      onClick={onClick}
    >
      <Icon name="chevron" />
    </button>
    <span class="truncate font-medium">{title}</span>
  </div>
);

/**
 * Opens the palette. `compact`: app and account headers (the label shows from 640px);
 * `subtle`: the public header, an icon and the shortcut.
 */
export const CommandTrigger = ({
  label,
  text,
  look,
  onClick,
}: {
  readonly label: string;
  readonly text: string;
  readonly look: "compact" | "subtle";
  readonly onClick: Action;
}): Markup => (
  <button
    type="button"
    data-testid="palette-trigger"
    data-look={look}
    aria-label={label}
    aria-keyshortcuts={ariaKeyshortcuts("mod+k")}
    aria-haspopup="dialog"
    class={cn(
      buttonVariants({ variant: look === "compact" ? "secondary" : "ghost", size: "small" }),
      "gap-2 px-2",
      look === "compact"
        ? "text-on-surface-variant @[640px]:min-w-40 @[640px]:justify-start"
        : undefined,
    )}
    onClick={onClick}
  >
    <Icon name="search" />
    {look === "compact" && <span class="hidden flex-1 text-left @[640px]:inline">{text}</span>}
    <kbd class={cn(ui.kbd, "hidden @[480px]:inline")}>{formatShortcut("mod+k")}</kbd>
  </button>
);
