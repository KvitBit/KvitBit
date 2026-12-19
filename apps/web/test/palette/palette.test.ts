import { describe, expect, test } from "bun:test";
import { Router } from "@effect/ui";
import {
  ContactId,
  CurrencyCode,
  DocumentId,
  DocumentSummary,
  IsoDate,
  PriceListItemId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { recentsKey } from "@kvitbit/ui-port/commands";
import { EMPTY_SNAPSHOT } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { Failure } from "../../src/app/api";
import { refreshable } from "../../src/app/pages.etsx";
import {
  loadPalette,
  preferencesPatch,
  rememberEntry,
  searchRemote,
} from "../../src/app/palette/commands";
import { paletteRows, subjectTitle } from "../../src/app/palette/rows";
import {
  cancelled,
  done,
  failed,
  type RunOutcome,
  SHELL_COMMANDS,
} from "../../src/app/palette/run/contract";
import type { PaletteKey, PaletteSnapshot } from "../../src/app/palette/schema";
import { shellRun } from "../../src/app/palette/update";
import { defaultPrefs } from "../../src/app/prefs";
import { Message, type Model } from "../../src/app/root";
import { BrowserRoutes, href } from "../../src/app/routing";
import type { SessionState } from "../../src/app/session";
import { demoId } from "../../src/demo/shell";
import { init, Navigate, update } from "../../src/main.etsx";
import { mockWire } from "../public/wire";
import { anonymous, DEMO_WORKSPACE, signedIn, testRunApi, WS } from "../support";

// --- Fixtures ------------------------------------------------------------------------------------

const CONTACT_ID = demoId(0xc01);
const ARCHIVED_ID = demoId(0xc02);
const DOCUMENT_ID = demoId(0xd01);

const contactRow = (id: string, name: string, archived: boolean) => ({
  id: ContactId.make(id),
  roles: ["customer" as const] as const,
  name,
  ico: "27074358",
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: ["billing@example.cz"],
  phone: null,
  note: null,
  archived,
  registryFetchedAt: null,
  defaults: {},
  revision: 1,
});

const SNAPSHOT: PaletteSnapshot = {
  ...EMPTY_SNAPSHOT,
  contacts: [
    contactRow(CONTACT_ID, "Acme Corp", false),
    contactRow(ARCHIVED_ID, "Old Partner", true),
  ],
  documents: [
    DocumentSummary.make({
      id: DocumentId.make(DOCUMENT_ID),
      number: "2026-0042",
      kind: "invoice",
      status: "issued",
      locked: false,
      settlement: "unpaid",
      overdue: false,
      issuedOn: IsoDate.make("2026-11-02"),
      dueOn: IsoDate.make("2026-11-16"),
      contact: { id: ContactId.make(CONTACT_ID), name: "Acme Corp" },
      total: { amount: BigDecimal.fromStringUnsafe("1000"), currency: CurrencyCode.make("CZK") },
      revision: 4,
    }),
  ],
  priceListItems: [
    {
      id: PriceListItemId.make(demoId(0xe01)),
      name: "Consulting",
      description: null,
      unit: "h",
      unitPrice: BigDecimal.fromStringUnsafe("1000"),
      currency: CurrencyCode.make("CZK"),
      vat: null,
      archived: false,
      revision: 1,
    },
  ],
  incomplete: [],
};

const WS_PATH = href({ _tag: "Dashboard", ws: WS });
const DOCUMENT_PATH = href({
  _tag: "Document",
  ws: WS,
  id: DocumentId.make(DOCUMENT_ID),
  tab: "preview",
});
const CONTACT_PATH = href({
  _tag: "Contact",
  ws: WS,
  id: ContactId.make(CONTACT_ID),
  mode: "view",
});

const KEY = "0193f1c2-0000-7000-8000-000000000001";

const failure: Failure = {
  tag: "Unexpected",
  surface: "banner",
  text: { key: "common.error.unexpected" },
  issues: [],
  retryable: false,
  staleRevision: false,
  freshBotProof: false,
  requestId: null,
};

const boot = (path: string, session: SessionState = signedIn): Model =>
  init({ path, prefs: defaultPrefs("en"), session, today: "2026-11-26" }).model;

const openOn = (path: string, snapshot: PaletteSnapshot | null, session: SessionState): Model => {
  const start = update(boot(path, session), Message.PressedPaletteShortcut()).model;
  return update(
    start,
    Message.LoadedPalette({ seq: start.palette.loadSeq, snapshot, recents: [], online: true }),
  ).model;
};

/** The palette opened on a signed-in page with the device snapshot loaded. */
const opened = (path: string): Model => openOn(path, SNAPSHOT, signedIn);

const titles = (model: Model) => Arr.map(paletteRows(model).rows, (row) => row.title);
const rowKeys = (model: Model) => Arr.map(paletteRows(model).rows, (row) => row.key);
const sections = (model: Model) => Arr.map(paletteRows(model).groups, (group) => group.key);

const typed =
  (value: string) =>
  (model: Model): Model =>
    update(model, Message.ChangedPaletteInput({ value })).model;

const press = (pressed: PaletteKey) => (model: Model) =>
  update(model, Message.PressedPaletteKey({ key: pressed }));

/** Clicks the row with `rowKey` (the same path as Enter on a selected row). */
const pick = (rowKey: string) => (model: Model) => {
  const index = Arr.findFirstIndex(paletteRows(model).rows, (row) => row.key === rowKey);
  if (Option.isNone(index)) throw new Error(`No row ${rowKey} in ${Arr.join(titles(model), ", ")}`);
  return update(model, Message.ClickedPaletteRow({ index: index.value }));
};

type Commands = ReturnType<typeof update>["commands"];

const isNamed = Schema.is(Schema.Struct({ args: Schema.Struct({ name: Schema.String }) }));
const isNavigation = Schema.is(Schema.Struct({ args: Schema.Struct({ path: Schema.String }) }));

/** The shell commands' names (`RunShell` / `RunApi` operations). */
const names = (commands: Commands) =>
  Arr.flatMap(commands ?? [], (command) => (isNamed(command) ? [command.args.name] : []));

/** Paths the shell navigates to. */
const navigations = (commands: Commands) =>
  Arr.flatMap(commands ?? [], (command) => (isNavigation(command) ? [command.args.path] : []));

const isRan = Schema.is(Schema.TaggedStruct("PaletteRan", { requestKey: Schema.String }));

/** Runs the `Palette.Run` command of `result` (no runners here: it fails) and returns its key. */
const ranKey = async (result: ReturnType<typeof update>): Promise<string> => {
  const run = Arr.findFirst(
    result.commands ?? [],
    (command) => isNamed(command) && command.args.name === "Palette.Run",
  );
  if (Option.isNone(run) || run.value._tag !== "Effect") throw new Error("Expected Palette.Run");
  const navigation = Navigate.layer.pipe(
    Layer.provideMerge(Router.memory({ routes: BrowserRoutes })),
  );
  const reply = await Effect.runPromise(
    run.value.effect.pipe(Effect.provide([testRunApi(), navigation])),
  );
  if (!isRan(reply)) throw new Error("Expected PaletteRan");
  return reply.requestKey;
};

/** The reply to the run in flight. */
const reply = (model: Model, outcome: RunOutcome, requestKey = KEY) =>
  update(model, Message.PaletteRan({ seq: model.palette.runSeq, outcome, requestKey }));

const drilledIntoAcme = (): Model =>
  pick(`contact:${CONTACT_ID}`)(typed("@acme")(opened(WS_PATH))).model;

const archiving = (): Model => {
  const confirming = pick("action:contact.archive")(drilledIntoAcme()).model;
  return update(confirming, Message.ClickedPaletteConfirm()).model;
};

// --- Opening and closing -------------------------------------------------------------------------

describe("opening and closing", () => {
  test("Ctrl/Cmd+K toggles the palette on public, auth, share, account and Workspace pages", () => {
    const pages: ReadonlyArray<readonly [string, SessionState]> = [
      ["/", anonymous],
      ["/sign-in", anonymous],
      ["/i/demo-unpaid-czk", anonymous],
      ["/account/profile", signedIn],
      [WS_PATH, signedIn],
    ];
    for (const [path, session] of pages) {
      const first = update(boot(path, session), Message.PressedPaletteShortcut());
      expect(first.model.palette.open).toBe(true);
      expect(names(first.commands)).toEqual(["Palette.Load"]);
      const second = update(first.model, Message.PressedPaletteShortcut());
      expect(second.model.palette.open).toBe(false);
      expect(names(second.commands)).toEqual(["Palette.Release"]);
    }
  });

  test("the header trigger only opens; a cancel (backdrop, back gesture) closes", () => {
    const open = update(boot(WS_PATH), Message.ClickedPaletteTrigger()).model;
    expect(open.palette.open).toBe(true);
    expect(update(open, Message.ClickedPaletteTrigger()).model.palette.open).toBe(true);
    expect(update(open, Message.CancelledPalette()).model.palette.open).toBe(false);
  });

  test("a load reply from an earlier opening is ignored", () => {
    const first = update(boot(WS_PATH), Message.PressedPaletteShortcut()).model;
    const closed = update(first, Message.PressedPaletteShortcut()).model;
    const reopened = update(closed, Message.PressedPaletteShortcut()).model;
    const stale = update(
      reopened,
      Message.LoadedPalette({
        seq: first.palette.loadSeq,
        snapshot: SNAPSHOT,
        recents: [],
        online: true,
      }),
    ).model;
    expect(stale.palette.snapshot).toBeNull();
  });

  test("closing drops the snapshot, the drill-down and the query", () => {
    const closed = update(drilledIntoAcme(), Message.CancelledPalette()).model;
    expect(closed.palette.snapshot).toBeNull();
    expect(closed.palette.record).toBeNull();
    expect(closed.palette.query).toBe("");
  });
});

// --- Results -------------------------------------------------------------------------------------

describe("results", () => {
  test("the empty query lists the page's own actions first, then quick actions and Workspaces", () => {
    const model = opened(DOCUMENT_PATH);
    const groups = sections(model);
    expect(groups[0]).toBe("context");
    expect(groups).toContain("quick");
    expect(groups).toContain("workspaces");
    // The page's document is in the snapshot, so its actions know it is issued and unpaid.
    const context = Arr.map(paletteRows(model).groups[0]?.rows ?? [], (row) => row.key);
    expect(context).toContain("cmd:document.recordPayment");
    expect(context).not.toContain("cmd:document.issue");
  });

  test("recents show in the empty view", () => {
    const model = update(
      opened(WS_PATH),
      Message.SavedPaletteRecents({ recents: [{ key: `contact:${CONTACT_ID}`, at: 1 }] }),
    ).model;
    expect(sections(model)).toContain("recent");
    expect(titles(model)).toContain("Acme Corp");
  });

  test("typing finds snapshot records, and the other language's command titles", () => {
    expect(titles(typed("acme")(opened(WS_PATH)))[0]).toBe("Acme Corp");
    expect(titles(typed("kontakty")(opened(WS_PATH))).length).toBeGreaterThan(0);
  });

  test("prefixes scope the search: > actions, @ contacts, # documents, / pages", () => {
    const base = opened(WS_PATH);
    expect(sections(typed("@acme")(base))).toEqual(["contacts"]);
    expect(sections(typed("#2026")(base))).toEqual(["documents"]);
    expect(Arr.every(sections(typed(">archive")(base)), (s) => s === "actions")).toBe(true);
    expect(sections(typed("/doc")(base))).toEqual(["navigate"]);
    expect(sections(typed("@")(base))).toEqual(["contacts"]);
  });

  test("an archived record carries its badge", () => {
    expect(paletteRows(typed("@old")(opened(WS_PATH))).rows[0]?.badge).toBe("archived");
  });

  test("a contact page offers its own actions first", () => {
    const context = paletteRows(opened(CONTACT_PATH)).groups[0];
    expect(context?.key).toBe("context");
    expect(Arr.map(context?.rows ?? [], (row) => row.key)).toContain("cmd:contact.archive");
  });
});

// --- Keyboard ------------------------------------------------------------------------------------

describe("keyboard", () => {
  test("arrows wrap, Home and End jump, typing resets the selection", () => {
    const model = opened(WS_PATH);
    const count = paletteRows(model).rows.length;
    expect(count).toBeGreaterThan(2);
    expect(press("ArrowDown")(model).model.palette.selected).toBe(1);
    expect(press("ArrowUp")(model).model.palette.selected).toBe(count - 1);
    const end = press("End")(model).model;
    expect(end.palette.selected).toBe(count - 1);
    expect(press("Home")(end).model.palette.selected).toBe(0);
    expect(typed("a")(end).palette.selected).toBe(0);
  });

  test("Enter on a page navigates, closes and remembers it", () => {
    const result = pick("cmd:nav.documents")(typed("/doc")(opened(WS_PATH)));
    expect(result.model.palette.open).toBe(false);
    expect(names(result.commands)).toContain("Palette.Remember");
    expect(names(result.commands)).toContain("Palette.Release");
    expect(navigations(result.commands)).toEqual([href({ _tag: "Documents", ws: WS, query: {} })]);
  });

  test("Enter on a record drills into its actions; Backspace and Escape step back", () => {
    const drilled = drilledIntoAcme();
    expect(drilled.palette.record?.title).toBe("Acme Corp");
    expect(drilled.palette.query).toBe("");
    expect(rowKeys(drilled)).toContain("action:contact.archive");
    expect(rowKeys(drilled)).toContain("action:contact.open");
    expect(rowKeys(typed("archive")(drilled))).toEqual(["action:contact.archive"]);
    const popped = press("Backspace")(drilled).model;
    expect(popped.palette.record).toBeNull();
    expect(popped.palette.open).toBe(true);
    const escaped = press("Escape")(drilled).model;
    expect(escaped.palette.record).toBeNull();
    expect(escaped.palette.open).toBe(true);
    expect(press("Escape")(escaped).model.palette.open).toBe(false);
  });

  test("an archived contact offers no archive action", () => {
    const drilled = pick(`contact:${ARCHIVED_ID}`)(typed("@old")(opened(WS_PATH))).model;
    expect(rowKeys(drilled)).not.toContain("action:contact.archive");
  });
});

// --- Execution -----------------------------------------------------------------------------------

describe("execution", () => {
  test("a destructive action asks first; Escape on the confirmation goes back", () => {
    const confirming = pick("action:contact.archive")(drilledIntoAcme()).model;
    expect(confirming.palette.step._tag).toBe("Confirm");
    const back = press("Escape")(confirming).model;
    expect(back.palette.step._tag).toBe("Browse");
    expect(back.palette.record?.title).toBe("Acme Corp");
    const running = update(confirming, Message.ClickedPaletteConfirm());
    expect(running.model.palette.step._tag).toBe("Running");
    expect(names(running.commands)).toContain("Palette.Run");
  });

  test("the parameter step requires its value, then runs with it trimmed", () => {
    const asking = pick("cmd:contact.fromIco")(typed(">ico")(opened(WS_PATH))).model;
    expect(asking.palette.step._tag).toBe("Params");
    const missing = press("Enter")(asking).model;
    expect(missing.palette.status?._tag).toBe("Info");
    expect(missing.palette.step._tag).toBe("Params");
    const ran = press("Enter")(typed(" 27074358 ")(asking));
    expect(ran.model.palette.step).toEqual({
      _tag: "Running",
      command: "contact.fromIco",
      subject: null,
      values: { ico: "27074358" },
    });
    expect(press("Backspace")(asking).model.palette.step._tag).toBe("Browse");
  });

  test("a finished run closes, toasts and refreshes the mounted page", () => {
    const running = archiving();
    const finished = reply(running, done({ toast: "Archived", refresh: true })).model;
    expect(finished.palette.open).toBe(false);
    expect(finished.pageRefresh).toBe(running.pageRefresh + 1);
    expect(Arr.map(finished.toasts, (t) => t.text)).toEqual(["Archived"]);
  });

  test("a failed run stays open with the error and refreshes nothing", () => {
    const running = archiving();
    const after = reply(running, failed(failure)).model;
    expect(after.palette.open).toBe(true);
    expect(after.palette.status?._tag).toBe("Failed");
    expect(after.pageRefresh).toBe(running.pageRefresh);
    // Back on the confirmation, ready to try again.
    expect(after.palette.step._tag).toBe("Confirm");
  });

  test("a cancelled run returns to the palette quietly with no error or toast", () => {
    const running = archiving();
    const result = reply(running, cancelled());
    expect(result.model.palette.open).toBe(true);
    expect(result.model.palette.status).toBeNull();
    expect(result.model.palette.retry).toBeNull();
    expect(result.model.palette.step._tag).toBe("Confirm");
    expect(result.model.pageRefresh).toBe(running.pageRefresh);
    expect(result.model.toasts).toEqual([]);
  });

  test("retrying a retryable failure reuses its request key; anything else mints a new one", async () => {
    const failedOnce = reply(archiving(), failed({ ...failure, retryable: true })).model;
    expect(failedOnce.palette.retry?.requestKey).toBe(KEY);
    expect(failedOnce.palette.step._tag).toBe("Confirm");
    expect(await ranKey(update(failedOnce, Message.ClickedPaletteConfirm()))).toBe(KEY);

    const notRetryable = reply(archiving(), failed(failure)).model;
    expect(notRetryable.palette.retry).toBeNull();
    expect(await ranKey(update(notRetryable, Message.ClickedPaletteConfirm()))).not.toBe(KEY);

    const reopened = update(
      update(failedOnce, Message.CancelledPalette()).model,
      Message.PressedPaletteShortcut(),
    );
    expect(reopened.model.palette.retry).toBeNull();
  });

  test("a failed run with parameters goes back to the last one, values kept", () => {
    const asking = pick("cmd:contact.fromIco")(typed(">ico")(opened(WS_PATH))).model;
    const running = press("Enter")(typed("27074358")(asking)).model;
    const after = reply(running, failed(failure)).model;
    expect(after.palette.step).toMatchObject({
      _tag: "Params",
      command: "contact.fromIco",
      index: 0,
    });
    expect(after.palette.draft).toBe("27074358");
  });

  test("a running command keeps the palette open; only the latest run's reply counts", () => {
    const running = archiving();
    expect(update(running, Message.CancelledPalette()).model.palette.open).toBe(true);
    expect(update(running, Message.PressedPaletteShortcut()).model.palette.open).toBe(true);
    expect(press("Escape")(running).model.palette.open).toBe(true);
    const stale = update(
      running,
      Message.PaletteRan({ seq: running.palette.runSeq - 1, outcome: done(), requestKey: KEY }),
    ).model;
    expect(stale.palette.step._tag).toBe("Running");
  });

  test("a reply after the session ended still reports, outside the palette", () => {
    const running = archiving();
    const signedOut = update(
      running,
      Message.LoadedSession({ state: anonymous, seq: running.sessionSeq }),
    ).model;
    expect(signedOut.palette.open).toBe(false);
    expect(signedOut.palette.snapshot).toBeNull();
    const after = reply(signedOut, failed(failure)).model;
    expect(Arr.map(after.toasts, (t) => t.tone)).toContain("error");
  });

  test("a destructive confirmation names the record it changes", () => {
    const confirming = pick("action:contact.archive")(drilledIntoAcme()).model;
    const step = confirming.palette.step;
    expect(
      subjectTitle({ model: confirming, subject: step._tag === "Browse" ? null : step.subject }),
    ).toBe("Acme Corp");
  });

  test("a run that changes memberships navigates only after the session reloads", () => {
    const result = reply(archiving(), done({ navigate: "/w/jana-osvc", session: true }));
    expect(result.model.palette.open).toBe(false);
    expect(navigations(result.commands)).toEqual([]);
    expect(result.model.pendingNav).toEqual({ _tag: "Path", path: "/w/jana-osvc", replace: false });
    expect(result.model.waitingForSession).toBe(true);
  });

  test("record actions carry the revision the snapshot showed", () => {
    const drilled = pick(`document:${DOCUMENT_ID}`)(typed("#2026-0042")(opened(WS_PATH))).model;
    const record = drilled.palette.record?.record;
    expect(record?._tag === "Confirmed" ? record.subject : null).toMatchObject({
      kind: "document",
      revision: 4,
    });
  });

  test("a finished run that navigates does not also remount the page it leaves", () => {
    const running = archiving();
    const result = reply(running, done({ navigate: "/w/acme/contacts", refresh: true })).model;
    expect(result.pageRefresh).toBe(running.pageRefresh);
  });

  test("only pages without input remount on refresh", () => {
    expect(refreshable({ _tag: "Dashboard", ws: WS })).toBe(true);
    expect(
      refreshable({ _tag: "Contact", ws: WS, id: ContactId.make(CONTACT_ID), mode: "view" }),
    ).toBe(true);
    expect(
      refreshable({ _tag: "Contact", ws: WS, id: ContactId.make(CONTACT_ID), mode: "edit" }),
    ).toBe(false);
    expect(refreshable({ _tag: "ExpenseCapture", ws: WS })).toBe(false);
    expect(refreshable({ _tag: "Settings", ws: WS, section: "dangerZone" })).toBe(false);
  });

  test("fresh-session actions open their settings flow instead of running", () => {
    const result = pick("cmd:workspace.close")(typed(">close")(opened(WS_PATH)));
    expect(result.model.palette.open).toBe(false);
    expect(names(result.commands)).not.toContain("Palette.Run");
    expect(navigations(result.commands)).toEqual([
      href({ _tag: "Settings", ws: WS, section: "dangerZone" }),
    ]);
  });

  test("an online-only action offline explains itself instead of running", () => {
    const offline = update(opened(WS_PATH), Message.ChangedPaletteOnline({ online: false })).model;
    const drilled = pick(`contact:${CONTACT_ID}`)(typed("@acme")(offline)).model;
    const row = Arr.findFirst(paletteRows(drilled).rows, (r) => r.key === "action:contact.archive");
    expect(Option.map(row, (r) => r.badge)).toEqual(Option.some("offline"));
    const tried = pick("action:contact.archive")(drilled).model;
    expect(tried.palette.step._tag).toBe("Browse");
    expect(tried.palette.status?._tag).toBe("Info");
  });

  test("sign-out confirms, then goes through the shell's sign-out (the outbox consent path)", () => {
    const confirming = pick("cmd:account.signOut")(typed("sign out")(opened(WS_PATH))).model;
    expect(confirming.palette.step._tag).toBe("Confirm");
    const result = press("Enter")(confirming);
    expect(result.model.palette.open).toBe(false);
    expect(result.model.sync.signOut).toBe("signingOut");
    expect(names(result.commands)).toContain("SignOut");
  });

  test("theme and language commands change prefs, and keep the account copy when signed in", () => {
    const dark = pick("cmd:ui.theme.dark")(typed("theme dark")(opened(WS_PATH)));
    expect(dark.model.prefs.mode).toBe("dark");
    expect(names(dark.commands)).toContain("Palette.SavePreferences");
    const czech = pick("cmd:ui.locale.cs")(typed("čeština")(openOn("/", null, anonymous)));
    expect(czech.model.prefs.locale).toBe("cs");
    expect(names(czech.commands)).not.toContain("Palette.SavePreferences");
  });

  test("the account copy of a palette preference change patches only that field", () => {
    const current = {
      locale: "cs",
      theme: {
        mode: "light",
        style: "cozy",
        contrast: "high",
        dynamicColor: true,
        source: { _tag: "Preset", id: "forest" },
      },
      resolvedTheme: null,
      revision: 7,
    } as const;
    expect(preferencesPatch({ change: { _tag: "Mode", mode: "dark" }, current })).toEqual({
      theme: { ...current.theme, mode: "dark" },
    });
    expect(preferencesPatch({ change: { _tag: "Locale", locale: "en" }, current })).toEqual({
      locale: "en",
    });
  });

  test("switching Workspace lists the others and navigates to the pick", () => {
    const asking = pick("cmd:workspace.switch")(typed(">switch")(opened(WS_PATH))).model;
    expect(asking.palette.step._tag).toBe("Params");
    expect(titles(asking)).toEqual(["Jana Nováková (OSVČ)"]);
    const result = press("Enter")(asking);
    expect(result.model.palette.open).toBe(false);
    expect(Arr.some(navigations(result.commands), Str.startsWith("/w/jana-osvc"))).toBe(true);
  });

  test("every shell command is handled by the shell, never by a runner", () => {
    const model = opened(WS_PATH);
    const unhandled = Arr.filter(
      Arr.fromIterable(SHELL_COMMANDS),
      (id) => id !== "workspace.switch" && shellRun({ model, id }) === null,
    );
    expect(unhandled).toEqual([]);
    // The Workspace switch is a parameter step that navigates (see the switching test).
    expect(SHELL_COMMANDS.has("workspace.switch")).toBe(true);
  });

  test("feedback is refused in the palette when the account has it turned off", () => {
    const tried = pick("cmd:help.feedback")(typed("feedback")(opened(WS_PATH))).model;
    expect(tried.palette.open).toBe(true);
    expect(tried.palette.status?._tag).toBe("Info");
  });
});

// --- Server search -------------------------------------------------------------------------------

describe("server search", () => {
  test("two characters wait out the pause, then search only if the query is still current", () => {
    const first = update(opened(WS_PATH), Message.ChangedPaletteInput({ value: "ac" }));
    expect(names(first.commands)).toEqual(["Palette.Debounce"]);
    const seq = first.model.palette.searchSeq;
    const later = update(first.model, Message.ChangedPaletteInput({ value: "acm" })).model;
    expect(update(later, Message.PaletteSearchDue({ seq })).commands ?? []).toEqual([]);
    const due = update(later, Message.PaletteSearchDue({ seq: later.palette.searchSeq }));
    expect(names(due.commands)).toEqual(["Palette.Search"]);
  });

  test("one character or a page outside a Workspace does not ask the server", () => {
    expect(
      update(opened(WS_PATH), Message.ChangedPaletteInput({ value: "a" })).commands ?? [],
    ).toEqual([]);
    const account = openOn("/account/profile", null, signedIn);
    expect(update(account, Message.ChangedPaletteInput({ value: "acme" })).commands ?? []).toEqual(
      [],
    );
  });

  test("server rows join the snapshot's (records created since the last rehydration)", async () => {
    const paths: Array<string> = [];
    const wire = mockWire((request) => {
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (Str.endsWith("/contacts")(path))
        return Response.json({
          items: [contactRow(demoId(0xc09), "Globex", false)],
          nextCursor: null,
        });
      return Response.json(Str.includes("price")(path) ? [] : { items: [], nextCursor: null });
    });
    const command = searchRemote({
      seq: 7,
      workspaceId: WorkspaceId.make(DEMO_WORKSPACE.id),
      text: "globex",
    });
    if (command._tag !== "Effect") throw new Error("Expected an effect command");
    const answer = await Effect.runPromise(
      command.effect.pipe(
        Effect.provide(testRunApi()),
        Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
      ),
    );
    wire.mockRestore();
    expect(paths.length).toBe(3);
    const model = typed("globex")(opened(WS_PATH));
    const searched = update(
      model,
      Message.PaletteSearchDue({ seq: model.palette.searchSeq }),
    ).model;
    if (answer._tag !== "GotPaletteRemote") throw new Error("Expected server rows");
    const merged = update(
      searched,
      Message.GotPaletteRemote({ seq: searched.palette.searchSeq, rows: answer.rows }),
    ).model;
    expect(titles(merged)).toContain("Globex");
    // Rows answering an earlier query drop out once the query changes.
    expect(titles(typed("glob")(merged))).not.toContain("Globex");
  });
});

// --- Effects -------------------------------------------------------------------------------------

describe("effects", () => {
  test("opening reads the Workspace's snapshot and recents from the device", async () => {
    const stored = `[{"key":"contact:${CONTACT_ID}","at":5}]`;
    let snapshots = 0;
    const command = loadPalette({ seq: 3, workspaceId: WorkspaceId.make(DEMO_WORKSPACE.id) });
    if (command._tag !== "Effect") throw new Error("Expected an effect command");
    const answer = await Effect.runPromise(
      command.effect.pipe(
        Effect.provide(
          testRunApi({
            store: {
              snapshot: () =>
                Effect.sync(() => {
                  snapshots += 1;
                  return SNAPSHOT;
                }),
              keyValue: {
                localPresence: () => Effect.succeedSome(true),
                get: () => Effect.succeedSome(stored),
                set: () => Effect.void,
                remove: () => Effect.void,
              },
            },
          }),
        ),
      ),
    );
    expect(snapshots).toBe(1);
    expect(answer).toMatchObject({
      _tag: "LoadedPalette",
      seq: 3,
      recents: [{ key: `contact:${CONTACT_ID}`, at: 5 }],
    });
  });

  test("using an entry stores it first in the Workspace's recents", async () => {
    const memory = new Map<string, string>();
    const workspaceId = WorkspaceId.make(DEMO_WORKSPACE.id);
    const command = rememberEntry({ workspaceId, key: "cmd:nav.documents" });
    if (command._tag !== "Effect") throw new Error("Expected an effect command");
    await Effect.runPromise(
      command.effect.pipe(
        Effect.provide(
          testRunApi({
            store: {
              keyValue: {
                localPresence: (k) => Effect.sync(() => Option.some(memory.has(k))),
                get: (_area, k) => Effect.sync(() => Option.fromNullishOr(memory.get(k))),
                set: (_area, k, v) =>
                  Effect.sync(() => {
                    memory.set(k, v);
                  }),
                remove: () => Effect.void,
              },
            },
          }),
        ),
      ),
    );
    expect(memory.get(recentsKey(workspaceId))).toContain("cmd:nav.documents");
  });
});
