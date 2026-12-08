/**
 * The palette's effects, run by the shell (`RunShell`): the device snapshot and recents on open,
 * the debounced server search, remembering a used entry, the in-palette runners and the account
 * copy of a theme or language change. Nothing here touches the transport or browser storage
 * directly: reads go through `LocalStore`, keys through `LocalStore.keyValue`.
 */

import type { AccountPreferencesPatch, ThemeSource } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import { Recents, recentsKey, rememberRecent } from "@kvitbit/ui-port/commands";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { Prefs, ThemeChoice } from "../prefs";
import { Message } from "../root";
import { shellCommand } from "../shell-commands";
import type { RunRequest } from "./run/contract";
import { runCommand } from "./run/index";
import { emptyRemote, type RemoteRows } from "./schema";

/** Typing pause before the server is asked. */
const SEARCH_DEBOUNCE = "250 millis";
/** Server rows per collection: a hint list, not a full result. */
const REMOTE_LIMIT = 20;

const RecentsJson = Schema.fromJsonString(Recents);
const decodeRecents = Schema.decodeUnknownOption(RecentsJson);
const encodeRecents = Schema.encodeOption(RecentsJson);

const readRecents = Effect.fn("palette.readRecents")(function* (workspaceId: WorkspaceId | null) {
  const store = yield* LocalStore;
  const raw = yield* store.keyValue.get("local", recentsKey(workspaceId));
  return Option.getOrElse(Option.flatMap(raw, decodeRecents), () => []);
});

const isOnline = Effect.sync(() => globalThis.navigator?.onLine ?? true);

const load = Effect.fn("palette.load")(function* (seq: number, workspaceId: WorkspaceId | null) {
  const store = yield* LocalStore;
  const snapshot = workspaceId === null ? null : yield* store.snapshot(workspaceId);
  const recents = yield* readRecents(workspaceId);
  const online = yield* isOnline;
  return Message.LoadedPalette({ seq, snapshot, recents, online });
});

/** Reads the device snapshot and recents for the Workspace (or the account) on open. */
export const loadPalette = ({
  seq,
  workspaceId,
}: {
  readonly seq: number;
  readonly workspaceId: WorkspaceId | null;
}) => shellCommand(Message, "Palette.Load", load(seq, workspaceId));

/** Waits out the typing pause; the update asks the server only if the query is still current. */
export const debounceSearch = (seq: number) =>
  shellCommand(
    Message,
    "Palette.Debounce",
    Effect.as(Effect.sleep(SEARCH_DEBOUNCE), Message.PaletteSearchDue({ seq })),
  );

const remote = Effect.fn("palette.remote")(function* (workspaceId: WorkspaceId, text: string) {
  const store = yield* LocalStore;
  const [contacts, documents, priceListItems] = yield* Effect.all(
    [
      store
        .list({ collection: "contacts", workspaceId, query: { text, limit: REMOTE_LIMIT } })
        .pipe(
          Effect.map((listed) => listed.value.items),
          Effect.orElseSucceed(() => []),
        ),
      store
        .list({ collection: "documents", workspaceId, query: { text, limit: REMOTE_LIMIT } })
        .pipe(
          Effect.map((listed) => listed.value.items),
          Effect.orElseSucceed(() => []),
        ),
      store.list({ collection: "priceListItems", workspaceId, query: { text } }).pipe(
        Effect.map((listed) => listed.value),
        Effect.orElseSucceed(() => []),
      ),
    ],
    { concurrency: "unbounded" },
  );
  return { query: text, contacts, documents, priceListItems } satisfies RemoteRows;
});

/**
 * Asks the server for contacts, documents and price list items matching the text: the snapshot
 * may miss records created since the last rehydration. A failed collection adds nothing.
 */
export const searchRemote = ({
  seq,
  workspaceId,
  text,
}: {
  readonly seq: number;
  readonly workspaceId: WorkspaceId;
  readonly text: string;
}) =>
  shellCommand(
    Message,
    "Palette.Search",
    remote(workspaceId, text).pipe(
      Effect.orElseSucceed(() => ({ ...emptyRemote, query: text })),
      Effect.map((rows) => Message.GotPaletteRemote({ seq, rows })),
    ),
  );

const remember = Effect.fn("palette.remember")(function* (
  workspaceId: WorkspaceId | null,
  key: string,
) {
  const store = yield* LocalStore;
  const now = yield* Clock.currentTimeMillis;
  const known = yield* readRecents(workspaceId);
  const recents = rememberRecent(known, key, now);
  yield* Option.match(encodeRecents(recents), {
    onNone: () => Effect.void,
    onSome: (json) => store.keyValue.set("local", recentsKey(workspaceId), json),
  });
  return Message.SavedPaletteRecents({ recents });
});

/** Puts a used entry first in this Workspace's (or the account's) recents. */
export const rememberEntry = ({
  workspaceId,
  key,
}: {
  readonly workspaceId: WorkspaceId | null;
  readonly key: string;
}) => shellCommand(Message, "Palette.Remember", remember(workspaceId, key));

const runWithKey = Effect.fn("palette.run")(function* (
  request: Omit<RunRequest, "requestKey">,
  reuse: string | null,
) {
  const requestKey = reuse ?? (yield* Api.uuidV7);
  const outcome = yield* runCommand({ ...request, requestKey });
  return Message.PaletteRan({ outcome, requestKey });
});

/**
 * Runs an in-palette command under `requestKey` (a fresh key when `null`); its outcome comes back
 * as `PaletteRan` with the key used.
 */
export const runInPalette = (options: {
  readonly request: Omit<RunRequest, "requestKey">;
  readonly requestKey: string | null;
}) => shellCommand(Message, "Palette.Run", runWithKey(options.request, options.requestKey));

const toThemeSource = (choice: ThemeChoice): ThemeSource =>
  choice._tag === "Preset" ? { _tag: "Preset", id: choice.id } : { _tag: "Seed", seed: choice.hex };

const preferencesPatch = (prefs: Prefs): AccountPreferencesPatch => ({
  locale: prefs.locale,
  theme: {
    mode: prefs.mode,
    style: prefs.style,
    contrast: prefs.contrast,
    dynamicColor: false,
    source: toThemeSource(prefs.theme),
  },
});

const savePreferences = Effect.fn("palette.savePreferences")(function* (prefs: Prefs) {
  const store = yield* LocalStore;
  const current = yield* store.online((client) => client.me.getPreferences());
  yield* store.write("account.updatePreferences", {
    expectedRevision: current.revision,
    payload: preferencesPatch(prefs),
  });
});

/**
 * Keeps the account's copy of a theme or language change (signed in only). The browser copy is
 * the shell's `ChangedPrefs`; this one is best effort, like the account page's own save.
 */
export const saveAccountPreferences = (prefs: Prefs) =>
  shellCommand(
    Schema.Undefined,
    "Palette.SavePreferences",
    savePreferences(prefs).pipe(Effect.ignore, Effect.as(undefined)),
  );
