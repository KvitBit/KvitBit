import { describe, expect, spyOn, it as test } from "bun:test";
import { Router } from "@effect/ui";
import { Html, HtmlServer } from "@effect/ui/html";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import type {
  Intent,
  LocalSessionService,
  LocalStoreService,
  LookupKind,
  LookupRequest,
  LookupValue,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { defaultPrefs } from "../../src/app/prefs";
import { Message, type Model, type SyncIntent } from "../../src/app/root";
import { BrowserRoutes } from "../../src/app/routing";
import type { SessionState } from "../../src/app/session";
import {
  accountDeletedCommand,
  activationFor,
  activationOnSettle,
  type SyncReturn,
  sessionLossFor,
  startSignOut,
  updateSync,
} from "../../src/app/sync";
import { SignOutConsent, SyncIndicator } from "../../src/app/sync-view";
import { init, Navigate, update } from "../../src/main";
import type { Markup } from "../../src/ui/html";
import {
  anonymous,
  ctxFor,
  DEMO_USER,
  DEMO_WORKSPACE,
  DEMO_WORKSPACES,
  signedIn,
  testRunApi,
  WS,
} from "../support";

const compactBackfillLabel =
  /class="[^"]*\bhidden\b[^"]*md:inline-block[^"]*" data-slot="sync-backfill-indicator"/;

const boot = (): Model =>
  init({ path: `/w/${WS}`, prefs: defaultPrefs("en"), session: signedIn, today: "2026-11-30" })
    .model;

const CONTACT = {
  id: "0193a000-0000-7000-8000-000000000201",
  roles: ["customer"],
  name: "Nordic Craft s.r.o.",
  ico: "04829132",
  dic: "CZ04829132",
  legalForm: "s.r.o.",
  address: { street: "Křižíkova 148", city: "Praha 8", postalCode: "186 00", country: "CZ" },
  billingEmails: ["fakturace@nordiccraft.cz"],
  phone: null,
  note: null,
  defaults: {},
  registryFetchedAt: null,
  archived: false,
  revision: 7,
};

const ctx = ctxFor({ route: { _tag: "Dashboard", ws: WS }, locale: "en" });

/** Runs the only command of an update against the doubles and returns its Message. */
const runOnly = (
  result: SyncReturn,
  doubles: {
    readonly store?: Partial<LocalStoreService>;
    readonly session?: Partial<LocalSessionService>;
  } = {},
): Promise<unknown> => {
  const command = result.commands?.[0];
  if (command?._tag !== "Effect" || result.commands?.length !== 1) {
    throw new Error("Expected one effect command");
  }
  return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi(doubles))));
};

/** The Effect of a shell command, to run against the test doubles. */
const runEffect = (
  command: SyncReturn["commands"] extends ReadonlyArray<infer C> | undefined ? C : never,
) => {
  if (command._tag !== "Effect") throw new Error("Expected an effect command");
  return command.effect;
};

const DISABLED_BUTTON = /^[^>]* disabled>/;

const intent = (id: string, state: Intent["state"]): Intent => ({
  id,
  kind: "contacts.update",
  scope: { _tag: "Workspace", userId: DEMO_USER.id, workspaceId: DEMO_WORKSPACE.id },
  aggregate: "contact:c1",
  target: { _tag: "Server", id: "c1" },
  requestKey: `key-${id}`,
  expectedRevision: 3,
  payload: {},
  attempts: 1,
  firstSentAt: null,
  createdAt: 1,
  seq: 1,
  state,
});

