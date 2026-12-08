import { describe, expect, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { AccountPreferences } from "@kvitbit/api-contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import type { Intent, IntentKind, LocalStoreShape } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { PageCommand } from "../../src/app/commands";
import { demoRoutes } from "../../src/demo";
import { match } from "../../src/demo/router";
import * as Account from "../../src/page/settings/account.etsx";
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
  store: Partial<LocalStoreShape>,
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
const queuingStore = (recorded: Array<Recorded>): Partial<LocalStoreShape> => ({
  write: (kind, input) => {
    recorded.push({ kind, input });
    return Effect.succeed({ _tag: "Queued", intent: queuedIntent(kind) });
  },
});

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
        pending: [
          { intentId: "a", kind: "workspace.updateSettings", targetId: null, attention: false },
          { intentId: "c", kind: "branding.updateBranding", targetId: null, attention: false },
        ],
      }),
    );
    const issuing = loadedSettings("issuingEntity").started.commands ?? [];
    expect(Arr.some(issuing, (c) => operationName(c) === "Settings.LoadPending")).toBe(false);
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

  test("rejected keeps the appearance draft and reports the failure", async () => {
    const reply = await runCommand({ commands: saveCommand, fetch: rejecting });
    expect(reply._tag).toBe("FailedSavePreferences");
    const failed = Account.update(saving.model, reply, ctx);
    expect(failed.model.appearance.saving).toBe(false);
    expect(failed.model.actionFailure).not.toBeNull();
    expect(failed.model.pending).toEqual([]);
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
        pending: [
          { intentId: "p", kind: "account.updatePreferences", targetId: null, attention: false },
        ],
      }),
    );
  });
});
