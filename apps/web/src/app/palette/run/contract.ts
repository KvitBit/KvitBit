/**
 * What the palette hands an in-palette command (`Execution` `Run`) and what it gets back. The
 * shell runs the Effect through `RunShell`, so a runner may use `LocalStore` and `LocalSession`
 * but never the transport. Shell-owned commands (sign-out, theme, language, Workspace switch,
 * the inbox) never reach a runner: `SHELL_COMMANDS` lists them.
 */

import { type UserId, WorkspaceId, WorkspaceSlug } from "@kvitbit/domain/contract";
import type { ViewModels } from "@kvitbit/ui-port";
import type { CommandId, Subject } from "@kvitbit/ui-port/commands";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { Failure } from "../../api";
import type { Locale } from "../../prefs";
import type { ShellServices } from "../../shell-commands";

/** Run commands the shell update handles itself (no runner). */
export const SHELL_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  "account.signOut",
  "help.feedback",
  "workspace.switch",
  "notifications.open",
  "ui.theme.light",
  "ui.theme.dark",
  "ui.theme.system",
  "ui.locale.cs",
  "ui.locale.en",
  "ui.locale.pl",
  "ui.locale.sk",
  "ui.locale.uk",
  "ui.locale.vi",
]);

export const RunWorkspace = Schema.Struct({ id: WorkspaceId, slug: WorkspaceSlug });
export type RunWorkspace = typeof RunWorkspace.Type;

export interface RunRequest {
  readonly id: CommandId;
  /** The record the command acts on (the page's, or the one drilled into); `null` for none. */
  readonly subject: Subject | null;
  /** Parameter-step values by `ParamSpec.name`, trimmed; an optional one left blank is `""`. */
  readonly params: Readonly<Record<string, string>>;
  readonly workspace: RunWorkspace | null;
  /** The signed-in user; `null` signed out. */
  readonly userId: UserId | null;
  /** The page the palette opened on (a share link's token, a CLI code). */
  readonly route: ViewModels.Route;
  readonly locale: Locale;
  /** `YYYY-MM-DD` in UTC, for date defaults. */
  readonly today: string;
  /**
   * The idempotency key of every idempotent call: fresh per submission, the same when the user
   * retries a run that failed retryably (same command, record and values, palette still open).
   */
  readonly requestKey: string;
}

/**
 * `Done`: an optional toast (already localized), an optional in-app path to open, `refresh` when
 * the mounted page must reload to show the change, `session` when the session (memberships)
 * must reload; with both, the shell navigates only after the session reloaded. `Cancelled`: the
 * user dismissed a platform prompt; returns to the palette quietly with no error. `Failed`: shown
 * in the palette, which stays open.
 */
export const RunOutcome = Schema.Union([
  Schema.TaggedStruct("Done", {
    toast: Schema.NullOr(Schema.String),
    navigate: Schema.NullOr(Schema.String),
    refresh: Schema.Boolean,
    session: Schema.Boolean,
  }),
  Schema.TaggedStruct("Cancelled", {}),
  Schema.TaggedStruct("Failed", { failure: Failure }),
]);
export type RunOutcome = typeof RunOutcome.Type;

export type Runner = (request: RunRequest) => Effect.Effect<RunOutcome, never, ShellServices>;

export const done = (
  options: Partial<Omit<Extract<RunOutcome, { readonly _tag: "Done" }>, "_tag">> = {},
): RunOutcome => ({
  _tag: "Done",
  toast: options.toast ?? null,
  navigate: options.navigate ?? null,
  refresh: options.refresh ?? false,
  session: options.session ?? false,
});

export const cancelled = (): RunOutcome => ({ _tag: "Cancelled" });

export const failed = (failure: Failure): RunOutcome => ({ _tag: "Failed", failure });
