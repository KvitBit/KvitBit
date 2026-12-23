import { describe, expect, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { AccountPreferences } from "@kvitbit/api-contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { Api } from "@kvitbit/ui-port";
import type { Intent, IntentKind, LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { PageCommand } from "../../src/app/commands";
import { demoRoutes } from "../../src/demo";
import { match } from "../../src/demo/router";
import * as Account from "../../src/page/settings/account";
import { WorkspaceDetail } from "../../src/page/settings/models";
import * as Settings from "../../src/page/settings/settings";
import { runCommand } from "../documents/fixtures";
import { ctxFor, DEMO_WORKSPACE, signedIn, WS } from "../support";
import { testRunApi } from "../support/local-store";

const isNamedOperation = Schema.is(Schema.Struct({ name: Schema.String }));

const operationName = <M>(command: PageCommand<M>) =>
  command._tag === "Effect" && isNamedOperation(command.args) ? command.args.name : command.name;

const commandNamed = <M>(commands: ReadonlyArray<PageCommand<M>> | undefined, name: string) => {
  const command = Option.getOrUndefined(
    Arr.findFirst(commands ?? [], (candidate) => operationName(candidate) === name),
  );
  if (command?._tag !== "Effect") throw new Error(`Missing ${name} command`);
  return [command];
};

/** Runs one command against a store double (no fetch): the Queued and outbox paths. */
const runWithStore = <M>(
  commands: ReadonlyArray<PageCommand<M>>,
  store: Partial<LocalStoreService>,
) => {
  const [command] = commands;
  if (command?._tag !== "Effect") throw new Error("Expected one Effect command");
  return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi({ store }))));
};

