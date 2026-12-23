import { describe, expect, spyOn, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import type { PersonalWebhookView, WebhookDeliveryView } from "@kvitbit/api-contract";
import { PersonalWebhookId, PushDeviceId, WebhookDeliveryId } from "@kvitbit/domain/contract";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n, Theme } from "@kvitbit/ui-port";
import type { Intent, IntentKind, LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type PageCommand, RunApi } from "../../src/app/commands";
import * as Remote from "../../src/app/remote";
import * as Account from "../../src/page/settings/account";
import { revertSettings } from "../../src/page/settings/notification-prefs";
import type { Markup } from "../../src/ui/html";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, renderPath, signedIn } from "../support";
import { testRunApi } from "../support/local-store";

const lockedInAppPattern = /id="kb-notif-document\.delivery_failed-in_app"[^>]*disabled/;
// Match the attribute, not the `disabled:` utility classes on the button.
const disabledDeleteSubmitPattern =
  /<button[^>]* disabled(?:="")?>(?:Delete my account|Smazat můj účet)/;
const disabledRemoveButtonPattern = /<button[^>]*disabled[^>]*>Remove<\/button>/;
const matrixRowPattern = /<tr[^>]*class="kb-notif-matrix-row[^"]*"[\s\S]*?<\/tr>/;
const isNamedOperation = Schema.is(Schema.Struct({ name: Schema.String }));

const TIMING = {
  timeZone: "Europe/Prague",
  quietHours: { enabled: false, start: "22:00", end: "07:00" },
} as const;

const operationName = (command: PageCommand<Account.Message>) =>
  command._tag === "Effect" && command.name === RunApi.key && isNamedOperation(command.args)
    ? command.args.name
    : command.name;

const renderText = async (view: (send: Send<Account.Message>) => Markup): Promise<string> => {
  const fixture = Html.component({
    name: "AccountViewFixture",
    model: Schema.Null,
    message: Account.Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, view(createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const runCommand = (
  commands: ReadonlyArray<PageCommand<Account.Message>> | undefined,
  name: string,
) => {
  const command = Option.getOrUndefined(
    Arr.findFirst(commands ?? [], (candidate) => operationName(candidate) === `Account.${name}`),
  );
  if (command?._tag !== "Effect") throw new Error(`Missing Account.${name} command`);
  return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi())));
};

const mockFetch = (handle: (...args: Parameters<typeof fetch>) => Response | Promise<Response>) =>
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (...args: Parameters<typeof fetch>) => Promise.resolve().then(() => handle(...args)),
      { preconnect: () => undefined },
    ),
  );

/** Runs Account.AddPasskey against a browser prompt that rejects with the given DOMException name. */
const addPasskeyRejectedWith = async (errorName: string) => {
  const route: Account.Route = { _tag: "Account", tab: "security" };
  const ctx = ctxFor({ route, locale: "en" });
  const { model } = Account.init(route, ctx);
  const named = Account.update(
    model,
    Account.Message.ChangedNewPasskeyName({ value: "Pixel 9" }),
    ctx,
  ).model;
  const started = Account.update(named, Account.Message.ClickedAddPasskey(), ctx);
  const previousConstructor = Object.getOwnPropertyDescriptor(globalThis, "PublicKeyCredential");
  const previousCredentials = Object.getOwnPropertyDescriptor(navigator, "credentials");
  Object.defineProperty(globalThis, "PublicKeyCredential", {
    configurable: true,
    value: class PublicKeyCredentialFixture {},
  });
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: {
      create: () => Promise.reject(new DOMException("The prompt was closed.", errorName)),
    },
  });
  const fetch = mockFetch((input) => {
    if (new URL(String(input)).pathname !== "/api/auth/passkey/generate-register-options") {
      throw new Error(`Unexpected account request: ${input}`);
    }
    return Response.json({
      challenge: "AQID",
      rp: { id: "localhost", name: "Kvitbit" },
      user: { id: "AQID", name: "demo@example.com", displayName: "Demo" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    });
  });
  try {
    const response = await runCommand(started.commands, "AddPasskey");
    return { response, model: Account.update(started.model, response, ctx).model };
  } finally {
    fetch.mockRestore();
    if (previousCredentials === undefined) Reflect.deleteProperty(navigator, "credentials");
    else Object.defineProperty(navigator, "credentials", previousCredentials);
    if (previousConstructor === undefined)
      Reflect.deleteProperty(globalThis, "PublicKeyCredential");
    else Object.defineProperty(globalThis, "PublicKeyCredential", previousConstructor);
  }
};

