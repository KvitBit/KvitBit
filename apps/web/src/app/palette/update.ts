/**
 * The palette's part of the shell update. It answers with the next Model, its own commands and
 * `follow`: shell messages to apply next (a toast, navigation, sign-out, preferences), so the
 * shell's existing paths do that work.
 */

import { Command, type Component } from "@effect/ui";
import type { WorkspaceSlug } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import {
  type CommandId,
  type CommandSpec,
  commandSpec,
  copyLocale,
  type PaletteItem,
  paletteText,
  parseQuery,
  releaseSearchCaches,
  type Subject,
} from "@kvitbit/ui-port/commands";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { FEEDBACK_OPEN_EVENT } from "../../runtime/feedback/shortcut";
import type { Failure } from "../api";
import { textOf, translator } from "../i18n";
import type { Intent } from "../intent";
import type { Locale, Prefs } from "../prefs";
import { Message, type Model } from "../root";
import { href } from "../routing";
import { type RunShell, shellCommand } from "../shell-commands";
import {
  debounceSearch,
  loadPalette,
  type PreferenceChange,
  rememberEntry,
  runInPalette,
  saveAccountPreferences,
  searchRemote,
} from "./commands";
import { currentWorkspace, paletteUser, routeAt } from "./context";
import { chrome } from "./copy";
import { clampSelected, type PaletteRows, paletteRows, type Row, releaseRows } from "./rows";
import type { RunOutcome } from "./run/contract";
import {
  initialPalette,
  PALETTE_MESSAGES,
  type PaletteKey,
  type PaletteRetry,
  type PaletteState,
  type PaletteStatus,
  type PaletteStep,
} from "./schema";

export type PaletteMessage = Extract<
  Message,
  {
    readonly _tag:
      | "PressedPaletteShortcut"
      | "ClickedPaletteTrigger"
      | "CancelledPalette"
      | "ChangedPaletteInput"
      | "PressedPaletteKey"
      | "ClickedPaletteRow"
      | "ClickedPaletteConfirm"
      | "ClickedPaletteBack"
      | "LoadedPalette"
      | "PaletteSearchDue"
      | "GotPaletteRemote"
      | "SavedPaletteRecents"
      | "ChangedPaletteOnline"
      | "PaletteRan";
  }
>;

export const isPaletteMessage = (message: Message): message is PaletteMessage =>
  PALETTE_MESSAGES.has(message._tag);

export interface PaletteReturn {
  readonly model: Model;
  readonly commands?: ReadonlyArray<Command.Command<Message | Component.Noop, RunShell>>;
  /** Shell messages to apply after this one, in order. */
  readonly follow?: ReadonlyArray<Message>;
}

/** Server search starts at this many characters. */
const REMOTE_MIN = 2;

const withPalette = (model: Model, patch: Partial<PaletteState>): Model => ({
  ...model,
  palette: { ...model.palette, ...patch },
});

const intent = (model: Model, value: Intent): Message =>
  Message.PageIntent({ path: model.path, intent: value });

const workspaceIdOf = (model: Model) => currentWorkspace(model)?.id ?? null;

// --- Open and close ------------------------------------------------------------------------------

const release = Schema.Undefined.pipe(
  shellCommand(
    "Palette.Release",
    Effect.sync((): undefined => {
      releaseRows();
      releaseSearchCaches();
    }),
  ),
  Command.asNoop,
);

const open = (model: Model): PaletteReturn => {
  const loadSeq = model.palette.loadSeq + 1;
  return {
    model: withPalette(model, {
      ...initialPalette,
      open: true,
      online: model.palette.online,
      recents: model.palette.recents,
      loadSeq,
      searchSeq: model.palette.searchSeq,
      runSeq: model.palette.runSeq,
    }),
    commands: [loadPalette({ seq: loadSeq, workspaceId: workspaceIdOf(model) })],
  };
};

/** Closes and drops the snapshot; the sequence numbers keep counting so late replies are ignored. */
export const closePalette = (model: Model): PaletteReturn =>
  model.palette.open
    ? {
        model: withPalette(model, {
          ...initialPalette,
          online: model.palette.online,
          recents: model.palette.recents,
          loadSeq: model.palette.loadSeq,
          searchSeq: model.palette.searchSeq + 1,
          runSeq: model.palette.runSeq,
        }),
        commands: [release],
      }
    : { model };

/** A running command keeps the palette open until its reply (the dialog shows the progress). */
const closeUnlessRunning = (model: Model): PaletteReturn =>
  model.palette.step._tag === "Running" ? { model } : closePalette(model);