const renderSettings = async (model: Settings.Model, ctx: ReturnType<typeof ctxFor>) => {
  const fixture = Html.component({
    name: "SettingsFixture",
    model: Schema.Null,
    message: Settings.Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, Settings.view(model, ctx, createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const renderAccount = async (model: Account.Model, ctx: ReturnType<typeof ctxFor>) => {
  const fixture = Html.component({
    name: "AccountFixture",
    model: Schema.Null,
    message: Account.Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, Account.view(model, ctx, createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const demoJson = (path: string) => {
  const found = match(demoRoutes, "GET", path);
  if (found === undefined) throw new Error(`Missing fixture for ${path}`);
  return found.route.respond({
    method: "GET",
    path,
    params: found.params,
    query: new URLSearchParams(),
    body: null,
  });
};

const WORKSPACE_PATH = `/api/v1/workspaces/${DEMO_WORKSPACE.id}`;
const workspace = Effect.runSync(
  Schema.decodeUnknownEffect(WorkspaceDetail)(demoJson(WORKSPACE_PATH)),
);
const branding = {
  ...workspace.branding,
  revision: workspace.revision,
  resolvedTheme: null,
};

const queuedIntent = (kind: IntentKind, id = "intent-1"): Intent => ({
  id,
  kind,
  scope: { _tag: "Workspace", userId: "user-1", workspaceId: DEMO_WORKSPACE.id },
  aggregate: `workspace:${DEMO_WORKSPACE.id}`,
  target: null,
  requestKey: `key-${id}`,
  expectedRevision: workspace.revision,
  payload: {},
  attempts: 0,
  firstSentAt: null,
  createdAt: 0,
  seq: 0,
  state: { _tag: "Queued" },
});

interface Recorded {
  readonly kind: string;
  readonly input: unknown;
}

/** A store whose writes queue (offline), recording what the page asked for. */
const queuingStore = (recorded: Array<Recorded>): Partial<LocalStoreService> => ({
  write: (kind, input) => {
    recorded.push({ kind, input });
    return Effect.succeed({ _tag: "Queued", intent: queuedIntent(kind) });
  },
});

/** A queuing store whose outbox holds the intents it queued until `drain`. */
const outboxStore = (recorded: Array<Recorded>, initial: ReadonlyArray<Intent> = []) => {
  const intents = [...initial];
  const store: Partial<LocalStoreService> = {
    write: (kind, input) => {
      recorded.push({ kind, input });
      const intent = queuedIntent(kind, `intent-${recorded.length}`);
      intents.push(intent);
      return Effect.succeed({ _tag: "Queued", intent });
    },
    outbox: () => Effect.sync(() => [...intents]),
  };
  return { store, drain: () => intents.splice(0) };
};

const rejecting = () => Response.json({}, { status: 409 });

const sections = [
  {
    section: "documentDefaults",
    form: "defaultsForm",
    save: Settings.Message.ClickedSaveDefaults,
  },
  {
    section: "reminders",
    form: "remindersForm",
    save: Settings.Message.ClickedSaveReminders,
  },
] as const;

const loadedSettings = (section: Extract<Settings.Route, { _tag: "Settings" }>["section"]) => {
  const route: Settings.Route = { _tag: "Settings", ws: WS, section };
  const ctx = ctxFor({ route, locale: "en", session: signedIn });
  const started = Settings.init(route, ctx);
  const withWorkspace = Settings.update(
    started.model,
    Settings.Message.GotWorkspace({ seq: 1, data: workspace }),
    ctx,
  ).model;
  const model = Settings.update(
    withWorkspace,
    Settings.Message.GotBranding({ seq: 1, data: branding }),
    ctx,
  ).model;
  return { ctx, started, model };
};

describe("Settings queued writes (workspace.updateSettings)", () => {
  test.each(sections)("$section save confirms through the store", async ({ section, save }) => {
    const { ctx, model } = loadedSettings(section);
    let sent: { method: string; ifMatch: string | null } | undefined;
    const reply = await runCommand({
      commands: Settings.update(model, save(), ctx).commands,
      fetch: (request) => {
        sent = { method: request.method, ifMatch: request.headers.get("If-Match") };
        return Response.json(demoJson(WORKSPACE_PATH));
      },
    });
    expect(sent).toEqual({ method: "PATCH", ifMatch: `"${workspace.revision}"` });
    expect(reply._tag).toBe("SavedWorkspace");
  });

  test.each(sections)(
    "$section save queued offline settles the form and shows it as pending",
    async ({ section, form, save }) => {
      const { ctx, model } = loadedSettings(section);
      const saving = Settings.update(model, save(), ctx);
      expect(saving.model[form].saving).toBe(true);
      const recorded: Array<Recorded> = [];
      const reply = await runWithStore(saving.commands ?? [], queuingStore(recorded));
      expect(recorded).toEqual([
        {
          kind: "workspace.updateSettings",
          input: expect.objectContaining({
            workspaceId: DEMO_WORKSPACE.id,
            expectedRevision: workspace.revision,
          }),
        },
      ]);
      expect(reply).toMatchObject({ _tag: "QueuedWorkspace", form });
      const queued = Settings.update(saving.model, reply, ctx);
      expect(queued.model[form].saving).toBe(false);
      expect(queued.model.pending).toEqual([
        {
          intentId: "intent-1",
          kind: "workspace.updateSettings",
          targetId: null,
          recordId: null,
          attention: false,
        },
      ]);
      // The queued payload is never merged into the confirmed workspace.
      expect(queued.model.workspace).toEqual(saving.model.workspace);
      expect(queued.outMessage).toBeDefined();
      const html = await renderSettings(queued.model, ctx);
      expect(html).toContain("data-pending");
      expect(html).toContain("Waiting to sync");
    },
  );

  test.each(sections)("$section save rejected keeps the input", async ({ section, form, save }) => {
    const { ctx, model } = loadedSettings(section);
    const saving = Settings.update(model, save(), ctx);
    const reply = await runCommand({ commands: saving.commands, fetch: rejecting });
    expect(reply._tag).toBe("FailedAction");
    const failed = Settings.update(saving.model, reply, ctx);
    expect(failed.model[form]).toEqual({ ...saving.model[form], saving: false });
    expect(failed.model.pending).toEqual([]);
    expect(failed.model.actionFailure).not.toBeNull();
  });

  test("opening a section with pending badges reads queued edits back from the outbox", async () => {
    const { started } = loadedSettings("reminders");
    const reply = await runWithStore(commandNamed(started.commands, "Settings.LoadPending"), {
      outbox: () =>
        Effect.succeed([
          queuedIntent("workspace.updateSettings", "a"),
          queuedIntent("contacts.update", "b"),
          queuedIntent("branding.updateBranding", "c"),
        ]),
    });
    expect(reply).toEqual(
      Settings.Message.GotPending({
        seq: started.model.pendingSeq,
        pending: [
          {
            intentId: "a",
            kind: "workspace.updateSettings",
            targetId: null,
            recordId: null,
            attention: false,
          },
          {
            intentId: "c",
            kind: "branding.updateBranding",
            targetId: null,
            recordId: null,
            attention: false,
          },
        ],
      }),
    );
    const issuing = loadedSettings("issuingEntity").started.commands ?? [];
    expect(Arr.some(issuing, (c) => operationName(c) === "Settings.LoadPending")).toBe(false);
  });

  test("an outbox read older than a queued save, or a failed read, keeps the pending list", async () => {
    const { ctx, model } = loadedSettings("reminders");
    const staleSeq = model.pendingSeq;
    const saving = Settings.update(model, Settings.Message.ClickedSaveReminders(), ctx);
    const reply = await runWithStore(saving.commands ?? [], queuingStore([]));
    const queued = Settings.update(saving.model, reply, ctx);
    expect(queued.model.pendingSeq).toBe(staleSeq + 1);
    expect(
      Arr.some(queued.commands ?? [], (c) => operationName(c) === "Settings.LoadPending"),
    ).toBe(true);
    const late = Settings.update(
      queued.model,
      Settings.Message.GotPending({ seq: staleSeq, pending: [] }),
      ctx,
    );
    expect(late.model.pending).toEqual(queued.model.pending);

    const failedRead = await runWithStore(commandNamed(queued.commands, "Settings.LoadPending"), {
      outbox: () => Effect.fail(Api.UiError.offline),
    });
    expect(failedRead).toEqual(
      Settings.Message.GotPending({ seq: queued.model.pendingSeq, pending: null }),
    );
    expect(Settings.update(queued.model, failedRead, ctx).model.pending).toEqual(
      queued.model.pending,
    );

    const drained = Settings.update(
      queued.model,
      Settings.Message.GotPending({ seq: queued.model.pendingSeq, pending: [] }),
      ctx,
    );
    expect(drained.model.pending).toEqual([]);
  });

  test("a save waits while a sibling form's settings edit is queued, keeping its input", async () => {
    const { ctx, model } = loadedSettings("documentDefaults");
    const recorded: Array<Recorded> = [];
    const outbox = outboxStore(recorded);
    const reminders = Settings.update(model, Settings.Message.ClickedSaveReminders(), ctx);
    const queued = Settings.update(
      reminders.model,
      await runWithStore(reminders.commands ?? [], outbox.store),
      ctx,
    ).model;
    const edited = Settings.update(
      queued,
      Settings.Message.ChangedDefaultNote({ value: "Thanks" }),
      ctx,
    ).model;
    const saving = Settings.update(edited, Settings.Message.ClickedSaveDefaults(), ctx);
    const reply = await runWithStore(saving.commands ?? [], outbox.store);
    expect(reply).toEqual(
      Settings.Message.SaveBlocked({
        form: "defaultsForm",
        pending: [
          {
            intentId: "intent-1",
            kind: "workspace.updateSettings",
            targetId: null,
            recordId: null,
            attention: false,
          },
        ],
      }),
    );
    expect(Arr.map(recorded, ({ kind }) => kind)).toEqual(["workspace.updateSettings"]);
    const blocked = Settings.update(saving.model, reply, ctx);
    expect(blocked.model.defaultsForm).toEqual({ ...edited.defaultsForm, saving: false });
    expect(blocked.model.pendingSeq).toBe(saving.model.pendingSeq + 1);
    expect(blocked.outMessage).toBeDefined();
    expect(await renderSettings(blocked.model, ctx)).toContain(
      'data-save-blocked="workspace.updateSettings"',
    );
  });

  test("a blocked save goes through once the queued edit has synced", async () => {
    const { ctx, model } = loadedSettings("reminders");
    const recorded: Array<Recorded> = [];
    const outbox = outboxStore(recorded, [queuedIntent("workspace.updateSettings", "earlier")]);
    const first = Settings.update(model, Settings.Message.ClickedSaveReminders(), ctx);
    const blocked = Settings.update(
      first.model,
      await runWithStore(first.commands ?? [], outbox.store),
      ctx,
    ).model;
    expect(recorded).toEqual([]);
    expect(blocked.pending).toHaveLength(1);
    outbox.drain();
    // The page still lists the drained edit; the save reads the outbox itself.
    const second = Settings.update(blocked, Settings.Message.ClickedSaveReminders(), ctx);
    const reply = await runWithStore(second.commands ?? [], outbox.store);
    expect(reply).toMatchObject({ _tag: "QueuedWorkspace", form: "remindersForm" });
    expect(recorded).toEqual([
      {
        kind: "workspace.updateSettings",
        input: expect.objectContaining({
          // An untouched auto-send flag stays out of the payload (see `autoSendChange`).
          payload: expect.not.objectContaining({ defaults: expect.anything() }),
        }),
      },
    ]);
  });

  test("a sibling form's save never reverts a queued auto-send change", async () => {
    const { ctx, model } = loadedSettings("documentDefaults");
    const confirmed = workspace.defaults.paymentTaxDocumentAutoSend;
    const toggled = Settings.update(
      model,
      Settings.Message.ToggledDefaultAutoSendPtd({ checked: !confirmed }),
      ctx,
    ).model;
    const recorded: Array<Recorded> = [];
    const saving = Settings.update(toggled, Settings.Message.ClickedSaveDefaults(), ctx);
    const queued = Settings.update(
      saving.model,
      await runWithStore(saving.commands ?? [], queuingStore(recorded)),
      ctx,
    ).model;
    const reminders = Settings.update(queued, Settings.Message.ClickedSaveReminders(), ctx);
    await runWithStore(reminders.commands ?? [], queuingStore(recorded));
    const unchanged = Settings.update(model, Settings.Message.ClickedSaveDefaults(), ctx);
    await runWithStore(unchanged.commands ?? [], queuingStore(recorded));
    expect(Arr.map(recorded, ({ input }) => input)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          defaults: expect.objectContaining({ paymentTaxDocumentAutoSend: !confirmed }),
        }),
      }),
      expect.objectContaining({
        payload: expect.not.objectContaining({ defaults: expect.anything() }),
      }),
      expect.objectContaining({
        payload: expect.objectContaining({
          defaults: expect.not.objectContaining({ paymentTaxDocumentAutoSend: expect.anything() }),
        }),
      }),
    ]);
  });

  test("an edit that needs attention gets its own blocked notice", async () => {
    const { ctx, model } = loadedSettings("documentDefaults");
    const edit = {
      intentId: "stale",
      kind: "workspace.updateSettings",
      targetId: null,
      attention: true,
    } as const;
    const blocked = Settings.update(
      model,
      Settings.Message.SaveBlocked({ form: "defaultsForm", pending: [edit] }),
      ctx,
    );
    expect(blocked.outMessage).toMatchObject({
      _tag: "Toast",
      text: expect.stringContaining("needs attention"),
    });
    expect(await renderSettings(blocked.model, ctx)).toContain("Resolve it in the sync panel");
  });

  test("a failed outbox read falls back to the page's pending list", async () => {
    const { ctx, model } = loadedSettings("documentDefaults");
    const known = Settings.update(
      model,
      Settings.Message.GotPending({
        seq: model.pendingSeq,
        pending: [
          { intentId: "k", kind: "workspace.updateSettings", targetId: null, attention: false },
        ],
      }),
      ctx,
    ).model;
    const recorded: Array<Recorded> = [];
    const failing = { ...queuingStore(recorded), outbox: () => Effect.fail(Api.UiError.offline) };
    const blocked = Settings.update(known, Settings.Message.ClickedSaveDefaults(), ctx);
    expect(await runWithStore(blocked.commands ?? [], failing)).toMatchObject({
      _tag: "SaveBlocked",
    });
    const clear = Settings.update(model, Settings.Message.ClickedSaveDefaults(), ctx);
    expect(await runWithStore(clear.commands ?? [], failing)).toMatchObject({
      _tag: "QueuedWorkspace",
    });
    expect(recorded).toHaveLength(1);
  });
});

describe("Settings queued writes (branding.updateBranding)", () => {
  test("branding save confirms, queues offline, or is rejected", async () => {
    const { ctx, model } = loadedSettings("branding");
    const saving = Settings.update(model, Settings.Message.ClickedSaveBranding(), ctx);
    expect(saving.model.brandingForm.saving).toBe(true);

    const confirmed = await runCommand({
      commands: saving.commands,
      fetch: () => Response.json(demoJson(`${WORKSPACE_PATH}/branding`)),
    });
    expect(confirmed._tag).toBe("SavedBranding");

    const recorded: Array<Recorded> = [];
    const queuedReply = await runWithStore(saving.commands ?? [], queuingStore(recorded));
    expect(recorded[0]).toMatchObject({
      kind: "branding.updateBranding",
      input: { workspaceId: DEMO_WORKSPACE.id, expectedRevision: workspace.revision },
    });
    const queued = Settings.update(saving.model, queuedReply, ctx);
    expect(queued.model.brandingForm.saving).toBe(false);
    expect(queued.model.pending).toHaveLength(1);
    expect(queued.model.branding).toEqual(saving.model.branding);
    const html = await renderSettings(queued.model, ctx);
    expect(html).toContain("data-pending");

    const rejected = await runCommand({ commands: saving.commands, fetch: rejecting });
    expect(rejected._tag).toBe("FailedAction");
    const failed = Settings.update(saving.model, rejected, ctx);
    expect(failed.model.brandingForm.saving).toBe(false);
    expect(failed.model.pending).toEqual([]);
  });

  test("uploads a branding image as typed multipart and loads it back as a data URL", async () => {
    const { ctx, model } = loadedSettings("branding");
    const file = new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" });
    const ref = {
      contentType: "image/png",
      bytes: 4,
      sha256: "sha-new",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    let upload: { method: string; path: string; name: string | null } | undefined;
    const uploaded = await runCommand({
      commands: Settings.update(
        model,
        Settings.Message.SelectedBrandingImage({ kind: "logo", file }),
        ctx,
      ).commands,
      fetch: async (request) => {
        const form = await request.formData();
        const part = form.get("file");
        upload = {
          method: request.method,
          path: new URL(request.url).pathname,
          name: part instanceof File ? part.name : null,
        };
        return Response.json(ref);
      },
    });
    expect(upload).toEqual({
      method: "PUT",
      path: `${WORKSPACE_PATH}/branding/logo`,
      name: "logo.png",
    });
    expect(uploaded).toEqual(Settings.Message.UploadedBrandingImage({ kind: "logo", ref }));

    const afterUpload = Settings.update(model, uploaded, ctx);
    const got = await runCommand({
      commands: commandNamed(afterUpload.commands, "Settings.LoadBrandingImage"),
      fetch: (request) => {
        expect(new URL(request.url).pathname).toBe(`${WORKSPACE_PATH}/branding/logo`);
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "image/png" },
        });
      },
    });
    expect(got).toEqual(
      Settings.Message.GotBrandingImage({
        kind: "logo",
        sha256: "sha-new",
        src: "data:image/png;base64,AQID",
      }),
    );

    const failedLoad = await runCommand({
      commands: commandNamed(afterUpload.commands, "Settings.LoadBrandingImage"),
      fetch: () => new Response(null, { status: 404 }),
    });
    expect(failedLoad).toEqual(
      Settings.Message.FailedBrandingImage({ kind: "logo", sha256: "sha-new" }),
    );
  });

  test("a save waits while an earlier branding edit is queued, keeping its input", async () => {
    const { ctx, model } = loadedSettings("branding");
    const edited = Settings.update(
      model,
      Settings.Message.ChangedAccentColor({ value: "#123456" }),
      ctx,
    ).model;
    const recorded: Array<Recorded> = [];
    const outbox = outboxStore(recorded, [queuedIntent("branding.updateBranding", "earlier")]);
    const saving = Settings.update(edited, Settings.Message.ClickedSaveBranding(), ctx);
    const reply = await runWithStore(saving.commands ?? [], outbox.store);
    expect(reply).toMatchObject({ _tag: "SaveBlocked", form: "brandingForm" });
    expect(recorded).toEqual([]);
    const blocked = Settings.update(saving.model, reply, ctx);
    expect(blocked.model.brandingForm).toEqual({ ...edited.brandingForm, saving: false });
    expect(blocked.model.pending).toEqual([
      {
        intentId: "earlier",
        kind: "branding.updateBranding",
        targetId: null,
        recordId: null,
        attention: false,
      },
    ]);
    expect(blocked.outMessage).toBeDefined();
    expect(await renderSettings(blocked.model, ctx)).toContain(
      'data-save-blocked="branding.updateBranding"',
    );
  });

  test("an upload while branding edits are queued is refused through the failure path", async () => {
    const { ctx, model } = loadedSettings("branding");
    const file = new File([new Uint8Array([1])], "logo.png", { type: "image/png" });
    const reply = await runWithStore(
      Settings.update(model, Settings.Message.SelectedBrandingImage({ kind: "logo", file }), ctx)
        .commands ?? [],
      { online: () => Effect.fail(Api.UiError.pendingSync) },
    );
    expect(reply._tag).toBe("FailedAction");
    const failed = Settings.update(model, reply, ctx);
    expect(failed.model.brandingForm.uploading).toBeNull();
    expect(failed.model.actionFailure).not.toBeNull();
  });

  test("a failed image retries only while its stored ref is known", () => {
    const { ctx, model } = loadedSettings("branding");
    const failed: Settings.Model = {
      ...model,
      brandingImages: { ...model.brandingImages, logo: { _tag: "Failed", sha256: "gone" } },
    };
    const withoutRef: Settings.Model = {
      ...failed,
      branding: { _tag: "Loaded", seq: 9, data: { ...branding, logo: null } },
    };
    expect(
      Settings.update(withoutRef, Settings.Message.ClickedRetryBrandingImage({ kind: "logo" }), ctx)
        .commands ?? [],
    ).toEqual([]);
    const withRef: Settings.Model = {
      ...failed,
      branding: {
        _tag: "Loaded",
        seq: 9,
        data: {
          ...branding,
          logo: {
            contentType: "image/png",
            bytes: 1,
            sha256: "gone",
            updatedAt: "2026-12-01T00:00:00Z",
          },
        },
      },
    };
    const retried = Settings.update(
      withRef,
      Settings.Message.ClickedRetryBrandingImage({ kind: "logo" }),
      ctx,
    );
    expect(Arr.map(retried.commands ?? [], operationName)).toEqual(["Settings.LoadBrandingImage"]);
  });
});

describe("Account queued writes (account.updatePreferences)", () => {
  const route: Account.Route = { _tag: "Account", tab: "appearance" };
  const ctx = ctxFor({ route, locale: "en", session: signedIn });
  const started = Account.init(route, ctx);
  const preferences = Effect.runSync(
    Schema.decodeUnknownEffect(AccountPreferences)(demoJson("/api/v1/me/preferences")),
  );
  const loaded = Account.update(
    started.model,
    Account.Message.GotPreferences({
      seq: 1,
      data: preferences,
    }),
    ctx,
  ).model;
  const saving = Account.update(loaded, Account.Message.ClickedSaveAppearance(), ctx);
  const saveCommand = commandNamed(saving.commands, "Account.SavePreferences");

  test("confirms through the store", async () => {
    const reply = await runCommand({
      commands: saveCommand,
      fetch: () => Response.json(demoJson("/api/v1/me/preferences")),
    });
    expect(reply._tag).toBe("SavedPreferences");
  });

  test("queued offline settles the appearance form and shows it as pending", async () => {
    const recorded: Array<Recorded> = [];
    const reply = await runWithStore(saveCommand, queuingStore(recorded));
    expect(recorded).toEqual([
      {
        kind: "account.updatePreferences",
        input: expect.objectContaining({ expectedRevision: preferences.revision }),
      },
    ]);
    const queued = Account.update(saving.model, reply, ctx);
    expect(queued.model.appearance.saving).toBe(false);
    expect(queued.model.pending).toHaveLength(1);
    expect(queued.model.preferences).toEqual(saving.model.preferences);
    const html = await renderAccount(queued.model, ctx);
    expect(html).toContain("data-pending");
  });

  test("a stale revision reloads the preferences", async () => {
    const reply = await runCommand({
      commands: saveCommand,
      fetch: () =>
        Response.json(
          { _tag: "PreconditionFailed", currentRevision: preferences.revision + 1 },
          { status: 412 },
        ),
    });
    expect(reply._tag).toBe("FailedSavePreferences");
    const failed = Account.update(saving.model, reply, ctx);
    expect(Arr.map(failed.commands ?? [], operationName)).toEqual(["Account.LoadPreferences"]);
    expect(failed.model.preferences._tag).not.toBe("Loaded");
  });

  test("never saves before the preferences are read", () => {
    expect(Account.update(started.model, Account.Message.ClickedSaveAppearance(), ctx)).toEqual({
      model: started.model,
    });
    const profileRoute: Account.Route = { _tag: "Account", tab: "profile" };
    const profileCtx = ctxFor({ route: profileRoute, locale: "en", session: signedIn });
    const unread = Account.init(profileRoute, profileCtx).model;
    const changed = Account.update(
      unread,
      Account.Message.ChangedLocale({ locale: "cs" }),
      profileCtx,
    );
    expect(changed.commands).toEqual([]);
    expect(changed.outMessage).toBeDefined();
  });

  test("an offline locale change on the Profile tab shows as pending", async () => {
    const profileRoute: Account.Route = { _tag: "Account", tab: "profile" };
    const profileCtx = ctxFor({ route: profileRoute, locale: "en", session: signedIn });
    const profile = Account.update(
      Account.init(profileRoute, profileCtx).model,
      Account.Message.GotPreferences({ seq: 1, data: preferences }),
      profileCtx,
    ).model;
    const changed = Account.update(
      profile,
      Account.Message.ChangedLocale({ locale: "cs" }),
      profileCtx,
    );
    const recorded: Array<Recorded> = [];
    const reply = await runWithStore(
      commandNamed(changed.commands, "Account.SavePreferences"),
      queuingStore(recorded),
    );
    expect(recorded[0]?.input).toMatchObject({ payload: { locale: "cs" } });
    const queued = Account.update(profile, reply, profileCtx);
    expect(queued.model.pending).toHaveLength(1);
    expect(await renderAccount(queued.model, profileCtx)).toContain("data-pending");
  });

  test("rejected keeps the appearance draft and reports the failure", async () => {
    const reply = await runCommand({ commands: saveCommand, fetch: rejecting });
    expect(reply._tag).toBe("FailedSavePreferences");
    const failed = Account.update(saving.model, reply, ctx);
    expect(failed.model.appearance.saving).toBe(false);
    expect(failed.model.actionFailure).not.toBeNull();
    expect(failed.model.pending).toEqual([]);
  });

  test("a save waits while an earlier preferences edit is queued", async () => {
    const recorded: Array<Recorded> = [];
    const outbox = outboxStore(recorded, [queuedIntent("account.updatePreferences", "earlier")]);
    const reply = await runWithStore(saveCommand, outbox.store);
    expect(reply).toEqual(
      Account.Message.BlockedPreferences({
        pending: [
          {
            intentId: "earlier",
            kind: "account.updatePreferences",
            targetId: null,
            recordId: null,
            attention: false,
          },
        ],
      }),
    );
    expect(recorded).toEqual([]);
    const blocked = Account.update(saving.model, reply, ctx);
    expect(blocked.model.appearance).toMatchObject({ saving: false, dirty: true });
    expect(blocked.model.pendingSeq).toBe(saving.model.pendingSeq + 1);
    expect(blocked.outMessage).toBeDefined();
    expect(await renderAccount(blocked.model, ctx)).toContain(
      'data-save-blocked="account.updatePreferences"',
    );
    outbox.drain();
    const again = Account.update(blocked.model, Account.Message.ClickedSaveAppearance(), ctx);
    const saved = await runWithStore(
      commandNamed(again.commands, "Account.SavePreferences"),
      outbox.store,
    );
    expect(saved._tag).toBe("QueuedPreferences");
    expect(Arr.map(recorded, ({ kind }) => kind)).toEqual(["account.updatePreferences"]);
  });

  test("a language change waits while an earlier preferences edit is queued", async () => {
    const profileRoute: Account.Route = { _tag: "Account", tab: "profile" };
    const profileCtx = ctxFor({ route: profileRoute, locale: "en", session: signedIn });
    const profile = Account.update(
      Account.init(profileRoute, profileCtx).model,
      Account.Message.GotPreferences({ seq: 1, data: preferences }),
      profileCtx,
    ).model;
    const waiting = Account.update(
      profile,
      Account.Message.GotPendingPreferences({
        seq: profile.pendingSeq,
        pending: [
          { intentId: "p", kind: "account.updatePreferences", targetId: null, attention: false },
        ],
      }),
      profileCtx,
    ).model;
    expect(await renderAccount(waiting, profileCtx)).toContain("Waiting for your earlier change");
    const refused = Account.update(
      waiting,
      Account.Message.ChangedLocale({ locale: "cs" }),
      profileCtx,
    );
    // Refused before applying: no setPrefs, only the outbox re-read for a later retry.
    expect(Arr.map(refused.commands ?? [], operationName)).toEqual([
      "Account.LoadPendingPreferences",
    ]);
    expect(refused.outMessage?._tag).toBe("Toast");
  });

  test("reads queued preference edits back from the account outbox", async () => {
    const reply = await runWithStore(
      commandNamed(started.commands, "Account.LoadPendingPreferences"),
      {
        outbox: (scope) =>
          Effect.succeed(
            scope._tag === "Account" ? [queuedIntent("account.updatePreferences", "p")] : [],
          ),
      },
    );
    expect(reply).toEqual(
      Account.Message.GotPendingPreferences({
        seq: 1,
        pending: [
          {
            intentId: "p",
            kind: "account.updatePreferences",
            targetId: null,
            recordId: null,
            attention: false,
          },
        ],
      }),
    );
  });
});