describe("Account & Security page (Screen 22)", () => {
  test("hides Google controls when the provider is disabled for a linked account", async () => {
    const route: Account.Route = { _tag: "Account", tab: "security" };
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = Account.init(route, ctx);
    const loaded = Account.update(
      model,
      Account.Message.GotAccounts({
        seq: 1,
        hasPassword: false,
        oauthAccounts: [{ provider: "google", id: "linked-google" }],
      }),
      ctx,
    ).model;
    const disabled = Account.update(
      loaded,
      Account.Message.GotOAuthConfig({
        providers: [],
        callbackError: { provider: "google", error: "failed" },
      }),
      ctx,
    ).model;
    expect(disabled.security.oauthAccounts).toEqual([{ provider: "google", id: "linked-google" }]);
    expect(await renderText((send) => Account.view(disabled, ctx, send))).not.toContain("Google");
    expect(
      Account.update(disabled, Account.Message.ClickedUnlinkOAuth({ provider: "google" }), ctx)
        .commands,
    ).toBeUndefined();
  });

  test("explains the server's refusal to unlink the last sign-in method", async () => {
    const route: Account.Route = { _tag: "Account", tab: "security" };
    const ctx = ctxFor({ route, locale: "en" });
    const initial = Account.init(route, ctx);
    const wire = mockWire(async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/auth/list-accounts") {
        return Response.json([{ providerId: "google", id: "linked-google" }]);
      }
      expect(path).toBe("/api/auth/unlink-account");
      expect(await request.json()).toEqual({ accountId: "linked-google" });
      return Response.json({ code: "FAILED_TO_UNLINK_LAST_ACCOUNT" }, { status: 400 });
    });
    try {
      const accounts = await runCommand(initial.commands, "LoadAccounts");
      const loaded = Account.update(initial.model, accounts, ctx).model;
      expect(loaded.security.oauthAccounts).toEqual([{ provider: "google", id: "linked-google" }]);
      const enabled = Account.update(
        loaded,
        Account.Message.GotOAuthConfig({ providers: ["google"], callbackError: null }),
        ctx,
      ).model;
      const unlinking = Account.update(
        enabled,
        Account.Message.ClickedUnlinkOAuth({ provider: "google" }),
        ctx,
      );
      const result = await runCommand(unlinking.commands, "UnlinkOAuth");
      const refused = Account.update(unlinking.model, result, ctx).model;
      expect(refused.security.oauthAccounts).toEqual([{ provider: "google", id: "linked-google" }]);
      expect(refused.security.oauthBusyProvider).toBeNull();
      const html = await renderText((send) => Account.view(refused, ctx, send));
      expect(html).toContain("Set up another sign-in method before unlinking Google.");
    } finally {
      wire.mockRestore();
    }
  });

  test("reports an empty JSON profile response as a failed save", async () => {
    const route: Account.Route = { _tag: "Account", tab: "profile" };
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = Account.init(route, ctx);
    const named = Account.update(model, Account.Message.ChangedName({ value: "Jana" }), ctx);
    const saving = Account.update(named.model, Account.Message.ClickedSaveProfile(), ctx);
    const [command] = saving.commands ?? [];
    if (command?._tag !== "Effect") throw new Error("Missing profile save effect");
    const fetch = mockFetch(
      () => new Response(null, { headers: { "content-type": "application/json" } }),
    );
    try {
      const reply = await command.effect.pipe(Effect.provide(testRunApi()), Effect.runPromise);
      expect(reply._tag).toBe("FailedAction");
      expect(Account.update(saving.model, reply, ctx).model.profile.savingProfile).toBe(false);
    } finally {
      fetch.mockRestore();
    }
  });

  test("initializes and renders all 6 Account tabs in every locale", async () => {
    const tabs: ReadonlyArray<Account.AccountTab> = [
      "profile",
      "appearance",
      "notifications",
      "security",
      "sessions",
      "danger",
    ];
    const renders = await Promise.all(
      Arr.flatMap(tabs, (tab) =>
        Arr.map(I18n.LOCALES, async (locale) => {
          const route: Account.Route = { _tag: "Account", tab };
          const ctx = ctxFor({ route, locale });
          const { model } = Account.init(route, ctx);
          const html = await renderText((send) => Account.view(model, ctx, send));
          return { html, title: Account.title(model, ctx) };
        }),
      ),
    );
    for (const { html, title } of renders) {
      expect(html.length).toBeGreaterThan(200);
      expect(title.length).toBeGreaterThan(3);
    }
  });

  test("toggles a notification preference optimistically, reverts on failure and locks mandatory cells", async () => {
    const route: Account.Route = { _tag: "Account", tab: "notifications" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Account.init(route, ctx);
    expect(Arr.map(started.commands ?? [], operationName)).toEqual([
      "Account.LoadNotificationPrefs",
      "Account.LoadPushStatus",
      "Account.LoadPushDevices",
      "Account.LoadPersonalWebhooks",
    ]);
    const seq =
      started.model.notifications._tag === "Loading" ? started.model.notifications.seq : 0;
    const data = {
      preferences: [
        {
          topic: "document.delivery_failed",
          channel: "in_app",
          enabled: true,
          mandatory: true,
          digestMode: "instant",
        },
        {
          topic: "member.joined",
          channel: "email",
          enabled: true,
          mandatory: false,
          digestMode: "instant",
        },
      ],
      ...TIMING,
    } as const;
    const loaded = Account.update(
      started.model,
      Account.Message.GotNotificationPrefs({ seq, data }),
      ctx,
    ).model;
    const html = await renderText((send) => Account.view(loaded, ctx, send));
    expect(html).toContain("Always on");
    expect(html).toMatch(lockedInAppPattern);

    const locked = Account.update(
      loaded,
      Account.Message.ToggledNotificationPref({
        topic: "document.delivery_failed",
        channel: "in_app",
        enabled: false,
      }),
      ctx,
    );
    expect(locked.model).toBe(loaded);
    expect(locked.commands ?? []).toEqual([]);

    const toggle = { topic: "member.joined", channel: "email", enabled: false } as const;
    const off = Account.update(loaded, Account.Message.ToggledNotificationPref(toggle), ctx);
    expect(Arr.map(off.commands ?? [], operationName)).toEqual(["Account.SaveNotificationPref"]);
    const enabledOf = (model: Account.Model) =>
      Arr.findFirst(
        Remote.dataOf(model.notifications)?.preferences ?? [],
        (p) => p.topic === "member.joined" && p.channel === "email",
      ).pipe(Option.map((p) => p.enabled));
    expect(enabledOf(off.model)).toEqual(Option.some(false));
    const fetch = mockFetch(() => new Response("down", { status: 503 }));
    try {
      const reply = await runCommand(off.commands, "SaveNotificationPref");
      expect(reply._tag).toBe("FailedSaveNotificationPref");
      const reverted = Account.update(off.model, reply, ctx).model;
      expect(enabledOf(reverted)).toEqual(Option.some(true));
      expect(reverted.actionFailure).not.toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });

  test("keeps optimistic account notification preferences when queued offline", async () => {
    const route: Account.Route = { _tag: "Account", tab: "notifications" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Account.init(route, ctx);
    const seq =
      started.model.notifications._tag === "Loading" ? started.model.notifications.seq : 0;
    const loaded = Account.update(
      started.model,
      Account.Message.GotNotificationPrefs({
        seq,
        data: {
          preferences: [
            {
              topic: "member.joined",
              channel: "email",
              enabled: true,
              mandatory: false,
              digestMode: "instant",
            },
          ],
          ...TIMING,
        },
      }),
      ctx,
    ).model;

    const queuedIntent = (kind: IntentKind, id: string): Intent => ({
      id,
      kind,
      scope: { _tag: "Account", userId: DEMO_USER.id },
      aggregate: "account:notifications",
      target: null,
      requestKey: `key-${id}`,
      expectedRevision: null,
      payload: {},
      attempts: 0,
      firstSentAt: null,
      createdAt: 0,
      seq: 0,
      state: { _tag: "Queued" },
    });
    const recorded: Array<{ readonly kind: string; readonly input: unknown }> = [];
    const store: Partial<LocalStoreService> = {
      write: (kind, input) => {
        recorded.push({ kind, input });
        return Effect.succeed({
          _tag: "Queued",
          intent: queuedIntent(kind, `intent-${recorded.length}`),
        });
      },
    };
    const runQueued = (
      commands: ReadonlyArray<PageCommand<Account.Message>> | undefined,
      name: string,
    ) => {
      const command = Option.getOrUndefined(
        Arr.findFirst(commands ?? [], (c) => operationName(c) === `Account.${name}`),
      );
      if (command?._tag !== "Effect") throw new Error(`Missing Account.${name} command`);
      return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi({ store }))));
    };

    const toggled = Account.update(
      loaded,
      Account.Message.ToggledNotificationPref({
        topic: "member.joined",
        channel: "email",
        enabled: false,
      }),
      ctx,
    );
    const queuedPref = await runQueued(toggled.commands, "SaveNotificationPref");
    expect(queuedPref._tag).toBe("QueuedNotificationPrefs");
    const afterPref = Account.update(toggled.model, queuedPref, ctx).model;
    expect(afterPref.actionFailure).toBeNull();
    expect(
      Arr.findFirst(
        Remote.dataOf(afterPref.notifications)?.preferences ?? [],
        (p) => p.topic === "member.joined" && p.channel === "email",
      ).pipe(Option.map((p) => p.enabled)),
    ).toEqual(Option.some(false));

    const zoned = Account.update(
      afterPref,
      Account.Message.ChangedTimeZone({ timeZone: "Europe/London" }),
      ctx,
    );
    const queuedSettings = await runQueued(zoned.commands, "SaveNotificationSettings");
    expect(queuedSettings._tag).toBe("QueuedNotificationPrefs");
    const afterZone = Account.update(zoned.model, queuedSettings, ctx).model;
    expect(afterZone.actionFailure).toBeNull();
    expect(Remote.dataOf(afterZone.notifications)?.timeZone).toBe("Europe/London");
    expect(Arr.map(recorded, (r) => r.kind)).toEqual([
      "notifications.updatePreferences",
      "notifications.updatePreferences",
    ]);
  });

  test("saves time zone, quiet hours and email digest cadence; rejects a malformed time and restores on failure", async () => {
    const route: Account.Route = { _tag: "Account", tab: "notifications" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Account.init(route, ctx);
    const seq =
      started.model.notifications._tag === "Loading" ? started.model.notifications.seq : 0;
    const loaded = Account.update(
      started.model,
      Account.Message.GotNotificationPrefs({ seq, data: { preferences: [], ...TIMING } }),
      ctx,
    ).model;
    const html = await renderText((send) => Account.view(loaded, ctx, send));
    expect(html).toContain("Europe/Prague");
    expect(html).toContain('id="kb-notif-quiet-start"');
    expect(html).toContain('id="kb-digest-member.joined"');
    expect(html).toContain("Quiet hours are off");

    const zone = Account.update(
      loaded,
      Account.Message.ChangedTimeZone({ timeZone: "Europe/London" }),
      ctx,
    );
    expect(Arr.map(zone.commands ?? [], operationName)).toEqual([
      "Account.SaveNotificationSettings",
    ]);
    expect(Remote.dataOf(zone.model.notifications)?.timeZone).toBe("Europe/London");

    const bad = Account.update(
      loaded,
      Account.Message.ChangedQuietHours({ enabled: true, start: "25:00", end: "07:00" }),
      ctx,
    );
    expect(bad.commands ?? []).toEqual([]);
    expect(bad.model.quietHoursInvalid).toBe(true);
    expect(await renderText((send) => Account.view(bad.model, ctx, send))).toContain(
      "Enter the time as HH:MM.",
    );

    const quiet = Account.update(
      bad.model,
      Account.Message.ChangedQuietHours({ enabled: true, start: "22:30", end: "06:00" }),
      ctx,
    );
    expect(quiet.model.quietHoursInvalid).toBe(false);
    expect(Remote.dataOf(quiet.model.notifications)?.quietHours).toEqual({
      enabled: true,
      start: "22:30",
      end: "06:00",
    });
    expect(await renderText((send) => Account.view(quiet.model, ctx, send))).toContain(
      "Quiet from 22:30 to 06:00",
    );

    const digest = Account.update(
      loaded,
      Account.Message.ChangedDigest({ topic: "member.joined", mode: "daily" }),
      ctx,
    );
    const emailRow = Arr.findFirst(
      Remote.dataOf(digest.model.notifications)?.preferences ?? [],
      (p) => p.topic === "member.joined" && p.channel === "email",
    );
    expect(Option.map(emailRow, (p) => p.digestMode)).toEqual(Option.some("daily"));

    const fetch = mockFetch(() => new Response("down", { status: 503 }));
    try {
      const reply = await runCommand(digest.commands, "SaveNotificationSettings");
      expect(reply._tag).toBe("FailedSaveNotificationSettings");
      const restored = Account.update(digest.model, reply, ctx).model;
      expect(Remote.dataOf(restored.notifications)).toEqual(Remote.dataOf(loaded.notifications));

      // A later save that succeeded is kept when an earlier one fails.
      const zoned = Account.update(
        loaded,
        Account.Message.ChangedTimeZone({ timeZone: "Europe/London" }),
        ctx,
      );
      const quietOn = Account.update(
        zoned.model,
        Account.Message.ChangedQuietHours({ enabled: true, start: "22:00", end: "07:00" }),
        ctx,
      );
      const zoneFailed = await runCommand(zoned.commands, "SaveNotificationSettings");
      const kept = Account.update(quietOn.model, zoneFailed, ctx).model;
      expect(Remote.dataOf(kept.notifications)?.timeZone).toBe("Europe/Prague");
      expect(Remote.dataOf(kept.notifications)?.quietHours.enabled).toBe(true);
      expect(restored.actionFailure).not.toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });

  test("shows the push column and connected devices only when push is enabled; tests and removes a device", async () => {
    const route: Account.Route = { _tag: "Account", tab: "notifications" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Account.init(route, ctx);
    const seqOf = (r: Remote.Remote<unknown>) => (r._tag === "Idle" ? 0 : r.seq);
    const withPrefs = Account.update(
      started.model,
      Account.Message.GotNotificationPrefs({
        seq: seqOf(started.model.notifications),
        data: { preferences: [], ...TIMING },
      }),
      ctx,
    ).model;
    const disabled = Account.update(
      withPrefs,
      Account.Message.GotPushStatus({
        seq: seqOf(started.model.push.status),
        data: { enabled: false, publicKey: null, transports: { fcm: false, webPush: false } },
      }),
      ctx,
    ).model;
    const off = await renderText((send) => Account.view(disabled, ctx, send));
    expect(off).not.toContain("kb-notif-member.joined-push");
    expect(off).not.toContain("Connected devices");
    expect(off).toContain('data-cols="3"');
    expect(off).toContain('scope="rowgroup"');

    const enabled = Account.update(
      withPrefs,
      Account.Message.GotPushStatus({
        seq: seqOf(started.model.push.status),
        data: { enabled: true, publicKey: "BPk", transports: { fcm: false, webPush: true } },
      }),
      ctx,
    ).model;
    const loadingHtml = await renderText((send) => Account.view(enabled, ctx, send));
    expect(loadingHtml).toContain("Connected devices");
    expect(loadingHtml).not.toContain("No devices receive push notifications yet.");
    const empty = Account.update(
      enabled,
      Account.Message.GotPushDevices({
        seq: seqOf(started.model.push.devices),
        data: { devices: [] },
      }),
      ctx,
    ).model;
    const emptyHtml = await renderText((send) => Account.view(empty, ctx, send));
    expect(emptyHtml).toContain('id="kb-notif-member.joined-push"');
    expect(emptyHtml).toContain('data-cols="4"');
    const firstMatrixRow = Option.getOrElse(Str.match(matrixRowPattern)(emptyHtml), () => [""])[0];
    expect(Str.split("<th")(firstMatrixRow).length - 1).toBe(1);
    expect(Str.split("<td")(firstMatrixRow).length - 1).toBe(4);
    expect(emptyHtml).toContain("No devices receive push notifications yet.");

    const id = PushDeviceId.make("0190a0a0-0000-7000-8000-000000000001");
    const listed = Account.update(
      enabled,
      Account.Message.GotPushDevices({
        seq: seqOf(started.model.push.devices),
        data: {
          devices: [
            {
              id,
              platform: "web_push",
              deviceLabel: "Firefox",
              lastSeenAt: "2026-11-20T10:00:00Z",
            },
          ],
        },
      }),
      ctx,
    ).model;
    const listHtml = await renderText((send) => Account.view(listed, ctx, send));
    expect(listHtml).toContain("Firefox");
    expect(listHtml).toContain("Send test push");

    const testing = Account.update(listed, Account.Message.ClickedTestPush({ id }), ctx);
    expect(Arr.map(testing.commands ?? [], operationName)).toEqual(["Account.TestPush"]);
    const fetch = mockWire((request) =>
      request.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({ sent: true }),
    );
    try {
      const tested = Account.update(
        testing.model,
        await run(
          Arr.findFirst(
            testing.commands ?? [],
            (c) => operationName(c) === "Account.TestPush",
          ).pipe(Option.getOrUndefined),
        ),
        ctx,
      ).model;
      expect(tested.push.notice).toEqual({ id, sent: true });
      expect(await renderText((send) => Account.view(tested, ctx, send))).toContain(
        "Test push sent.",
      );

      const removing = Account.update(tested, Account.Message.ClickedRemovePushDevice({ id }), ctx);
      const reply = await run(
        Arr.findFirst(
          removing.commands ?? [],
          (c) => operationName(c) === "Account.RemovePushDevice",
        ).pipe(Option.getOrUndefined),
      );
      expect(reply._tag).toBe("RemovedPushDevice");
      const removed = Account.update(removing.model, reply, ctx).model;
      expect(Remote.dataOf(removed.push.devices)?.devices).toEqual([]);
      expect(removed.push.busyId).toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });

  test("emits Intent_.setPrefs live for all 6 theme presets, custom hex seed, style, mode, contrast and locale", () => {
    const route: Account.Route = { _tag: "Account", tab: "appearance" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Account.init(route, ctx);

    // All 6 presets must be present and emit SetPrefs
    expect(Theme.PRESET_IDS).toEqual([
      "graphite_atelier",
      "forest",
      "ocean",
      "plum",
      "sand",
      "graphite",
    ]);
    for (const preset of Theme.PRESET_IDS) {
      const res = Account.update(model, Account.Message.SelectedPreset({ preset }), ctx);
      expect(res.outMessage).toEqual({
        _tag: "SetPrefs",
        prefs: { ...ctx.prefs, theme: { _tag: "Preset", id: preset } },
      });
    }

    // Invalid hex seed shows inline error and emits no SetPrefs
    model = Account.update(
      model,
      Account.Message.ChangedSeedInput({ value: "not-a-hex" }),
      ctx,
    ).model;
    const badSeed = Account.update(model, Account.Message.ClickedApplySeed(), ctx);
    expect(badSeed.model.appearance.seedError).not.toBeNull();
    expect(badSeed.outMessage).toBeUndefined();

    // Valid hex seed normalizes and emits SetPrefs
    model = Account.update(
      model,
      Account.Message.ChangedSeedInput({ value: "#0f5d42" }),
      ctx,
    ).model;
    const goodSeed = Account.update(model, Account.Message.ClickedApplySeed(), ctx);
    expect(goodSeed.model.appearance.seedError).toBeNull();
    expect(goodSeed.outMessage).toEqual({
      _tag: "SetPrefs",
      prefs: { ...ctx.prefs, theme: { _tag: "Seed", hex: "#0F5D42" } },
    });

    // Elegant vs Cozy style toggle
    const cozy = Account.update(model, Account.Message.SelectedStyle({ style: "cozy" }), ctx);
    expect(cozy.outMessage).toEqual({
      _tag: "SetPrefs",
      prefs: { ...ctx.prefs, style: "cozy" },
    });

    // Light / Dark / System mode
    const dark = Account.update(model, Account.Message.SelectedMode({ mode: "dark" }), ctx);
    expect(dark.outMessage).toEqual({
      _tag: "SetPrefs",
      prefs: { ...ctx.prefs, mode: "dark" },
    });

    // Standard / Medium / High contrast
    const high = Account.update(model, Account.Message.SelectedContrast({ contrast: "high" }), ctx);
    expect(high.outMessage).toEqual({
      _tag: "SetPrefs",
      prefs: { ...ctx.prefs, contrast: "high" },
    });

    // UI Language switch in Profile
    const lang = Account.update(model, Account.Message.ChangedLocale({ locale: "cs" }), ctx);
    expect(lang.outMessage).toEqual({
      _tag: "SetPrefs",
      prefs: { ...ctx.prefs, locale: "cs" },
    });
  });

  test("renames a passkey and validates a password change", async () => {
    const route: Account.Route = { _tag: "Account", tab: "security" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Account.init(route, ctx);

    model = Account.update(
      model,
      Account.Message.GotPasskeys({
        seq: 1,
        items: [
          {
            id: "pk-1",
            name: "MacBook",
            createdAt: "2026-05-01T00:00:00Z",
            deviceType: "platform",
          },
        ],
      }),
      ctx,
    ).model;
    expect(await renderText((send) => Account.view(model, ctx, send))).toContain("MacBook");

    // Rename passkey
    model = Account.update(
      model,
      Account.Message.ClickedStartRenamePasskey({ id: "pk-1", currentName: "MacBook" }),
      ctx,
    ).model;
    model = Account.update(
      model,
      Account.Message.ChangedRenamePasskey({ value: "Work MacBook" }),
      ctx,
    ).model;
    model = Account.update(
      model,
      Account.Message.RenamedPasskey({ id: "pk-1", name: "Work MacBook" }),
      ctx,
    ).model;
    expect(await renderText((send) => Account.view(model, ctx, send))).toContain("Work MacBook");

    // Password too short
    model = Account.update(
      model,
      Account.Message.ChangedNewPassword({ value: "short" }),
      ctx,
    ).model;
    model = Account.update(
      model,
      Account.Message.ChangedConfirmPassword({ value: "short" }),
      ctx,
    ).model;
    const tooShort = Account.update(model, Account.Message.ClickedChangePassword(), ctx);
    expect(tooShort.model.security.passwordError).not.toBeNull();

    // Password mismatch
    model = Account.update(
      model,
      Account.Message.ChangedNewPassword({ value: "super-secure-passphrase-1" }),
      ctx,
    ).model;
    model = Account.update(
      model,
      Account.Message.ChangedConfirmPassword({ value: "different-passphrase-2" }),
      ctx,
    ).model;
    const mismatch = Account.update(model, Account.Message.ClickedChangePassword(), ctx);
    expect(mismatch.model.security.passwordError).not.toBeNull();

    // Valid password change triggers command
    model = Account.update(
      model,
      Account.Message.ChangedConfirmPassword({ value: "super-secure-passphrase-1" }),
      ctx,
    ).model;
    const ok = Account.update(model, Account.Message.ClickedChangePassword(), ctx);
    expect(ok.commands?.length).toBe(1);
    expect(ok.model.security.savingPassword).toBe(true);
  });

  test("keeps a final passkey when no other enabled sign-in method is known", async () => {
    const route: Account.Route = { _tag: "Account", tab: "security" };
    const ctx = ctxFor({ route, locale: "en" });
    const passkeys = [{ id: "key-1", name: null, deviceType: "singleDevice" }];
    let accounts: unknown = [];
    const fetch = mockFetch((input) => {
      switch (new URL(String(input)).pathname) {
        case "/api/auth/list-accounts":
          return Response.json(accounts);
        case "/api/auth/passkey/list-user-passkeys":
          return Response.json(passkeys);
        default:
          throw new Error(`Unexpected account request: ${input}`);
      }
    });

    try {
      const init = Account.init(route, ctx);
      const listed = await runCommand(init.commands, "LoadPasskeys");
      let model = Account.update(init.model, listed, ctx).model;
      const ask = Account.Message.ClickedAskRemovePasskey({ id: "key-1" });
      const confirm = Account.Message.ClickedConfirmRemovePasskey();
      expect(Account.update(model, ask, ctx).model.security.removePasskey).toEqual({
        _tag: "Closed",
      });
      expect(model.security.passkeys).toMatchObject({ data: [{ id: "key-1", name: "Passkey" }] });

      const passwordless = await runCommand(init.commands, "LoadAccounts");
      model = Account.update(model, passwordless, ctx).model;
      expect(model.security.hasPassword).toMatchObject({ _tag: "Loaded", data: false });
      expect(Account.update(model, ask, ctx).model.security.removePasskey).toEqual({
        _tag: "Closed",
      });
      const rendered = await renderText((send) => Account.view(model, ctx, send));
      expect(rendered).toMatch(disabledRemoveButtonPattern);

      accounts = [{ providerId: "google", id: "linked-google" }];
      const loadGoogle = Account.update(model, Account.Message.ClickedRetry(), ctx);
      model = Account.update(
        loadGoogle.model,
        await runCommand(loadGoogle.commands, "LoadAccounts"),
        ctx,
      ).model;
      model = Account.update(
        model,
        await runCommand(loadGoogle.commands, "LoadPasskeys"),
        ctx,
      ).model;
      expect(Account.update(model, ask, ctx).model.security.removePasskey).toEqual({
        _tag: "Closed",
      });
      const googleEnabled = Account.update(
        model,
        Account.Message.GotOAuthConfig({ providers: ["google"], callbackError: null }),
        ctx,
      ).model;
      expect(Account.update(googleEnabled, ask, ctx).model.security.removePasskey).toEqual({
        _tag: "Confirming",
        id: "key-1",
        busy: false,
      });

      accounts = [{ providerId: "credential" }];
      const retry = Account.update(model, Account.Message.ClickedRetry(), ctx);
      const current = await runCommand(retry.commands, "LoadAccounts");
      model = Account.update(retry.model, current, ctx).model;
      model = Account.update(model, await runCommand(retry.commands, "LoadPasskeys"), ctx).model;
      expect(model.security.hasPassword).toMatchObject({ _tag: "Loaded", data: true });
      expect(
        Account.update(model, Account.Message.ClickedAskRemovePasskey({ id: "missing" }), ctx).model
          .security.removePasskey,
      ).toEqual({ _tag: "Closed" });
      const dialog = Account.update(model, ask, ctx).model;
      expect(dialog.security.removePasskey).toEqual({
        _tag: "Confirming",
        id: "key-1",
        busy: false,
      });
      const deletion = Account.update(dialog, confirm, ctx);
      expect(Arr.map(deletion.commands ?? [], operationName)).toEqual(["Account.DeletePasskey"]);
      expect(Account.update(deletion.model, confirm, ctx).commands).toBeUndefined();

      const refresh = Account.update(dialog, Account.Message.ClickedRetry(), ctx);
      expect(Account.update(refresh.model, confirm, ctx).commands).toBeUndefined();
    } finally {
      fetch.mockRestore();
    }
  });

  test("reloads the stored list after registering a passkey", async () => {
    const route: Account.Route = { _tag: "Account", tab: "security" };
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = Account.init(route, ctx);
    const started = Account.update(model, Account.Message.ClickedAddPasskey(), ctx);
    expect(Arr.map(started.commands ?? [], operationName)).toEqual(["Account.AddPasskey"]);
    expect(
      Account.update(started.model, Account.Message.ClickedAddPasskey(), ctx).commands,
    ).toBeUndefined();
    class AttestationFixture {
      readonly attestationObject = Uint8Array.of(7, 8, 9).buffer;
      readonly clientDataJSON = Uint8Array.of(10, 11, 12).buffer;
    }
    class CredentialFixture {
      readonly id = "BAUG";
      readonly rawId = Uint8Array.of(4, 5, 6).buffer;
      readonly type = "public-key";
      readonly authenticatorAttachment = "platform";
      readonly response = new AttestationFixture();
    }
    const previousConstructor = Object.getOwnPropertyDescriptor(globalThis, "PublicKeyCredential");
    const previousAttestation = Object.getOwnPropertyDescriptor(
      globalThis,
      "AuthenticatorAttestationResponse",
    );
    const previousCredentials = Object.getOwnPropertyDescriptor(navigator, "credentials");
    Object.defineProperty(globalThis, "PublicKeyCredential", {
      configurable: true,
      value: CredentialFixture,
    });
    Object.defineProperty(globalThis, "AuthenticatorAttestationResponse", {
      configurable: true,
      value: AttestationFixture,
    });
    let challenge: BufferSource | undefined;
    let excluded: readonly PublicKeyCredentialDescriptor[] | undefined;
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: {
        create: ({ publicKey }: CredentialCreationOptions) => {
          challenge = publicKey?.challenge;
          excluded = publicKey?.excludeCredentials;
          return Promise.resolve(new CredentialFixture());
        },
      },
    });
    const requests: { path: string; method: string | undefined; name: string | null }[] = [];
    let registration: Schema.Json | undefined;
    const registrationJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));
    const fetch = mockFetch(async (input, options) => {
      const url = new URL(String(input));
      requests.push({
        path: url.pathname,
        method: options?.method,
        name: url.searchParams.get("name"),
      });
      switch (url.pathname) {
        case "/api/auth/passkey/generate-register-options":
          return Response.json({
            challenge: "AQID",
            rp: { id: "localhost", name: "Kvitbit" },
            user: { id: "AQID", name: "demo@example.com", displayName: "Demo" },
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            excludeCredentials: [
              { id: "BAUG", type: "public-key", transports: ["smart-card", "usb"] },
            ],
          });
        case "/api/auth/passkey/verify-registration":
          registration = registrationJson(await new Request(input, options).text()).pipe(
            Effect.runSync,
          );
          return Response.json({ status: true });
        case "/api/auth/passkey/list-user-passkeys":
          return Response.json([{ id: "server-id", name: "Laptop", deviceType: "multiDevice" }]);
        default:
          throw new Error(`Unexpected account request: ${input}`);
      }
    });
    try {
      const response = await runCommand(started.commands, "AddPasskey");
      expect(response).toEqual(Account.Message.AddedPasskey());
      const verified = Account.update(started.model, response, ctx);
      expect(verified.model.security.passkeys).toEqual({ _tag: "Loading", seq: 2 });
      expect(verified.model.security.addingPasskey).toBe(false);
      const reply = await runCommand(verified.commands, "LoadPasskeys");
      expect(requests).toEqual([
        { path: "/api/auth/passkey/generate-register-options", method: "GET", name: "Passkey" },
        { path: "/api/auth/passkey/verify-registration", method: "POST", name: null },
        { path: "/api/auth/passkey/list-user-passkeys", method: "GET", name: null },
      ]);
      expect(challenge).toEqual(Uint8Array.of(1, 2, 3).buffer);
      expect(excluded).toEqual([
        { id: Uint8Array.of(4, 5, 6).buffer, type: "public-key", transports: ["usb"] },
      ]);
      expect(registration).toMatchObject({
        name: "Passkey",
        response: {
          id: "BAUG",
          response: { attestationObject: "BwgJ", clientDataJSON: "CgsM" },
        },
      });

      const reloaded = Account.update(verified.model, reply, ctx).model;
      expect(reloaded.security.passkeys).toMatchObject({
        _tag: "Loaded",
        data: [{ id: "server-id", name: "Laptop" }],
      });
    } finally {
      fetch.mockRestore();
      if (previousCredentials === undefined) Reflect.deleteProperty(navigator, "credentials");
      else Object.defineProperty(navigator, "credentials", previousCredentials);
      if (previousAttestation === undefined)
        Reflect.deleteProperty(globalThis, "AuthenticatorAttestationResponse");
      else
        Object.defineProperty(globalThis, "AuthenticatorAttestationResponse", previousAttestation);
      if (previousConstructor === undefined)
        Reflect.deleteProperty(globalThis, "PublicKeyCredential");
      else Object.defineProperty(globalThis, "PublicKeyCredential", previousConstructor);
    }
  });

  test.each(["NotAllowedError", "AbortError"])(
    "a passkey prompt dismissed with %s returns to the form without an error",
    async (name) => {
      const { response, model } = await addPasskeyRejectedWith(name);
      expect(response).toEqual(Account.Message.CancelledAddPasskey());
      expect(model.security.addingPasskey).toBe(false);
      expect(model.security.newPasskeyName).toBe("Pixel 9");
      expect(model.actionFailure).toBeNull();
    },
  );

  test("a passkey prompt that fails for another reason reports the failure", async () => {
    const { response, model } = await addPasskeyRejectedWith("InvalidStateError");
    expect(response._tag).toBe("FailedAddPasskey");
    expect(model.security.addingPasskey).toBe(false);
    expect(model.actionFailure).not.toBeNull();
  });

  test("labels the active Better Auth session and revokes another session by token", async () => {
    const route: Account.Route = { _tag: "Account", tab: "sessions" };
    const ctx = ctxFor({ route, locale: "en" });
    const requests: Array<{ method: string | undefined; path: string; body: RequestInit["body"] }> =
      [];
    const entries = [
      {
        id: "current-id",
        token: "current-token",
        updatedAt: "2026-05-01T00:00:00Z",
        userAgent: null,
      },
      {
        id: "other-id",
        token: "other-token",
        updatedAt: "2026-05-01T00:00:00Z",
        userAgent: "Firefox",
      },
    ];
    const fetch = mockFetch(async (input, options) => {
      const path = new URL(String(input)).pathname;
      requests.push({
        method: options?.method,
        path,
        body: options?.body === undefined ? undefined : await new Request(input, options).text(),
      });
      switch (path) {
        case "/api/auth/get-session":
          return Response.json({ session: { id: "current-id" } });
        case "/api/auth/list-sessions":
          return Response.json(entries);
        case "/api/auth/revoke-session":
          return Response.json({ status: true });
        default:
          throw new Error(`Unexpected account request: ${input}`);
      }
    });
    try {
      const init = Account.init(route, ctx);
      const reply = await runCommand(init.commands, "LoadSessions");
      const loaded = Account.update(init.model, reply, ctx).model;
      expect(loaded.sessions.list).toMatchObject({
        _tag: "Loaded",
        data: [
          { id: "current-id", userAgent: "Browser session", current: true },
          { id: "other-id", userAgent: "Firefox", current: false },
        ],
      });
      for (const id of ["current-id", "missing-id"]) {
        expect(
          Account.update(loaded, Account.Message.ClickedRevokeSession({ id }), ctx).commands,
        ).toBeUndefined();
      }
      const revoked = Account.update(
        loaded,
        Account.Message.ClickedRevokeSession({ id: "other-id" }),
        ctx,
      );
      const complete = await runCommand(revoked.commands, "RevokeSession");
      expect(Account.update(revoked.model, complete, ctx).model.sessions.list).toMatchObject({
        data: [{ id: "current-id", current: true }],
      });
      expect(requests).toEqual([
        { method: "GET", path: "/api/auth/get-session", body: undefined },
        { method: "GET", path: "/api/auth/list-sessions", body: undefined },
        {
          method: "POST",
          path: "/api/auth/revoke-session",
          body: Effect.runSync(
            Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({ token: "other-token" }),
          ),
        },
      ]);
    } finally {
      fetch.mockRestore();
    }
  });

  test("blocks Account deletion while sole owner of an open workspace and requires confirm email", async () => {
    const route: Account.Route = { _tag: "Account", tab: "danger" };
    // Default signedIn session owns a 1-member workspace (jana-osvc) -> shows blocker
    const blockedCtx = ctxFor({ route, locale: "en" });
    const { model: blockedModel } = Account.init(route, blockedCtx);
    const blockedHtml = await renderText((send) => Account.view(blockedModel, blockedCtx, send));
    expect(blockedHtml).toContain("Jana Nováková (OSVČ)");

    // Session with no sole-owned open workspaces
    const clearCtx = ctxFor({
      route,
      locale: "en",
      session: {
        _tag: "SignedIn",
        user: { ...DEMO_USER },
        workspaces: [{ ...DEMO_WORKSPACE, memberCount: 3 }],
      },
    });
    let { model } = Account.init(route, clearCtx);
    model = Account.update(
      model,
      Account.Message.ChangedDeleteConfirm({ value: DEMO_USER.email }),
      clearCtx,
    ).model;
    const del = Account.update(model, Account.Message.ClickedDeleteAccount(), clearCtx);
    expect(del.commands?.length).toBe(1);

    const done = Account.update(del.model, Account.Message.DeletedAccount(), clearCtx);
    expect(done.outMessage).toEqual({ _tag: "AccountDeleted" });
  });

  describe("delete confirmation by own email", () => {
    const route: Account.Route = { _tag: "Account", tab: "danger" };
    const clearCtx = (locale: "en" | "cs") =>
      ctxFor({
        route,
        locale,
        session: {
          _tag: "SignedIn",
          user: { ...DEMO_USER },
          workspaces: [{ ...DEMO_WORKSPACE, memberCount: 3 }],
        },
      });
    const submit = (typed: string, ctx: ReturnType<typeof clearCtx>) => {
      const { model } = Account.init(route, ctx);
      const typedModel = Account.update(
        model,
        Account.Message.ChangedDeleteConfirm({ value: typed }),
        ctx,
      ).model;
      return Account.update(typedModel, Account.Message.ClickedDeleteAccount(), ctx);
    };

    test("deletes when the typed text is the user's email, ignoring case and surrounding whitespace", () => {
      const ctx = clearCtx("en");
      for (const typed of [
        DEMO_USER.email,
        `  ${DEMO_USER.email}\n`,
        Str.toUpperCase(DEMO_USER.email),
      ]) {
        expect(submit(typed, ctx).commands?.length).toBe(1);
      }
    });

    test("stays inert for the old confirmation words, another email, or an empty value", () => {
      for (const locale of ["en", "cs"] as const) {
        const ctx = clearCtx(locale);
        for (const typed of [
          "DELETE",
          "SMAZAT",
          "",
          "someone.else@example.cz",
          `${DEMO_USER.email}x`,
          Str.replace("@", " @")(DEMO_USER.email),
        ]) {
          const result = submit(typed, ctx);
          expect(result.commands).toBeUndefined();
          expect(result.model.danger.deleting).toBe(false);
        }
      }
    });

    test("never confirms without a signed-in user", () => {
      const ctx = ctxFor({ route, locale: "en", session: { _tag: "Anonymous" } });
      expect(submit("", ctx).commands).toBeUndefined();
      expect(submit("DELETE", ctx).commands).toBeUndefined();
    });

    test("names the user's email in the field label and keeps the button disabled until it matches", async () => {
      const render = (ctx: ReturnType<typeof clearCtx>, model: Account.Model) =>
        renderText((send) => Account.view(model, ctx, send));
      const expected = [
        ["en", `Type your email address ${DEMO_USER.email} to delete your account`],
        ["cs", `Pro smazání účtu napište svou e-mailovou adresu ${DEMO_USER.email}`],
      ] as const;
      await Promise.all(
        Arr.map(expected, async ([locale, label]) => {
          const ctx = clearCtx(locale);
          const { model } = Account.init(route, ctx);
          const html = await render(ctx, model);
          expect(html).toContain(label);
          expect(html).toMatch(disabledDeleteSubmitPattern);
          const typed = Account.update(
            model,
            Account.Message.ChangedDeleteConfirm({ value: Str.toUpperCase(DEMO_USER.email) }),
            ctx,
          ).model;
          expect(await render(ctx, typed)).not.toMatch(disabledDeleteSubmitPattern);
        }),
      );
    });
  });

  test("places autosave status in the Profile card header without Save profile in cs and en", async () => {
    const route: Account.Route = { _tag: "Account", tab: "profile" };
    for (const [locale, removedLabel] of [
      ["en", "Save profile"],
      ["cs", "Uložit profil"],
    ] as const) {
      const ctx = ctxFor({ route, locale });
      const { model } = Account.init(route, ctx);
      const html = await renderText((send) => Account.view(model, ctx, send));
      const headerStart = Option.getOrElse(Str.indexOf('data-slot="card-title"')(html), () => -1);
      const formGridStart = Option.getOrElse(Str.indexOf('data-slot="form-grid"')(html), () => -1);
      const statusIndex = Option.getOrElse(
        Str.indexOf('data-testid="autosave-status"')(html),
        () => -1,
      );
      expect(headerStart).toBeGreaterThan(-1);
      expect(formGridStart).toBeGreaterThan(headerStart);
      expect(statusIndex).toBeGreaterThan(headerStart);
      expect(statusIndex).toBeLessThan(formGridStart);
      expect(html).not.toContain(removedLabel);
    }
  });

  test("server-renders Account tabs cleanly via SSR", async () => {
    const res = await renderPath("/account/appearance", { locale: "en", session: signedIn });
    expect(res.html).toContain("Graphite Atelier");
    expect(res.html).toContain("Banknote Emerald");
    expect(res.html).toContain("Prague Ledger");
    expect(res.html).toContain('aria-label="Mode"');
    expect(res.html).toContain(">System<");
    expect(res.html).toContain(">Light<");
    expect(res.html).toContain(">Dark<");
    expect(res.html).not.toContain('id="kb-mode"');
  });

  test("omits the theme mode switcher from the workspace header", async () => {
    const res = await renderPath("/w/novak-design", { locale: "en", session: signedIn });
    expect(res.html).toContain('data-slot="bottom-nav"');
    expect(res.html).toContain('id="kb-locale"');
    expect(res.html).not.toContain('id="kb-mode"');
  });

  test("places the appearance Apply button in the seed field control row ahead of hint and error", async () => {
    const pos = (needle: string, haystack: string) =>
      Option.getOrElse(Str.indexOf(needle)(haystack), () => -1);
    const route: Account.Route = { _tag: "Account", tab: "appearance" };
    const ctx = ctxFor({ route, locale: "en" });
    const initial = Account.init(route, ctx).model;
    const withHint = await renderText((send) => Account.view(initial, ctx, send));
    const controlStart = pos('data-slot="field-control"', withHint);
    const inputAt = pos('id="kb-account-seed"', withHint);
    const applyAt = pos(">Apply</button>", withHint);
    const hintAt = pos('id="kb-account-seed-hint"', withHint);
    expect(controlStart).toBeGreaterThan(-1);
    expect(inputAt).toBeGreaterThan(controlStart);
    expect(applyAt).toBeGreaterThan(inputAt);
    expect(hintAt).toBeGreaterThan(applyAt);

    const invalid = Account.update(
      Account.update(initial, Account.Message.ChangedSeedInput({ value: "nope" }), ctx).model,
      Account.Message.ClickedApplySeed(),
      ctx,
    ).model;
    const withError = await renderText((send) => Account.view(invalid, ctx, send));
    const errorControlStart = pos('data-slot="field-control"', withError);
    const errorApplyAt = pos(">Apply</button>", withError);
    const errorAt = pos('id="kb-account-seed-error"', withError);
    expect(errorControlStart).toBeGreaterThan(-1);
    expect(errorApplyAt).toBeGreaterThan(errorControlStart);
    expect(errorAt).toBeGreaterThan(errorApplyAt);
  });

  test("renders App language on /account/profile as a ui-select dropdown in en and cs", async () => {
    const enRes = await renderPath("/account/profile", { locale: "en", session: signedIn });
    expect(enRes.html).toContain('id="kb-account-language"');
    expect(enRes.html).toContain("<ui-select");
    expect(enRes.html).toContain('aria-label="App language"');
    expect(enRes.html).toContain("Čeština");
    expect(enRes.html).toContain("English");
    expect(enRes.html).not.toContain("<ui-segmented-control");

    const csRes = await renderPath("/account/profile", { locale: "cs", session: signedIn });
    expect(csRes.html).toContain('id="kb-account-language"');
    expect(csRes.html).toContain('aria-label="Jazyk aplikace"');
    expect(csRes.html).not.toContain("<ui-segmented-control");
  });

  test("places account form submit buttons in CardActions and inline actions in field-control", async () => {
    const pos = (needle: string, haystack: string) =>
      Option.getOrElse(Str.indexOf(needle)(haystack), () => -1);
    for (const [tab, locale, fieldMarker, buttonLabel] of [
      ["security", "en", 'id="kb-pw-confirm"', ">Change password</button>"],
      ["security", "cs", 'id="kb-pw-confirm"', ">Změnit heslo</button>"],
      ["danger", "en", 'id="kb-delete-account-confirm"', ">Delete my account</button>"],
      ["danger", "cs", 'id="kb-delete-account-confirm"', ">Smazat můj účet</button>"],
    ] as const) {
      const route: Account.Route = { _tag: "Account", tab };
      const ctx = ctxFor({ route, locale });
      const { model } = Account.init(route, ctx);
      const html = await renderText((send) => Account.view(model, ctx, send));
      const fieldAt = pos(fieldMarker, html);
      const actionsAt = pos('data-slot="card-actions"', html);
      const buttonAt = pos(buttonLabel, html);
      expect(fieldAt).toBeGreaterThan(-1);
      expect(actionsAt).toBeGreaterThan(fieldAt);
      expect(buttonAt).toBeGreaterThan(actionsAt);
    }

    for (const [tab, inputId, buttonLabel] of [
      ["profile", 'id="kb-account-new-email"', ">Change email</button>"],
      ["security", 'id="kb-passkey-name"', ">Add passkey</button>"],
    ] as const) {
      const route: Account.Route = { _tag: "Account", tab };
      const ctx = ctxFor({ route, locale: "en" });
      const { model } = Account.init(route, ctx);
      const html = await renderText((send) => Account.view(model, ctx, send));
      const controlAt = pos('data-slot="field-control"', html);
      const inputAt = pos(inputId, html);
      const buttonAt = pos(buttonLabel, html);
      expect(controlAt).toBeGreaterThan(-1);
      expect(inputAt).toBeGreaterThan(controlAt);
      expect(buttonAt).toBeGreaterThan(inputAt);
    }
  });

  test("appearance Stale reload emits setPrefs from server data and passkey rename uses Autosave + cancel", async () => {
    const appRoute: Account.Route = { _tag: "Account", tab: "appearance" };
    const appCtx = ctxFor({ route: appRoute, locale: "en" });
    const appInit = Account.init(appRoute, appCtx).model;
    const reloading = Account.update(
      appInit,
      Account.Message.ClickedReloadAppearanceAutosave(),
      appCtx,
    );
    expect(reloading.model.appearance.reloading).toBe(true);
    const reloaded = Account.update(
      reloading.model,
      Account.Message.GotPreferences({
        seq: Remote.seqOf(reloading.model.preferences),
        data: {
          locale: "cs",
          theme: {
            mode: "dark",
            style: "cozy",
            contrast: "high",
            dynamicColor: false,
            source: { _tag: "Seed", seed: "#123456" },
          },
          resolvedTheme: null,
          revision: 4,
        },
      }),
      appCtx,
    );
    expect(reloaded.model.appearance.reloading).toBe(false);
    expect(reloaded.outMessage).toEqual({
      _tag: "SetPrefs",
      prefs: {
        ...appCtx.prefs,
        locale: "cs",
        mode: "dark",
        style: "cozy",
        contrast: "high",
        theme: { _tag: "Seed", hex: "#123456" },
      },
    });

    const secRoute: Account.Route = { _tag: "Account", tab: "security" };
    const secCtx = ctxFor({ route: secRoute, locale: "en" });
    const secLoaded = Account.update(
      Account.init(secRoute, secCtx).model,
      Account.Message.GotPasskeys({
        seq: 1,
        items: [
          { id: "pk-1", name: "Laptop", createdAt: "2026-11-01T00:00:00.000Z", deviceType: null },
        ],
      }),
      secCtx,
    ).model;
    const started = Account.update(
      secLoaded,
      Account.Message.ClickedStartRenamePasskey({ id: "pk-1", currentName: "Laptop" }),
      secCtx,
    ).model;
    const edited = Account.update(
      started,
      Account.Message.ChangedRenamePasskey({ value: "Work Laptop" }),
      secCtx,
    ).model;
    expect(edited.security.renameAutosave.status._tag).toBe("Dirty");

    const saving = Account.update(edited, Account.Message.ClickedConfirmRenamePasskey(), secCtx);
    expect(saving.model.security.renameAutosave.status._tag).toBe("Saving");
    expect(saving.commands).toHaveLength(1);
    const saveSeq =
      saving.model.security.renameAutosave.status._tag === "Saving"
        ? saving.model.security.renameAutosave.status.seq
        : -1;

    const failed = Account.update(
      saving.model,
      Account.Message.FailedRenamePasskey({
        id: "pk-1",
        seq: saveSeq,
        failure: {
          tag: "Unavailable",
          surface: "banner",
          text: { key: "common.error.offline" },
          retryable: true,
          freshBotProof: false,
          staleRevision: false,
          issues: [],
          requestId: null,
        },
      }),
      secCtx,
    ).model;
    expect(failed.security.renameAutosave.status._tag).toBe("Failed");
    expect(await renderText((send) => Account.view(failed, secCtx, send))).toContain(
      'data-testid="autosave-status"',
    );

    // Blur while Failed does not auto-retry; explicit Retry does
    const blurOnFailed = Account.update(
      failed,
      Account.Message.ClickedConfirmRenamePasskey(),
      secCtx,
    );
    expect(blurOnFailed.commands ?? []).toEqual([]);
    const retryOnFailed = Account.update(
      failed,
      Account.Message.ClickedRetryRenamePasskey(),
      secCtx,
    );
    expect(retryOnFailed.commands?.length).toBe(1);

    // Trailing edit while Saving flushes a follow-up rename on RenamedPasskey
    const trailing = Account.update(
      retryOnFailed.model,
      Account.Message.ChangedRenamePasskey({ value: "Work Mac Pro" }),
      secCtx,
    ).model;
    const trailingBlur = Account.update(
      trailing,
      Account.Message.ClickedConfirmRenamePasskey(),
      secCtx,
    ).model;
    const retrySeq =
      retryOnFailed.model.security.renameAutosave.status._tag === "Saving"
        ? retryOnFailed.model.security.renameAutosave.status.seq
        : -1;
    const afterFirstConfirm = Account.update(
      trailingBlur,
      Account.Message.RenamedPasskey({ id: "pk-1", name: "Work Mac", seq: retrySeq }),
      secCtx,
    );
    expect(afterFirstConfirm.model.security.renamingId).toBe("pk-1");
    expect(afterFirstConfirm.commands?.length).toBe(2);

    const cancelled = Account.update(failed, Account.Message.ClickedCancelRenamePasskey(), secCtx);
    expect(cancelled.model.security.renamingId).toBeNull();
    expect(cancelled.model.security.renameAutosave.status._tag).toBe("Clean");
    expect(cancelled.commands ?? []).toEqual([]);
  });

  test("revertSettings restores both enabled and digestMode on the matching (topic, channel) row", () => {
    const previous = {
      preferences: [
        {
          topic: "member.joined" as const,
          channel: "email" as const,
          enabled: false,
          mandatory: false,
          digestMode: "weekly" as const,
        },
        {
          topic: "document.paid" as const,
          channel: "webhook" as const,
          enabled: true,
          mandatory: false,
          digestMode: "instant" as const,
        },
      ],
      ...TIMING,
    };
    const mutated = {
      preferences: [
        {
          topic: "member.joined" as const,
          channel: "email" as const,
          enabled: true,
          mandatory: false,
          digestMode: "daily" as const,
        },
        {
          topic: "document.paid" as const,
          channel: "webhook" as const,
          enabled: false,
          mandatory: false,
          digestMode: "instant" as const,
        },
      ],
      ...TIMING,
    };
    const reverted = revertSettings({
      data: mutated,
      previous,
      payload: {
        preferences: [
          { topic: "member.joined", channel: "email", enabled: true, digestMode: "daily" },
          { topic: "document.paid", channel: "webhook", enabled: false },
        ],
      },
    });
    expect(reverted.preferences).toEqual(previous.preferences);
  });

  test("renders webhook channel column and manages Personal Webhooks CRUD, rotation, and deliveries", async () => {
    const route: Account.Route = { _tag: "Account", tab: "notifications" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Account.init(route, ctx);
    const seqOf = (r: Remote.Remote<unknown>) => (r._tag === "Idle" ? 0 : r.seq);

    const pId1 = PersonalWebhookId.make("0190a0a0-0000-7000-8000-000000000201");
    const pId2 = PersonalWebhookId.make("0190a0a0-0000-7000-8000-000000000202");
    const delId1 = WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000301");
    const delId2 = WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000302");

    const existing: PersonalWebhookView = {
      id: pId1,
      name: "My Slack Bridge",
      url: "https://personal.example.com/hook",
      workspaceFilterIds: null,
      topics: ["document.paid"],
      enabled: true,
      previousSecretExpiresAt: null,
      lastDeliveredAt: null,
      lastError: null,
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    };

    const withPrefs = Account.update(
      started.model,
      Account.Message.GotNotificationPrefs({
        seq: seqOf(started.model.notifications),
        data: { preferences: [], ...TIMING },
      }),
      ctx,
    ).model;
    const loaded = Account.update(
      withPrefs,
      Account.Message.PersonalWebhooks({
        message: Account.PersonalWebhooksMessage.GotList({
          seq: seqOf(started.model.personalWebhooks.list),
          data: { webhooks: [existing] },
        }),
      }),
      ctx,
    ).model;

    const loadedHtml = await renderText((send) => Account.view(loaded, ctx, send));
    expect(loadedHtml).toContain('id="kb-notif-document.paid-webhook"');
    expect(loadedHtml).toContain("Operational and security alerts");
    expect(loadedHtml).toContain("Business activity (opt-in)");
    expect(loadedHtml).toContain("Personal webhooks");
    expect(loadedHtml).toContain("My Slack Bridge");
    expect(loadedHtml).toContain("All workspaces");

    // Toggling a webhook notification preference works and emits a PATCH
    const webhookToggle = Account.update(
      loaded,
      Account.Message.ToggledNotificationPref({
        topic: "document.paid",
        channel: "webhook",
        enabled: true,
      }),
      ctx,
    );
    expect(Arr.map(webhookToggle.commands ?? [], operationName)).toEqual([
      "Account.SaveNotificationPref",
    ]);

    const sendPw = (model: Account.Model, message: Account.PersonalWebhooksMessage) =>
      Account.update(model, Account.Message.PersonalWebhooks({ message }), ctx);

    // Create flow with workspace subset validation
    let m = sendPw(loaded, Account.PersonalWebhooksMessage.ClickedToggleCreate()).model;
    m = sendPw(m, Account.PersonalWebhooksMessage.ChangedName({ value: "Finance Bot" })).model;
    m = sendPw(
      m,
      Account.PersonalWebhooksMessage.ChangedUrl({ value: "https://finance.example.com/wh" }),
    ).model;
    m = sendPw(m, Account.PersonalWebhooksMessage.SelectedCustomWorkspaces()).model;

    const missingWs = sendPw(m, Account.PersonalWebhooksMessage.ClickedSubmitDraft());
    expect(missingWs.commands ?? []).toEqual([]);
    expect(await renderText((send) => Account.view(missingWs.model, ctx, send))).toContain(
      "Choose at least one workspace",
    );

    m = sendPw(
      missingWs.model,
      Account.PersonalWebhooksMessage.ToggledDraftWorkspace({ workspaceId: DEMO_WORKSPACE.id }),
    ).model;
    const creating = sendPw(m, Account.PersonalWebhooksMessage.ClickedSubmitDraft());
    expect(Arr.map(creating.commands ?? [], operationName)).toEqual([
      "Account.CreatePersonalWebhook",
    ]);

    const createdView: PersonalWebhookView = {
      ...existing,
      id: pId2,
      name: "Finance Bot",
      url: "https://finance.example.com/wh",
      workspaceFilterIds: [DEMO_WORKSPACE.id],
    };
    const delivery: WebhookDeliveryView = {
      id: delId1,
      eventId: "pevt_1",
      topic: "document.paid",
      status: "failed",
      httpStatus: 502,
      attempt: 1,
      durationMs: 130,
      error: "Bad Gateway",
      redeliveredFromId: null,
      deliveredAt: null,
      createdAt: "2026-12-02T10:00:00Z",
    };
    const redelivered: WebhookDeliveryView = {
      ...delivery,
      id: delId2,
      status: "delivered",
      httpStatus: 200,
      durationMs: 55,
      error: null,
      redeliveredFromId: delId1,
      deliveredAt: "2026-12-02T10:01:00Z",
      createdAt: "2026-12-02T10:01:00Z",
    };

    const expiresAt = "2026-12-19T12:00:00Z";
    const wire = mockWire((request) => {
      const path = new URL(request.url).pathname;
      if (request.method === "POST" && path === "/api/v1/notifications/webhooks") {
        return Response.json({ webhook: createdView, secret: "whsec_personal_once" });
      }
      if (request.method === "PATCH") {
        return Response.json({ ...createdView, enabled: false });
      }
      if (Str.endsWith("/test")(path)) {
        return Response.json({ delivered: true, status: 200, error: null });
      }
      if (Str.endsWith("/rotate-secret")(path)) {
        return Response.json({
          webhook: { ...existing, previousSecretExpiresAt: expiresAt },
          secret: "whsec_personal_rot",
          previousSecretExpiresAt: expiresAt,
        });
      }
      if (Str.endsWith("/expire-previous-secret")(path)) {
        return Response.json({ ...existing, previousSecretExpiresAt: null });
      }
      if (Str.endsWith("/redeliver")(path)) {
        return Response.json({ delivery: redelivered });
      }
      if (Str.endsWith("/deliveries")(path)) {
        return Response.json({ items: [delivery], nextCursor: null });
      }
      if (request.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected request: ${request.method} ${path}`);
    });
    try {
      const createdReply = await runCommand(creating.commands, "CreatePersonalWebhook");
      const created = Account.update(creating.model, createdReply, ctx).model;
      expect(created.personalWebhooks.secret).toBe("whsec_personal_once");
      expect(Remote.dataOf(created.personalWebhooks.list)?.webhooks.length).toBe(2);
      const secretHtml = await renderText((send) => Account.view(created, ctx, send));
      expect(secretHtml).toContain("whsec_personal_once");
      expect(secretHtml).toContain("data-feedback-private");
      expect(secretHtml).toContain("1 workspace");

      const dismissed = sendPw(
        created,
        Account.PersonalWebhooksMessage.ClickedDismissSecret(),
      ).model;
      expect(dismissed.personalWebhooks.secret).toBeNull();

      // Toggle enabled
      const toggling = sendPw(
        dismissed,
        Account.PersonalWebhooksMessage.ToggledEnabled({ id: pId2, enabled: false }),
      );
      const toggled = Account.update(
        toggling.model,
        await runCommand(toggling.commands, "UpdatePersonalWebhook"),
        ctx,
      ).model;
      expect(Remote.dataOf(toggled.personalWebhooks.list)?.webhooks[1]?.enabled).toBe(false);

      // Test
      const testing = sendPw(toggled, Account.PersonalWebhooksMessage.ClickedTest({ id: pId1 }));
      const tested = Account.update(
        testing.model,
        await runCommand(testing.commands, "TestPersonalWebhook"),
        ctx,
      ).model;
      expect(await renderText((send) => Account.view(tested, ctx, send))).toContain(
        "Test event delivered (HTTP 200).",
      );

      // Rotate + Expire previous
      const askRot = sendPw(
        tested,
        Account.PersonalWebhooksMessage.ClickedAskRotate({ id: pId1 }),
      ).model;
      const rotGrace = sendPw(
        askRot,
        Account.PersonalWebhooksMessage.ChangedRotateGrace({ seconds: 0 }),
      ).model;
      const rotating = sendPw(rotGrace, Account.PersonalWebhooksMessage.ClickedConfirmRotate());
      const rotated = Account.update(
        rotating.model,
        await runCommand(rotating.commands, "RotatePersonalWebhookSecret"),
        ctx,
      );
      expect(rotated.model.personalWebhooks.secret).toBe("whsec_personal_rot");
      expect(await renderText((send) => Account.view(rotated.model, ctx, send))).toContain(
        "Rotating",
      );
      expect(rotated.model.personalWebhooks.secretCopied).toBe(false);
      const copied = sendPw(
        rotated.model,
        Account.PersonalWebhooksMessage.CopiedSecret({ copied: true }),
      );
      expect(copied.model.personalWebhooks.secretCopied).toBe(true);
      expect(copied.outMessage).toBeDefined();
      expect(await renderText((send) => Account.view(copied.model, ctx, send))).toContain(
        'data-testid="webhook-secret-copied"',
      );
      const dismissedSecret = sendPw(
        copied.model,
        Account.PersonalWebhooksMessage.ClickedDismissSecret(),
      ).model;
      expect(dismissedSecret.personalWebhooks.secretCopied).toBe(false);

      const askExpire = sendPw(
        rotated.model,
        Account.PersonalWebhooksMessage.ClickedAskExpirePrevious({ id: pId1 }),
      ).model;
      const expiring = sendPw(
        askExpire,
        Account.PersonalWebhooksMessage.ClickedConfirmExpirePrevious(),
      );
      const expired = Account.update(
        expiring.model,
        await runCommand(expiring.commands, "ExpirePersonalWebhookPreviousSecret"),
        ctx,
      ).model;
      expect(
        Remote.dataOf(expired.personalWebhooks.list)?.webhooks[0]?.previousSecretExpiresAt,
      ).toBeNull();

      // Deliveries + Redeliver
      const openedDel = sendPw(
        expired,
        Account.PersonalWebhooksMessage.ClickedToggleDeliveries({ id: pId1 }),
      );
      const loadedDel = Account.update(
        openedDel.model,
        await runCommand(openedDel.commands, "ListPersonalWebhookDeliveries"),
        ctx,
      ).model;
      const delHtml = await renderText((send) => Account.view(loadedDel, ctx, send));
      expect(delHtml).toContain("Last 90 days");
      expect(delHtml).toContain("HTTP 502");

      const redelivering = sendPw(
        loadedDel,
        Account.PersonalWebhooksMessage.ClickedRedeliver({ webhookId: pId1, deliveryId: delId1 }),
      );
      const afterRedeliver = Account.update(
        redelivering.model,
        await runCommand(redelivering.commands, "RedeliverPersonalWebhookDelivery"),
        ctx,
      ).model;
      expect(afterRedeliver.personalWebhooks.deliveries[pId1]?.items[0]?.id).toBe(delId2);

      // Delete with confirmation
      const askDel = sendPw(
        afterRedeliver,
        Account.PersonalWebhooksMessage.ClickedAskDelete({ id: pId2 }),
      ).model;
      expect(await renderText((send) => Account.view(askDel, ctx, send))).toContain(
        "Delete personal webhook Finance Bot?",
      );
      const deleting = sendPw(askDel, Account.PersonalWebhooksMessage.ClickedConfirmDelete());
      const deleted = Account.update(
        deleting.model,
        await runCommand(deleting.commands, "DeletePersonalWebhook"),
        ctx,
      );
      expect(Remote.dataOf(deleted.model.personalWebhooks.list)?.webhooks.length).toBe(1);
      expect(deleted.outMessage).toBeDefined();
    } finally {
      wire.mockRestore();
    }
  });

  test("maps SESSION_NOT_FRESH and passwordless delete-user SESSION_EXPIRED to re-auth banner with sign-in link", async () => {
    const fetch = mockFetch((input) => {
      const path = new URL(String(input)).pathname;
      if (
        path === "/api/auth/unlink-account" ||
        path === "/api/auth/passkey/generate-register-options"
      ) {
        return Response.json(
          { code: "SESSION_NOT_FRESH", message: "Session is not fresh" },
          { status: 403 },
        );
      }
      if (path === "/api/auth/delete-user") {
        return Response.json(
          { code: "SESSION_EXPIRED", message: "Session expired" },
          { status: 400 },
        );
      }
      return Response.json({});
    });

    try {
      // Unlink OAuth account -> 403 SESSION_NOT_FRESH -> actionFailure with sign-in action
      const secRoute: Account.Route = { _tag: "Account", tab: "security" };
      const secCtx = ctxFor({ route: secRoute, locale: "en" });
      const baseSec = Account.init(secRoute, secCtx).model;
      const withAccounts = Account.update(
        Account.update(
          baseSec,
          Account.Message.GotOAuthConfig({ providers: ["google"], callbackError: null }),
          secCtx,
        ).model,
        Account.Message.GotAccounts({
          seq: 1,
          hasPassword: true,
          oauthAccounts: [{ provider: "google", id: "acc-1" }],
        }),
        secCtx,
      ).model;
      const unlinking = Account.update(
        withAccounts,
        Account.Message.ClickedUnlinkOAuth({ provider: "google" }),
        secCtx,
      );
      const unlinkResult = await runCommand(unlinking.commands, "UnlinkOAuth");
      expect(unlinkResult).toEqual(
        Account.Message.FinishedOAuthUnlink({
          provider: "google",
          error: "reauthenticationRequired",
        }),
      );
      const afterUnlink = Account.update(unlinking.model, unlinkResult, secCtx).model;
      expect(afterUnlink.actionFailure?.text.key).toBe(
        "error.unauthorized.reauthentication_required",
      );
      expect(afterUnlink.security.oauthError).toBeNull();
      const secHtml = await renderText((send) => Account.view(afterUnlink, secCtx, send));
      expect(secHtml).toContain("For your security, please sign in again.");
      expect(secHtml).toContain('href="/sign-in?returnTo=%2Faccount%2Fsecurity"');

      // Add passkey (with query string ?name=...) -> 403 SESSION_NOT_FRESH -> re-auth banner
      const previousConstructor = Object.getOwnPropertyDescriptor(
        globalThis,
        "PublicKeyCredential",
      );
      const previousCredentials = Object.getOwnPropertyDescriptor(navigator, "credentials");
      Object.defineProperty(globalThis, "PublicKeyCredential", {
        configurable: true,
        value: class PublicKeyCredentialFixture {},
      });
      Object.defineProperty(navigator, "credentials", {
        configurable: true,
        value: { create: () => Promise.resolve(null) },
      });
      try {
        const named = Account.update(
          baseSec,
          Account.Message.ChangedNewPasskeyName({ value: "Pixel 9" }),
          secCtx,
        ).model;
        const addingPasskey = Account.update(named, Account.Message.ClickedAddPasskey(), secCtx);
        const passkeyResult = await runCommand(addingPasskey.commands, "AddPasskey");
        const afterPasskey = Account.update(addingPasskey.model, passkeyResult, secCtx).model;
        expect(afterPasskey.actionFailure?.text.key).toBe(
          "error.unauthorized.reauthentication_required",
        );
      } finally {
        if (previousConstructor === undefined) {
          Reflect.deleteProperty(globalThis, "PublicKeyCredential");
        } else {
          Object.defineProperty(globalThis, "PublicKeyCredential", previousConstructor);
        }
        if (previousCredentials === undefined) {
          Reflect.deleteProperty(navigator, "credentials");
        } else {
          Object.defineProperty(navigator, "credentials", previousCredentials);
        }
      }

      // Delete account without password -> 400 SESSION_EXPIRED -> actionFailure with sign-in action
      const dangerRoute: Account.Route = { _tag: "Account", tab: "danger" };
      const dangerCtx = ctxFor({ route: dangerRoute, locale: "en" });
      const baseDanger = Account.init(dangerRoute, dangerCtx).model;
      const confirmed = Account.update(
        baseDanger,
        Account.Message.ChangedDeleteConfirm({ value: DEMO_USER.email }),
        dangerCtx,
      ).model;
      const deleting = Account.update(confirmed, Account.Message.ClickedDeleteAccount(), dangerCtx);
      const deleteResult = await runCommand(deleting.commands, "DeleteAccount");
      const afterDelete = Account.update(deleting.model, deleteResult, dangerCtx).model;
      expect(afterDelete.actionFailure?.text.key).toBe(
        "error.unauthorized.reauthentication_required",
      );
      const dangerHtml = await renderText((send) => Account.view(afterDelete, dangerCtx, send));
      expect(dangerHtml).toContain("For your security, please sign in again.");
      expect(dangerHtml).toContain('href="/sign-in?returnTo=%2Faccount%2Fdanger"');
    } finally {
      fetch.mockRestore();
    }
  });
});
