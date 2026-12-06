import { describe, expect, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import type { WebhookView } from "@kvitbit/api-contract";
import { WebhookId } from "@kvitbit/domain/contract";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type PageCommand, RunApi } from "../../src/app/commands";
import * as Remote from "../../src/app/remote";
import * as Settings from "../../src/page/settings/settings";
import type { Markup } from "../../src/ui/html";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";

const renderText = async (view: (send: Send<Settings.Message>) => Markup): Promise<string> => {
  const fixture = Html.component({
    name: "WorkspaceNotificationsFixture",
    model: Schema.Null,
    message: Settings.Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, view(createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const isNamedOperation = Schema.is(Schema.Struct({ name: Schema.String }));

const operationName = (command: PageCommand<Settings.Message>) =>
  command._tag === "Effect" && command.name === RunApi.key && isNamedOperation(command.args)
    ? command.args.name
    : command.name;

const commandNamed = (
  commands: ReadonlyArray<PageCommand<Settings.Message>> | undefined,
  name: string,
) =>
  Option.getOrUndefined(
    Arr.findFirst(commands ?? [], (c) => operationName(c) === `Settings.${name}`),
  );

const route: Settings.Route = { _tag: "Settings", ws: WS, section: "notifications" };
const seqOf = (r: Remote.Remote<unknown>) => (r._tag === "Idle" ? 0 : r.seq);

const hookId = WebhookId.make("0190a0a0-0000-7000-8000-0000000000a1");
const hook: WebhookView = {
  id: hookId,
  name: "Ops",
  url: "https://hooks.example.com/kvitbit",
  topics: ["member.joined"],
  enabled: true,
  lastDeliveredAt: null,
  lastError: null,
  createdAt: "2026-11-30T10:00:00Z",
};

const overrides = {
  preferences: [
    {
      topic: "member.joined",
      channel: "email",
      enabled: false,
      digestMode: "instant",
      mandatory: false,
      inherited: false,
    },
  ],
} as const;

const loadedFor = (role: "owner" | "member") => {
  const base = ctxFor({ route, locale: "en" });
  const ctx = { ...base, workspace: { ...DEMO_WORKSPACE, role } };
  const started = Settings.init(route, ctx);
  const withOverrides = Settings.update(
    started.model,
    Settings.Message.GotOverrides({ seq: seqOf(started.model.overrides), data: overrides }),
    ctx,
  ).model;
  const model = Settings.update(
    withOverrides,
    Settings.Message.GotWebhooks({
      seq: seqOf(started.model.webhooks),
      data: { webhooks: [hook] },
    }),
    ctx,
  ).model;
  return { ctx, started, model };
};

describe("Workspace Settings -> Notifications (ADR-0011)", () => {
  test("a member sees overrides with their source but no webhooks", async () => {
    const { ctx, started, model } = loadedFor("member");
    expect(Arr.map(started.commands ?? [], operationName)).toEqual(["Settings.LoadOverrides"]);
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain("Notifications in this workspace");
    expect(html).toContain("Custom for this workspace");
    expect(html).toContain("Account default");
    expect(html).toContain("Use account default");
    expect(html).not.toContain("Webhooks");
  });

  test("toggles and resets an override through the API", async () => {
    const { ctx, model } = loadedFor("member");
    const toggled = Settings.update(
      model,
      Settings.Message.ToggledOverride({
        topic: "export.failed",
        channel: "in_app",
        enabled: false,
      }),
      ctx,
    );
    expect(Arr.map(toggled.commands ?? [], operationName)).toEqual(["Settings.SaveOverrides"]);

    const inheritedReset = Settings.update(
      model,
      Settings.Message.ClickedResetOverride({ topic: "export.failed", channel: "email" }),
      ctx,
    );
    expect(inheritedReset.commands ?? []).toEqual([]);

    const bodies: Array<unknown> = [];
    const fetch = mockWire(async (request) => {
      bodies.push(await request.json());
      return Response.json({ preferences: [] });
    });
    try {
      const reset = Settings.update(
        model,
        Settings.Message.ClickedResetOverride({ topic: "member.joined", channel: "email" }),
        ctx,
      );
      const reply = await run(commandNamed(reset.commands, "SaveOverrides"));
      expect(bodies).toEqual([
        {
          preferences: [
            { topic: "member.joined", channel: "email", enabled: false, inherit: true },
          ],
        },
      ]);
      expect(reply._tag).toBe("SavedOverrides");
      const saved = Settings.update(reset.model, reply, ctx).model;
      expect(Remote.dataOf(saved.overrides)).toEqual({ preferences: [] });
    } finally {
      fetch.mockRestore();
    }
  });

  test("an owner creates a webhook and sees its secret once", async () => {
    const { ctx, started, model } = loadedFor("owner");
    expect(Arr.map(started.commands ?? [], operationName)).toEqual([
      "Settings.LoadOverrides",
      "Settings.LoadWebhooks",
    ]);
    expect(await renderText((send) => Settings.view(model, ctx, send))).toContain(
      "hooks.example.com",
    );

    const opened = Settings.update(model, Settings.Message.ClickedToggleCreateWebhook(), ctx).model;
    const invalid = Settings.update(opened, Settings.Message.ClickedCreateWebhook(), ctx);
    expect(invalid.commands ?? []).toEqual([]);
    expect(await renderText((send) => Settings.view(invalid.model, ctx, send))).toContain(
      "Enter an https:// URL.",
    );

    const named = Settings.update(
      invalid.model,
      Settings.Message.ChangedWebhookName({ value: "Billing" }),
      ctx,
    ).model;
    const filled = Settings.update(
      named,
      Settings.Message.ChangedWebhookUrl({ value: "https://example.com/hook" }),
      ctx,
    ).model;
    const creating = Settings.update(filled, Settings.Message.ClickedCreateWebhook(), ctx);
    expect(creating.model.webhooksForm.saving).toBe(true);

    const created = { ...hook, id: WebhookId.make("0190a0a0-0000-7000-8000-0000000000a2") };
    const fetch = mockWire(() => Response.json({ webhook: created, secret: "whsec_once" }));
    try {
      const reply = await run(commandNamed(creating.commands, "CreateWebhook"));
      const shown = Settings.update(creating.model, reply, ctx).model;
      expect(shown.webhooksForm.draft).toBeNull();
      expect(Remote.dataOf(shown.webhooks)?.webhooks.length).toBe(2);
      const html = await renderText((send) => Settings.view(shown, ctx, send));
      expect(html).toContain("whsec_once");
      expect(html).toContain("It will not be shown again.");
      expect(html).toContain("Copy secret");
      const copy = Settings.update(shown, Settings.Message.ClickedCopyWebhookSecret(), ctx);
      expect(Arr.map(copy.commands ?? [], operationName)).toEqual(["Settings.CopyWebhookSecret"]);
      const dismissed = Settings.update(shown, Settings.Message.ClickedDismissWebhookSecret(), ctx);
      expect(await renderText((send) => Settings.view(dismissed.model, ctx, send))).not.toContain(
        "whsec_once",
      );
    } finally {
      fetch.mockRestore();
    }
  });

  test("refreshes an incomplete webhook list after creation and preserves the secret", () => {
    const { ctx, started } = loadedFor("owner");
    const created = { ...hook, id: WebhookId.make("0190a0a0-0000-7000-8000-0000000000a2") };
    const pending = Settings.update(
      started.model,
      Settings.Message.CreatedWebhook({ created: { webhook: created, secret: "whsec_once" } }),
      ctx,
    );
    expect(Arr.map(pending.commands ?? [], operationName)).toEqual(["Settings.LoadWebhooks"]);
    expect(pending.model.webhooks).toEqual({ _tag: "Loading", seq: 2 });
    const stale = Settings.update(
      pending.model,
      Settings.Message.GotWebhooks({ seq: 1, data: { webhooks: [hook] } }),
      ctx,
    );
    expect(stale.model.webhooks).toBe(pending.model.webhooks);
    const loaded = Settings.update(
      stale.model,
      Settings.Message.GotWebhooks({ seq: 2, data: { webhooks: [hook, created] } }),
      ctx,
    ).model;
    expect(Remote.dataOf(loaded.webhooks)?.webhooks).toEqual([hook, created]);
    expect(loaded.webhooksForm.secret).toBe("whsec_once");
  });

  test("an owner toggles, tests and deletes a webhook after confirmation", async () => {
    const { ctx, model } = loadedFor("owner");
    const fetch = mockWire((request) => {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      if (request.method === "PATCH") return Response.json({ ...hook, enabled: false });
      return Response.json({ delivered: false, status: 500, error: "HTTP 500" });
    });
    try {
      const toggling = Settings.update(
        model,
        Settings.Message.ToggledWebhookEnabled({ id: hookId, enabled: false }),
        ctx,
      );
      const busy = Settings.update(
        toggling.model,
        Settings.Message.ClickedTestWebhook({ id: hookId }),
        ctx,
      );
      expect(busy.commands ?? []).toEqual([]);
      const toggled = Settings.update(
        toggling.model,
        await run(commandNamed(toggling.commands, "UpdateWebhook")),
        ctx,
      ).model;
      expect(Remote.dataOf(toggled.webhooks)?.webhooks[0]?.enabled).toBe(false);
      expect(toggled.webhooksForm.busyId).toBeNull();

      const testing = Settings.update(
        model,
        Settings.Message.ClickedTestWebhook({ id: hookId }),
        ctx,
      );
      const tested = Settings.update(
        testing.model,
        await run(commandNamed(testing.commands, "TestWebhook")),
        ctx,
      ).model;
      expect(await renderText((send) => Settings.view(tested, ctx, send))).toContain(
        "Test event failed: HTTP 500",
      );

      const asking = Settings.update(
        tested,
        Settings.Message.ClickedAskDeleteWebhook({ id: hookId }),
        ctx,
      ).model;
      expect(await renderText((send) => Settings.view(asking, ctx, send))).toContain(
        "Delete webhook Ops?",
      );
      const cancelled = Settings.update(asking, Settings.Message.ClickedCancelDeleteWebhook(), ctx);
      expect(cancelled.commands ?? []).toEqual([]);
      const confirming = Settings.update(
        asking,
        Settings.Message.ClickedConfirmDeleteWebhook(),
        ctx,
      );
      const deleted = Settings.update(
        confirming.model,
        await run(commandNamed(confirming.commands, "DeleteWebhook")),
        ctx,
      );
      expect(Remote.dataOf(deleted.model.webhooks)?.webhooks).toEqual([]);
      expect(deleted.outMessage).toBeDefined();
    } finally {
      fetch.mockRestore();
    }
  });

  test("a failed webhook action clears busy state and reports the failure", async () => {
    const { ctx, model } = loadedFor("owner");
    const fetch = mockWire(() => new Response("down", { status: 503 }));
    try {
      const testing = Settings.update(
        model,
        Settings.Message.ClickedTestWebhook({ id: hookId }),
        ctx,
      );
      const reply = await run(commandNamed(testing.commands, "TestWebhook"));
      expect(reply._tag).toBe("FailedWebhookAction");
      const failed = Settings.update(testing.model, reply, ctx).model;
      expect(failed.webhooksForm.busyId).toBeNull();
      expect(failed.actionFailure).not.toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });
});