const renderHtml = async (markup: (send: Send<Message>) => Markup | null): Promise<string> => {
  const send = createSend<Message>(Symbol("test"));
  const content = markup(send);
  if (content === null) return "";
  const fixture = Html.component({
    name: "SyncFixture",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, content),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

describe("session activation", () => {
  test("activates when a user signs in or the user changes, not on a reload of the same user", () => {
    const other: SessionState = {
      _tag: "SignedIn",
      user: { ...DEMO_USER, id: "someone-else" },
      workspaces: DEMO_WORKSPACES,
    };
    expect(activationFor({ _tag: "Unknown" }, signedIn)).toHaveLength(1);
    expect(activationFor(anonymous, signedIn)).toHaveLength(1);
    expect(activationFor(signedIn, other)).toHaveLength(1);
    expect(activationFor(signedIn, signedIn)).toHaveLength(0);
    expect(activationFor(signedIn, anonymous)).toHaveLength(0);
  });

  const activationsOf = async (previous: SessionState, next: SessionState) => {
    const [activation] = activationFor(previous, next);
    if (activation?._tag !== "Effect") throw new Error("Expected the activation command");
    const activated: Array<{ readonly id: string; readonly ephemeral: boolean | undefined }> = [];
    await Effect.runPromise(
      activation.effect.pipe(
        Effect.provide(
          testRunApi({
            session: {
              activate: (id, options) =>
                Effect.sync(() => activated.push({ id, ephemeral: options?.ephemeral })),
            },
          }),
        ),
      ),
    );
    return activated;
  };

  test("the activation command activates that user, kept offline by default", async () => {
    expect(await activationsOf({ _tag: "Unknown" }, signedIn)).toEqual([
      { id: DEMO_USER.id, ephemeral: false },
    ]);
  });

  test("a shared-device session activates ephemeral; a mode change reactivates", async () => {
    const as = (sharedDevice: boolean): SessionState => ({
      _tag: "SignedIn",
      user: DEMO_USER,
      workspaces: DEMO_WORKSPACES,
      sharedDevice,
    });
    const shared = as(true);
    const kept = as(false);
    expect(await activationsOf(anonymous, shared)).toEqual([{ id: DEMO_USER.id, ephemeral: true }]);
    expect(await activationsOf(shared, kept)).toEqual([{ id: DEMO_USER.id, ephemeral: false }]);
    expect(await activationsOf(signedIn, shared)).toEqual([{ id: DEMO_USER.id, ephemeral: true }]);
    expect(activationFor(signedIn, kept)).toHaveLength(0);
    expect(activationFor(shared, shared)).toHaveLength(0);
  });

  test("the same user signing in again after a 401 reactivates syncing", () => {
    const paused: Model = {
      ...boot(),
      sync: { ...boot().sync, status: { ...boot().sync.status, needsSession: true } },
    };
    expect(activationOnSettle(paused, signedIn)).toHaveLength(1);
    expect(activationOnSettle(boot(), signedIn)).toHaveLength(0);
    expect(activationOnSettle(paused, anonymous)).toHaveLength(0);
  });

  test("a deleted account wipes every local database without asking", async () => {
    const modes: Array<string> = [];
    await Effect.runPromise(
      accountDeletedCommand.pipe(
        runEffect,
        Effect.provide(
          testRunApi({ session: { signOut: (mode) => Effect.sync(() => modes.push(mode)) } }),
        ),
      ),
    );
    expect(modes).toEqual(["discardUnsynced"]);
  });

  test("a signed-in session that reloads as anonymous reports a lost session", async () => {
    const [lost] = sessionLossFor(signedIn, anonymous);
    if (lost?._tag !== "Effect") throw new Error("Expected the session-lost command");
    let calls = 0;
    await Effect.runPromise(
      lost.effect.pipe(
        Effect.provide(
          testRunApi({
            session: {
              onSessionLost: Effect.sync(() => {
                calls += 1;
              }),
            },
          }),
        ),
      ),
    );
    expect(calls).toBe(1);
  });

  test("a server-confirmed anonymous boot wipes caches, but a loading or signed-in session does not", () => {
    // Unknown -> Anonymous is the first answer at boot: caches of an earlier session may remain.
    expect(sessionLossFor({ _tag: "Unknown" }, anonymous)).toHaveLength(1);
    // A load still in flight (Unknown) or a reload of the same signed-in user wipes nothing.
    expect(sessionLossFor({ _tag: "Unknown" }, { _tag: "Unknown" })).toHaveLength(0);
    expect(sessionLossFor({ _tag: "Unknown" }, signedIn)).toHaveLength(0);
    expect(sessionLossFor(signedIn, signedIn)).toHaveLength(0);
    expect(sessionLossFor(anonymous, anonymous)).toHaveLength(0);
  });

  test("the anonymous boot of the shell schedules the session-lost wipe; a signed-in boot does not", async () => {
    expect(await countSessionLost(init(bootFlags(anonymous)).commands ?? [])).toBe(1);
    expect(await countSessionLost(init(bootFlags(signedIn)).commands ?? [])).toBe(0);
  });
});

type BootCommand = NonNullable<ReturnType<typeof init>["commands"]>[number];

const bootFlags = (session: SessionState) => ({
  path: `/w/${WS}`,
  prefs: defaultPrefs("en"),
  session,
  today: "2026-11-30",
});

/** Runs every effect command of a boot against doubles and counts the session-lost wipes. */
const countSessionLost = async (commands: ReadonlyArray<BootCommand>): Promise<number> => {
  let calls = 0;
  const session = {
    onSessionLost: Effect.sync(() => {
      calls += 1;
    }),
  };
  // The same wiring the page tests use: shell doubles plus the Navigate command on a static router.
  const layer = Layer.mergeAll(
    testRunApi({ session }),
    Navigate.layer.pipe(
      Layer.provideMerge(Router.static({ routes: BrowserRoutes, url: `/w/${WS}` })),
    ),
  );
  const effects = Arr.filter(commands, (command) => command._tag === "Effect");
  await Effect.runPromise(
    Effect.forEach(effects, (command) => Effect.exit(command.effect.pipe(Effect.provide(layer))), {
      concurrency: 1,
      discard: true,
    }),
  );
  return calls;
};

describe("sign-out", () => {
  test("an empty outbox signs out locally, then on the server", async () => {
    const modes: Array<string> = [];
    const paths: Array<string> = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (input: Parameters<typeof globalThis.fetch>[0], options?: RequestInit) => {
          paths.push(new URL(new Request(input, options).url).pathname);
          return Promise.resolve(Response.json({ success: true }));
        },
        { preconnect: () => undefined },
      ),
    );
    try {
      const started = startSignOut(boot());
      expect(started.model.sync.signOut).toBe("signingOut");
      const message = await runOnly(started, {
        session: { signOut: (mode) => Effect.sync(() => modes.push(mode)) },
      });
      expect(message).toEqual(Message.CompletedSignOut());
      expect(modes).toEqual(["keepUnsynced"]);
      expect(paths).toEqual(["/api/auth/sign-out"]);
    } finally {
      fetch.mockRestore();
    }
  });

  test("unsynced intents ask first; discard runs only after consent", async () => {
    const modes: Array<string> = [];
    const session: Partial<LocalSessionService> = {
      signOut: (mode) =>
        mode === "keepUnsynced"
          ? Effect.fail({ _tag: "UnsyncedIntents", count: 2 } as const)
          : Effect.sync(() => modes.push(mode)),
    };
    const blocked = await runOnly(startSignOut(boot()), { session });
    expect(blocked).toEqual(Message.BlockedSignOut({ count: 2 }));

    const asking = updateSync(boot(), Message.BlockedSignOut({ count: 2 }));
    expect(asking.model.sync.signOut).toBe("confirming");
    expect(asking.model.sync.unsyncedAtSignOut).toBe(2);
    expect(modes).toEqual([]);

    const html = await renderHtml((send) => SignOutConsent({ model: asking.model, ctx, send }));
    expect(html).toContain("2 changes that have not synced yet");

    const unasked = updateSync(boot(), Message.ConfirmedDiscardSignOut());
    expect(unasked.commands ?? []).toHaveLength(0);
    expect(unasked.model.sync.signOut).toBe("idle");

    const cancelled = updateSync(asking.model, Message.CancelledSignOut());
    expect(cancelled.model.sync.signOut).toBe("idle");
    expect(cancelled.commands ?? []).toHaveLength(0);

    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(() => Promise.resolve(Response.json({ success: true })), {
        preconnect: () => undefined,
      }),
    );
    try {
      const confirmed = updateSync(asking.model, Message.ConfirmedDiscardSignOut());
      expect(await runOnly(confirmed, { session })).toEqual(Message.CompletedSignOut());
      expect(modes).toEqual(["discardUnsynced"]);
    } finally {
      fetch.mockRestore();
    }
  });
});

