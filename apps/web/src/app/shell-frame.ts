import { tag } from "@kvitbit/effect-ui-jsx/runtime";
import type { Markup } from "../ui/html";
import type { PageServices } from "./api";
import type { RunApi } from "./commands";
import type { Prefs } from "./prefs";

/** Route pages subscribe to the store (e.g. while edits are queued), so the shell needs it too. */
export type ShellMarkup = Markup<RunApi | PageServices>;

/**
 * Isolates the single `R !== never` composition boundary in the web app (`RoutePage -> Shell`).
 * Standard `.tsx` evaluates JSX elements to `Markup` (`R = never`), so the containers that carry
 * the routed page compose through `tag(...)` to preserve `RunApi | PageServices` without erasure.
 */
export const composePageSlot = (input: {
  readonly notice: Markup | false;
  readonly page: ShellMarkup;
}): ShellMarkup =>
  tag("div", { class: "contents" }, tag("div", { class: "contents" }, input.notice), input.page);

export const composePublicFrame = (input: {
  readonly header: Markup;
  readonly main: ShellMarkup;
  readonly footer: Markup;
}): ShellMarkup =>
  tag(
    "div",
    { class: "@container flex min-h-dvh flex-col", "data-slot": "public" },
    input.header,
    tag(
      "main",
      {
        class:
          "@container flex flex-1 flex-col pr-[var(--kb-inset-right)] pl-[var(--kb-inset-left)]",
        id: "main",
      },
      input.main,
    ),
    input.footer,
  );

export const composeWorkspaceFrame = (input: {
  readonly sidebar: Markup;
  readonly header: Markup;
  readonly main: ShellMarkup;
  readonly bottomNav: Markup;
}): ShellMarkup =>
  tag(
    "div",
    {
      class:
        "grid min-h-dvh grid-cols-[minmax(0,1fr)] min-[901px]:grid-cols-[calc(248px+var(--kb-inset-left))_minmax(0,1fr)]",
      "data-slot": "app",
    },
    input.sidebar,
    tag(
      "div",
      {
        class:
          "@container flex min-w-0 flex-col [--kb-column-inset-left:var(--kb-inset-left)] min-[901px]:[--kb-column-inset-left:0px]",
      },
      input.header,
      tag(
        "main",
        {
          class:
            "@container grow pr-[var(--kb-inset-right)] pl-[var(--kb-column-inset-left)] min-[901px]:pb-[var(--kb-inset-bottom)]",
          id: "main",
        },
        input.main,
      ),
      input.bottomNav,
    ),
  );

export const composeShellRoot = (input: {
  readonly prefs: Prefs;
  readonly theme: Markup;
  readonly skipLink: Markup;
  readonly systemNotice: Markup | false;
  readonly signOutConsent: Markup;
  readonly chrome: ShellMarkup;
  readonly palette: Markup;
  readonly toasts: Markup;
}): ShellMarkup =>
  tag(
    "div",
    {
      class: "kb-root",
      "data-style": input.prefs.style,
      "data-contrast": input.prefs.contrast,
      "data-theme": input.prefs.mode === "system" ? undefined : input.prefs.mode,
      lang: input.prefs.locale,
    },
    input.theme,
    input.skipLink,
    input.systemNotice,
    input.signOutConsent,
    input.chrome,
    input.palette,
    input.toasts,
  );
