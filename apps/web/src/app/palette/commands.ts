/**
 * The palette's effects, run by the shell (`RunShell`): the device snapshot and recents on open,
 * the debounced server search, remembering a used entry, the in-palette runners and the account
 * copy of a theme or language change. Nothing here touches the transport or browser storage
 * directly: reads go through `LocalStore`, keys through `LocalStore.keyValue`.
 */

import type { AccountPreferences, AccountPreferencesPatch } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import { Recents, recentsKey, rememberRecent } from "@kvitbit/ui-port/commands";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { browserOnline } from "../browser";
import { pendingIntents } from "../pending";
import type { Locale, Prefs } from "../prefs";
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
  return raw.pipe(
    Option.flatMap(decodeRecents),
    Option.getOrElse(() => []),
  );
});

const load = Effect.fn("palette.load")(function* (seq: number, workspaceId: WorkspaceId | null) {
  const store = yield* LocalStore;
  const snapshot = workspaceId === null ? null : yield* store.snapshot(workspaceId);
  const recents = yield* readRecents(workspaceId);
  const online = yield* browserOnline;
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
        .list({
          collection: "contacts",
          workspaceId,
          query: { text, limit: REMOTE_LIMIT },
          policy: "networkFirst",
        })
        .pipe(
          Effect.map((listed) => listed.value.items),
          Effect.orElseSucceed(() => []),
        ),
      store
        .list({
          collection: "documents",
          workspaceId,
          query: { text, limit: REMOTE_LIMIT },
          policy: "networkFirst",
        })
        .pipe(
          Effect.map((listed) => listed.value.items),
          Effect.orElseSucceed(() => []),
        ),
      store
        .list({
          collection: "priceListItems",
          workspaceId,
          query: { text },
          policy: "networkFirst",
        })
        .pipe(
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
  seq: number,
  request: Omit<RunRequest, "requestKey">,
  reuse: string | null,
) {
  const requestKey = reuse ?? (yield* Api.uuidV7);
  const outcome = yield* runCommand({ ...request, requestKey });
  return Message.PaletteRan({ seq, outcome, requestKey });
});

/**
 * Runs an in-palette command under `requestKey` (a fresh key when `null`); its outcome comes back
 * as `PaletteRan` with the key used.
 */
export const runInPalette = (options: {
  readonly seq: number;
  readonly request: Omit<RunRequest, "requestKey">;
  readonly requestKey: string | null;
}) =>
  shellCommand(
    Message,
    "Palette.Run",
    runWithKey(options.seq, options.request, options.requestKey),
  );

/** What a palette command changed: only that field goes to the account. */
export type PreferenceChange =
  | { readonly _tag: "Locale"; readonly locale: Locale }
  | { readonly _tag: "Mode"; readonly mode: Prefs["mode"] };

const PREFERENCES = "account.updatePreferences";

/** The account patch for `change`: the other theme fields stay as the account holds them. */
export const preferencesPatch = ({
  change,
  current,
}: {
  readonly change: PreferenceChange;
  readonly current: AccountPreferences;
}): AccountPreferencesPatch =>
  change._tag === "Locale"
    ? { locale: change.locale }
    : { theme: { ...current.theme, mode: change.mode } };

const savePreferences = Effect.fn("palette.savePreferences")(function* (change: PreferenceChange) {
  const store = yield* LocalStore;
  // A queued edit from the account page wins; a second write would race its revision.
  const queued = yield* pendingIntents({ _tag: "Account" }).pipe(
    Effect.map((intents) => Arr.some(intents, (intent) => intent.kind === PREFERENCES)),
    Effect.orElseSucceed(() => true),
  );
  if (queued) return;
  const current = yield* store.lookup({ kind: "preferences", policy: "networkFirst" });
  yield* store.write(PREFERENCES, {
    expectedRevision: current.revision,
    payload: preferencesPatch({ change, current }),
  });
});

/**
 * Keeps the account's copy of a theme mode or language change (signed in only). The browser
 * copy is the shell's `ChangedPrefs`; this one is best effort and touches nothing else the
 * account holds (style, contrast, colour source).
 */
export const saveAccountPreferences = (change: PreferenceChange) =>
  shellCommand(
    Schema.Undefined,
    "Palette.SavePreferences",
    savePreferences(change).pipe(Effect.ignore, Effect.as(undefined)),
  );