describe("sync status", () => {
  test("the indicator stays mounted across idle, sending, deferred and attention", async () => {
    const base = boot();
    const at = (status: Partial<Model["sync"]["status"]>) =>
      updateSync(base, Message.GotSyncStatus({ status: { ...base.sync.status, ...status } })).model;
    const render = async (model: Model) =>
      await renderHtml((send) => SyncIndicator({ model, ctx, send }));
    const idle = await render(base);
    // A send inside this tab's interactive wait counts in `unsynced` only: no badge, no label.
    const sending = await render(at({ unsynced: 2 }));
    const deferred = await render(at({ unsynced: 3, deferred: 3 }));
    const attention = await render(at({ unsynced: 3, deferred: 1, attention: 2 }));
    for (const html of [idle, sending, deferred, attention]) {
      expect(html).toContain('data-testid="sync-status"');
      expect(Str.split(html, 'data-slot="sync-status"')).toHaveLength(2);
    }
    expect(idle).toContain('data-state="idle"');
    expect(sending).toBe(idle);
    expect(deferred).toContain('data-state="deferred"');
    expect(deferred).toContain("Unsynced changes: 3");
    expect(deferred).toContain(">3<");
    expect(attention).toContain('data-state="attention"');
    expect(attention).toContain("Changes that need attention: 2");
    expect(attention).toContain(">2<");
    expect(attention).toContain("bg-error");
  });

  test("incomplete offline data stays visible until backfill completes", async () => {
    const model = updateSync(
      boot(),
      Message.GotSyncStatus({
        status: { ...boot().sync.status, backfill: "incomplete" },
      }),
    ).model;
    const html = await renderHtml((send) => SyncIndicator({ model, ctx, send }));
    expect(html).toContain("Offline data is still loading");
    expect(html).toContain('aria-label="Offline data is still loading');
    expect(html).toContain('data-slot="sync-backfill-indicator"');
    expect(html).toMatch(compactBackfillLabel);

    const panel = updateSync(model, Message.ToggledSyncPanel()).model;
    const panelHtml = await renderHtml((send) => SyncIndicator({ model: panel, ctx, send }));
    expect(panelHtml).toContain('data-slot="sync-backfill"');

    const complete = updateSync(
      model,
      Message.GotSyncStatus({ status: { ...model.sync.status, backfill: "complete" } }),
    ).model;
    expect(await renderHtml((send) => SyncIndicator({ model: complete, ctx, send }))).not.toContain(
      "Offline data is still loading",
    );
  });

  test("the panel lists deferred, in-flight and attention intents, not awaited sends or routine acks", async () => {
    const opened = updateSync(boot(), Message.ToggledSyncPanel());
    expect(opened.model.sync.panelOpen).toBe(true);
    const ack = (id: string, state: Intent["state"]): Intent => ({
      ...intent(id, state),
      kind: "notifications.markRead",
      scope: { _tag: "Account", userId: DEMO_USER.id },
      aggregate: `notification:${id}`,
      target: null,
    });
    const workspaceRows = (workspaceId: string): ReadonlyArray<Intent> =>
      workspaceId === DEMO_WORKSPACE.id
        ? [
            intent("a", { _tag: "Queued" }),
            intent("sending", { _tag: "InFlight", since: 1 }),
            intent("awaited", { _tag: "InFlight", since: 1 }),
            intent("b", { _tag: "Stale", reason: "revisionChanged" }),
          ]
        : [];
    const loaded = await runOnly(opened, {
      store: {
        awaited: Effect.succeed(new Set(["awaited"])),
        outbox: (scope) =>
          Effect.succeed(
            scope._tag === "Account"
              ? [ack("read", { _tag: "Queued" }), ack("stuck", { _tag: "NeedsSignIn" })]
              : workspaceRows(scope.workspaceId),
          ),
      },
    });
    if (!Schema.is(Message)(loaded) || loaded._tag !== "LoadedSyncIntents") {
      throw new Error("Expected LoadedSyncIntents");
    }
    expect(Arr.map(loaded.intents, (i) => [i.intentId, i.state])).toEqual([
      ["a", "Queued"],
      ["sending", "InFlight"],
      ["b", "Stale"],
      ["stuck", "NeedsSignIn"],
    ]);
    const model = updateSync(opened.model, loaded).model;
    const html = await renderHtml((send) => SyncIndicator({ model, ctx, send }));
    expect(html).toContain("Contact edit");
    expect(html).toContain("Notification marked as read");
    expect(html).not.toContain(">contacts.update");
    expect(html).not.toContain("notifications.markRead");
    expect(html).toContain("Sending…");
    // Every row keeps its Discard; only the in-flight one is disabled.
    expect(Str.split(html, ">Discard<")).toHaveLength(5);
    expect(Arr.filter(Str.split(html, "<button"), (b) => DISABLED_BUTTON.test(b))).toHaveLength(1);
  });

  test("discard and resolve act on the intent's scope", async () => {
    const stale: SyncIntent = {
      scope: { _tag: "Workspace", workspaceId: DEMO_WORKSPACE.id },
      intentId: "b",
      kind: "contacts.update",
      state: "Stale",
      targetId: "c1",
    };
    const calls: Array<unknown> = [];
    const store: Partial<LocalStoreService> = {
      discard: (scope, id) => Effect.sync(() => calls.push(["discard", scope._tag, id])),
      resolve: (scope, id, revision) =>
        Effect.sync(() => calls.push(["resolve", scope._tag, id, revision])),
      get: () => Effect.die("unused"),
    };
    const discarded = updateSync(boot(), Message.ClickedDiscardIntent({ intent: stale }));
    expect(await runOnly(discarded, { store })).toEqual(Message.SettledSyncIntent());
    const blocked = updateSync(
      boot(),
      Message.ClickedResolveIntent({ intent: { ...stale, state: "Blocked" } }),
    );
    expect(await runOnly(blocked, { store })).toEqual(Message.SettledSyncIntent());
    expect(calls).toEqual([
      ["discard", "Workspace", "b"],
      ["resolve", "Workspace", "b", null],
    ]);
  });

  test("Stale contact rows link to review and offer discard; Blocked rows also offer a retry", async () => {
    const row = (state: SyncIntent["state"]): SyncIntent => ({
      scope: { _tag: "Workspace", workspaceId: DEMO_WORKSPACE.id },
      intentId: state,
      kind: "contacts.update",
      state,
      targetId: CONTACT.id,
    });
    const status = { ...boot().sync.status, attention: 2 };
    const base = boot();
    const model: Model = {
      ...base,
      sync: { ...base.sync, status, panelOpen: true, intents: [row("Stale"), row("Blocked")] },
    };
    const html = await renderHtml((send) => SyncIndicator({ model, ctx, send }));
    const path = `/w/${WS}/contacts/${CONTACT.id}?mode=edit`;
    expect(html).toContain(`href="${path}"`);
    const routed = update(model, Message.ChangedUrl({ path })).model;
    expect(routed.sync.panelOpen).toBe(false);
    expect(routed.sync.status.attention).toBe(2);
    expect(Str.split(html, ">Discard<")).toHaveLength(3);
    expect(Str.split(html, ">Try again<")).toHaveLength(2);
    expect(html).not.toContain('data-slot="sync-hidden"');
  });

  test("attention in a workspace the session no longer lists is explained, not hidden", async () => {
    const base = boot();
    const model: Model = {
      ...base,
      sync: { ...base.sync, status: { ...base.sync.status, attention: 1 }, panelOpen: true },
    };
    const html = await renderHtml((send) => SyncIndicator({ model, ctx, send }));
    expect(html).toContain('data-slot="sync-hidden"');
    expect(html).toContain("a workspace you can no longer open");
  });
});