const closeWith = (model: Model, follow: ReadonlyArray<Message>): PaletteReturn => {
  const closed = closePalette(model);
  return { ...closed, follow: [...(closed.follow ?? []), ...follow] };
};

// --- Steps ---------------------------------------------------------------------------------------

const status = (model: Model, value: PaletteStatus | null): PaletteReturn => ({
  model: withPalette(model, { status: value }),
});

const info = (model: Model, text: string): PaletteReturn => status(model, { _tag: "Info", text });

const runRequest = (
  model: Model,
  id: CommandId,
  subject: Subject | null,
  values: Readonly<Record<string, string>>,
) => {
  const workspace = currentWorkspace(model);
  return {
    id,
    subject,
    params: values,
    workspace: workspace === null ? null : { id: workspace.id, slug: workspace.slug },
    userId: paletteUser(model),
    route: model.route,
    locale: model.prefs.locale,
    today: model.today,
  };
};

const sameValues = (
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean => {
  const keys = Rec.keys(a);
  return keys.length === Rec.keys(b).length && Arr.every(keys, (key) => a[key] === b[key]);
};

/** The failed run's key when this run repeats it exactly; `null` mints a fresh one. */
const retryKey = (retry: PaletteRetry | null, run: Omit<PaletteRetry, "requestKey">) =>
  retry !== null &&
  retry.command === run.command &&
  (retry.subject?.id ?? null) === (run.subject?.id ?? null) &&
  sameValues(retry.values, run.values)
    ? retry.requestKey
    : null;

const withRemembered = (model: Model, key: string, result: PaletteReturn): PaletteReturn => ({
  ...result,
  commands: [...(result.commands ?? []), rememberEntry({ workspaceId: workspaceIdOf(model), key })],
});

const THEMES: Partial<Record<CommandId, Prefs["mode"]>> = {
  "ui.theme.light": "light",
  "ui.theme.dark": "dark",
  "ui.theme.system": "system",
};

const LOCALES: Partial<Record<CommandId, Locale>> = {
  "ui.locale.cs": "cs",
  "ui.locale.en": "en",
  "ui.locale.pl": "pl",
  "ui.locale.sk": "sk",
  "ui.locale.uk": "uk",
  "ui.locale.vi": "vi",
};

const prefsChange = (id: CommandId): PreferenceChange | null => {
  const mode = THEMES[id];
  if (mode !== undefined) return { _tag: "Mode", mode };
  const locale = LOCALES[id];
  return locale === undefined ? null : { _tag: "Locale", locale };
};

const setPrefs = (model: Model, change: PreferenceChange): PaletteReturn => {
  const prefs: Prefs =
    change._tag === "Mode"
      ? { ...model.prefs, mode: change.mode }
      : { ...model.prefs, locale: change.locale };
  const closed = closeWith(model, [Message.ChangedPrefs({ prefs })]);
  const signedIn = model.session._tag === "SignedIn";
  return signedIn
    ? {
        ...closed,
        commands: [...(closed.commands ?? []), Command.asNoop(saveAccountPreferences(change))],
      }
    : closed;
};

/** Commands the shell performs itself (sign-out through `signOutCommand`, the inbox, prefs). */
const openFeedback = Schema.Undefined.pipe(
  shellCommand(
    "Palette.OpenFeedback",
    Effect.sync((): undefined => {
      globalThis.dispatchEvent(new Event(FEEDBACK_OPEN_EVENT));
    }),
  ),
  Command.asNoop,
);

const feedback = (model: Model): PaletteReturn => {
  const enabled = model.session._tag === "SignedIn" && model.session.user.feedbackEnabled === true;
  if (!enabled) return info(model, chrome(model.prefs.locale)("feedbackUnavailable"));
  const closed = closePalette(model);
  return { ...closed, commands: [...(closed.commands ?? []), openFeedback] };
};

/** What the shell does for `id` itself; `null` for a runner's command. */
export const shellRun = ({
  model,
  id,
}: {
  readonly model: Model;
  readonly id: CommandId;
}): PaletteReturn | null => {
  if (id === "account.signOut") return closeWith(model, [Message.ClickedSignOut()]);
  if (id === "help.feedback") return feedback(model);
  if (id === "notifications.open")
    return closeWith(model, model.notifications.inboxOpen ? [] : [Message.ToggledInbox()]);
  const change = prefsChange(id);
  return change === null ? null : setPrefs(model, change);
};

const execute = (
  model: Model,
  id: CommandId,
  subject: Subject | null,
  values: Readonly<Record<string, string>>,
): PaletteReturn => {
  const handled = shellRun({ model, id });
  const runSeq = model.palette.runSeq + 1;
  const result: PaletteReturn = handled ?? {
    model: withPalette(model, {
      step: { _tag: "Running", command: id, subject, values },
      status: { _tag: "Info", text: chrome(model.prefs.locale)("running") },
      runSeq,
    }),
    commands: [
      runInPalette({
        seq: runSeq,
        request: runRequest(model, id, subject, values),
        requestKey: retryKey(model.palette.retry, { command: id, subject, values }),
      }),
    ],
  };
  return withRemembered(model, `cmd:${id}`, result);
};

/** After the parameters: the confirmation step, or straight to running. */
const proceed = (
  model: Model,
  spec: CommandSpec,
  subject: Subject | null,
  values: Readonly<Record<string, string>>,
): PaletteReturn =>
  spec.execution._tag === "Run" && spec.execution.confirm !== "none"
    ? {
        model: withPalette(model, {
          step: { _tag: "Confirm", command: spec.id, subject, values },
          status: null,
        }),
      }
    : execute(model, spec.id, subject, values);

const paramsOf = (id: CommandId) =>
  Option.match(commandSpec(id), {
    onNone: () => [],
    onSome: (spec) => (spec.execution._tag === "Run" ? spec.execution.params : []),
  });

const begin = (model: Model, spec: CommandSpec, subject: Subject | null): PaletteReturn =>
  paramsOf(spec.id).length > 0
    ? {
        model: withPalette(model, {
          step: { _tag: "Params", command: spec.id, subject, values: {}, index: 0 },
          draft: "",
          selected: 0,
          status: null,
        }),
      }
    : proceed(model, spec, subject, {});

const openRoute = (model: Model, spec: CommandSpec, subject: Subject | null): PaletteReturn => {
  if (spec.execution._tag === "Run") return begin(model, spec, subject);
  const route = spec.execution.route(routeAt({ model, subject }));
  return Option.match(route, {
    onNone: () => ({ model }),
    onSome: (target) =>
      withRemembered(
        model,
        `cmd:${spec.id}`,
        closeWith(model, [intent(model, { _tag: "Navigate", path: href(target), replace: false })]),
      ),
  });
};

const command = (
  model: Model,
  spec: CommandSpec,
  ready: boolean,
  subject: Subject | null,
): PaletteReturn =>
  ready
    ? openRoute(model, spec, subject)
    : info(model, paletteText(copyLocale(model.prefs.locale))("palette.badge.offline"));

const switchTo = (model: Model, slug: WorkspaceSlug, key: string): PaletteReturn =>
  withRemembered(
    model,
    key,
    closeWith(model, [
      intent(model, {
        _tag: "Navigate",
        path: href(ViewModels.switchWorkspace(model.route, slug)),
        replace: false,
      }),
    ]),
  );

const pickItem = (model: Model, row: Row, item: PaletteItem, rows: PaletteRows): PaletteReturn => {
  switch (item._tag) {
    case "Command":
      return command(model, item.spec, item.availability._tag === "Ready", rows.context.subject);
    case "Workspace":
      return switchTo(model, item.workspace.slug, row.key);
    case "Record":
      return item.record._tag === "Pending"
        ? info(model, chrome(model.prefs.locale)("pendingRecord"))
        : withRemembered(model, row.key, {
            model: withPalette(model, {
              record: { key: row.key, title: row.title, record: item.record },
              query: "",
              selected: 0,
              status: null,
            }),
          });
  }
};

const pick = (model: Model, row: Row, rows: PaletteRows): PaletteReturn => {
  const item = row.item;
  switch (item._tag) {
    case "Item":
      return pickItem(model, row, item.item, rows);
    case "Action":
      return command(
        model,
        item.action.spec,
        item.action.availability._tag === "Ready",
        item.subject,
      );
    case "Workspace":
      return switchTo(model, item.workspace.slug, row.key);
  }
};

const activate = (model: Model, index: number): PaletteReturn => {
  const rows = paletteRows(model);
  const row = rows.rows[clampSelected({ selected: index, count: rows.rows.length })];
  return row === undefined ? { model } : pick(model, row, rows);
};

/** Enter in the parameter step: take the value and ask for the next one, or go on. */
const submitParam = (
  model: Model,
  step: Extract<PaletteStep, { _tag: "Params" }>,
): PaletteReturn => {
  if (step.command === "workspace.switch") return activate(model, model.palette.selected);
  const params = paramsOf(step.command);
  const param = params[step.index];
  const spec = commandSpec(step.command);
  if (param === undefined || Option.isNone(spec)) return { model };
  const value = Str.trim(model.palette.draft);
  const label = paletteText(copyLocale(model.prefs.locale))(`palette.param.${param.kind}`);
  if (param.required && value === "")
    return info(model, chrome(model.prefs.locale)("paramMissing", { label }));
  const values = { ...step.values, [param.name]: value };
  const index = step.index + 1;
  return index < params.length
    ? { model: withPalette(model, { step: { ...step, values, index }, draft: "", status: null }) }
    : proceed(model, spec.value, step.subject, values);
};

const enter = (model: Model): PaletteReturn => {
  const step = model.palette.step;
  switch (step._tag) {
    case "Browse":
      return activate(model, model.palette.selected);
    case "Params":
      return submitParam(model, step);
    case "Confirm":
      return execute(model, step.command, step.subject, step.values);
    case "Running":
      return { model };
  }
};

// --- Back ----------------------------------------------------------------------------------------

const paramStep = (
  step: Exclude<PaletteStep, { _tag: "Browse" }>,
  index: number,
): { readonly step: PaletteStep; readonly draft: string } => {
  const name = paramsOf(step.command)[index]?.name ?? "";
  return {
    step: {
      _tag: "Params",
      command: step.command,
      subject: step.subject,
      values: step.values,
      index,
    },
    draft: step.values[name] ?? "",
  };
};

const browse: PaletteStep = { _tag: "Browse" };

/** One step back, or `null` when there is nothing to pop (Escape then closes). */
const back = (model: Model): PaletteReturn | null => {
  const { step, record } = model.palette;
  const popped = (patch: Partial<PaletteState>): PaletteReturn => ({
    model: withPalette(model, { ...patch, selected: 0, status: null }),
  });
  switch (step._tag) {
    case "Params":
      return popped(step.index > 0 ? paramStep(step, step.index - 1) : { step: browse, draft: "" });
    case "Confirm": {
      const count = paramsOf(step.command).length;
      return popped(count > 0 ? paramStep(step, count - 1) : { step: browse });
    }
    case "Running":
      return { model };
    case "Browse":
      return record === null ? null : popped({ record: null, query: "" });
  }
};

// --- Keys and input ------------------------------------------------------------------------------

const move = (model: Model, key: "ArrowDown" | "ArrowUp" | "Home" | "End"): PaletteReturn => {
  const count = paletteRows(model).rows.length;
  if (count === 0) return { model };
  const current = model.palette.selected;
  const next = {
    ArrowDown: (current + 1) % count,
    ArrowUp: (current - 1 + count) % count,
    Home: 0,
    End: count - 1,
  }[key];
  return { model: withPalette(model, { selected: next }) };
};

const pressed = (model: Model, key: PaletteKey): PaletteReturn => {
  switch (key) {
    case "Enter":
      return enter(model);
    case "Escape":
      return back(model) ?? closePalette(model);
    case "Backspace":
      return back(model) ?? { model };
    default:
      return move(model, key);
  }
};

/** Asks the server after a pause when the device may not hold every match. */
const searchCommands = (model: Model): PaletteReturn => {
  const { palette } = model;
  const text = parseQuery(palette.query).text;
  const eligible =
    palette.online &&
    palette.record === null &&
    workspaceIdOf(model) !== null &&
    Str.length(text) >= REMOTE_MIN;
  if (!eligible) return { model };
  const searchSeq = palette.searchSeq + 1;
  return { model: withPalette(model, { searchSeq }), commands: [debounceSearch(searchSeq)] };
};

const input = (model: Model, value: string): PaletteReturn =>
  model.palette.step._tag === "Params"
    ? { model: withPalette(model, { draft: value, selected: 0, status: null }) }
    : searchCommands(withPalette(model, { query: value, selected: 0, status: null }));

const searchDue = (model: Model, seq: number): PaletteReturn => {
  const workspaceId = workspaceIdOf(model);
  const current = model.palette.open && seq === model.palette.searchSeq;
  return current && workspaceId !== null
    ? {
        model,
        commands: [searchRemote({ seq, workspaceId, text: parseQuery(model.palette.query).text })],
      }
    : { model };
};

// --- Replies -------------------------------------------------------------------------------------

/** Where a finished run goes: a session reload navigates only once the session is back. */
const afterRun = (
  model: Model,
  outcome: Extract<RunOutcome, { readonly _tag: "Done" }>,
): ReadonlyArray<Message> => {
  const { navigate, session } = outcome;
  if (session)
    return [
      intent(
        model,
        navigate === null
          ? { _tag: "ReloadSession" }
          : {
              _tag: "ReloadSession",
              destination: { _tag: "Path", path: navigate, replace: false },
            },
      ),
    ];
  return navigate === null
    ? []
    : [intent(model, { _tag: "Navigate", path: navigate, replace: false })];
};

type RunningStep = Extract<PaletteStep, { _tag: "Running" }>;

/** A failed run goes back to its confirmation or last parameter with the values kept. */
const afterFailure = (step: RunningStep): Partial<PaletteState> => {
  const confirms = Option.exists(
    commandSpec(step.command),
    (spec) => spec.execution._tag === "Run" && spec.execution.confirm !== "none",
  );
  if (confirms) return { step: { ...step, _tag: "Confirm" } };
  const count = paramsOf(step.command).length;
  return count > 0 ? paramStep(step, count - 1) : { step: browse };
};

const failedRun = (model: Model, failure: Failure, requestKey: string): PaletteReturn => {
  const step = model.palette.step;
  // The palette closed meanwhile (sign-out, a route change): say so outside it.
  if (step._tag !== "Running")
    return {
      model,
      follow: [
        intent(model, {
          _tag: "Toast",
          text: textOf(translator(model.prefs.locale), failure.text),
          tone: "error",
        }),
      ],
    };
  return {
    model: withPalette(model, {
      ...afterFailure(step),
      selected: 0,
      status: { _tag: "Failed", failure },
      retry: failure.retryable
        ? { command: step.command, subject: step.subject, values: step.values, requestKey }
        : null,
    }),
  };
};

const cancelledRun = (model: Model): PaletteReturn => {
  const step = model.palette.step;
  if (step._tag !== "Running") return { model };
  return {
    model: withPalette(model, {
      ...afterFailure(step),
      selected: 0,
      status: null,
      retry: null,
    }),
  };
};

/**
 * A run's reply. Only the latest run counts; it lands even when the palette closed meanwhile.
 * The page remounts only when it stays: a navigation mounts the next one anyway.
 */
const ran = (
  model: Model,
  reply: { readonly seq: number; readonly outcome: RunOutcome; readonly requestKey: string },
): PaletteReturn => {
  const { seq, outcome, requestKey } = reply;
  if (seq !== model.palette.runSeq) return { model };
  if (outcome._tag === "Cancelled") return cancelledRun(model);
  if (outcome._tag === "Failed") return failedRun(model, outcome.failure, requestKey);
  const toast = outcome.toast ?? chrome(model.prefs.locale)("done");
  const stays = outcome.refresh && outcome.navigate === null;
  const refreshed = stays ? { ...model, pageRefresh: model.pageRefresh + 1 } : model;
  return closeWith(refreshed, [
    intent(model, { _tag: "Toast", text: toast, tone: "info" }),
    ...afterRun(model, outcome),
  ]);
};

const updateReply = (model: Model, message: PaletteMessage): PaletteReturn => {
  switch (message._tag) {
    case "LoadedPalette":
      return message.seq === model.palette.loadSeq && model.palette.open
        ? {
            model: withPalette(model, {
              snapshot: message.snapshot,
              recents: message.recents,
              online: message.online,
            }),
          }
        : { model };
    case "PaletteSearchDue":
      return searchDue(model, message.seq);
    case "GotPaletteRemote":
      return message.seq === model.palette.searchSeq && model.palette.open
        ? { model: withPalette(model, { remote: message.rows }) }
        : { model };
    case "SavedPaletteRecents":
      return { model: withPalette(model, { recents: message.recents }) };
    case "ChangedPaletteOnline":
      return { model: withPalette(model, { online: message.online }) };
    case "PaletteRan":
      return ran(model, message);
    default:
      return { model };
  }
};

const updatePaletteImpl = (model: Model, message: PaletteMessage): PaletteReturn => {
  switch (message._tag) {
    case "PressedPaletteShortcut":
      return model.palette.open ? closeUnlessRunning(model) : open(model);
    case "ClickedPaletteTrigger":
      return model.palette.open ? { model } : open(model);
    case "CancelledPalette":
      return closeUnlessRunning(model);
    case "ChangedPaletteInput":
      return input(model, message.value);
    case "PressedPaletteKey":
      return pressed(model, message.key);
    case "ClickedPaletteRow":
      return activate(withPalette(model, { selected: message.index }), message.index);
    case "ClickedPaletteConfirm":
      return model.palette.step._tag === "Confirm" ? enter(model) : { model };
    case "ClickedPaletteBack":
      return back(model) ?? { model };
    default:
      return updateReply(model, message);
  }
};

export const updatePalette: {
  (message: PaletteMessage): (model: Model) => PaletteReturn;
  (model: Model, message: PaletteMessage): PaletteReturn;
} = Fn.dual(2, updatePaletteImpl);