test("a queued schedule removal can be discarded before reconnect", async () => {
  const queued: Intent = {
    ...intent("detach-1", { _tag: "Queued" }),
    kind: "templates.removeSchedule",
  };
  const panel = updateSync(boot(), Message.ToggledSyncPanel());
  const loaded = await runOnly(panel, {
    store: {
      outbox: (scope) =>
        Effect.succeed(
          scope._tag === "Workspace" && scope.workspaceId === DEMO_WORKSPACE.id ? [queued] : [],
        ),
    },
  });
  expect(loaded).toMatchObject({
    _tag: "LoadedSyncIntents",
    intents: [{ intentId: "detach-1", kind: "templates.removeSchedule" }],
  });
});

test("template conflicts show both inputs and retry only the displayed server revision", async () => {
  const change: Intent = {
    ...intent("edit", { _tag: "Stale", reason: "revisionChanged" }),
    kind: "templates.update",
    payload: { name: "My draft" },
  };
  function lookup<K extends LookupKind>(request: LookupRequest<K>): Effect.Effect<LookupValue<K>>;
  function lookup(request: LookupRequest): Effect.Effect<unknown> {
    expect(request).toEqual({
      kind: "templates",
      workspaceId: DEMO_WORKSPACE.id,
      policy: "serverOnly",
    });
    return Effect.succeed([
      { id: "c1", input: { name: "Other edit" }, revision: 7, schedule: null },
    ]);
  }
  const panel = updateSync(boot(), Message.ToggledSyncPanel());
  const loaded = await runOnly(panel, {
    store: {
      lookup,
      outbox: (scope) =>
        Effect.succeed(
          scope._tag === "Workspace" && scope.workspaceId === DEMO_WORKSPACE.id ? [change] : [],
        ),
    },
  });
  if (!Schema.is(Message)(loaded) || loaded._tag !== "LoadedSyncIntents")
    throw new Error("Missing intents");
  const model = updateSync(panel.model, loaded).model;
  const closed = updateSync(model, Message.ClosedSyncPanel()).model;
  expect(updateSync(closed, loaded).model.sync.intents).toEqual([]);
  expect(
    updateSync({ ...panel.model, sessionSeq: panel.model.sessionSeq + 1 }, loaded).model.sync
      .intents,
  ).toEqual([]);
  const html = await renderHtml((send) => SyncIndicator({ model, ctx, send }));
  expect(html).toContain("My draft");
  expect(html).toContain("Other edit");
  expect(html).toContain("Try again");
  const row = model.sync.intents[0];
  if (row === undefined) throw new Error("Missing row");
  const revisions: Array<number | null> = [];
  await runOnly(updateSync(model, Message.ClickedResolveIntent({ intent: row })), {
    store: {
      resolve: (_scope, _id, revision) =>
        Effect.sync(() => {
          revisions.push(revision);
        }),
    },
  });
  expect(revisions).toEqual([7]);
});
