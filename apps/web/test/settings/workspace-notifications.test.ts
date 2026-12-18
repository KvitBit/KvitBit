import { describe, expect, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import type { WebhookDeliveryView, WebhookView } from "@kvitbit/api-contract";
import { WebhookDeliveryId, WebhookId } from "@kvitbit/domain/contract";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import type { Intent, IntentKind, LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type PageCommand, RunApi } from "../../src/app/commands";
import * as Remote from "../../src/app/remote";
import * as Settings from "../../src/page/settings/settings";
import type { Markup } from "../../src/ui/html";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";
import { testRunApi } from "../support/local-store";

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
  previousSecretExpiresAt: null,
  lastDeliveredAt: null,
  lastError: null,
  createdAt: "2026-11-30T10:00:00Z",
};

const deliveryOne: WebhookDeliveryView = {
  id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000101"),
  eventId: "evt_1",
  topic: "document.paid",
  status: "failed",
  httpStatus: 500,
  attempt: 2,
  durationMs: 245,
  error: "HTTP 500",
  redeliveredFromId: null,
  deliveredAt: null,
  createdAt: "2026-12-01T10:00:00Z",
};

const deliveryTwo: WebhookDeliveryView = {
  id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000102"),
  eventId: "evt_2",
  topic: "member.joined",
  status: "delivered",
  httpStatus: 200,
  attempt: 1,
  durationMs: 80,
  error: null,
  redeliveredFromId: null,
  deliveredAt: "2026-12-01T09:00:00Z",
  createdAt: "2026-12-01T09:00:00Z",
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
    expect(html).toContain("Webhook");
    expect(html).toContain("Operational and security alerts");
    expect(html).toContain("Business activity (opt-in)");
    expect(html).toContain('class="kb-notif-matrix');
    expect(html).toContain('data-cols="3"');
    expect(html).toContain('scope="rowgroup"');
    expect(Str.split("<tbody")(html).length - 1).toBe(2);
    expect(Str.split("<thead")(html).length - 1).toBe(1);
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
      expect(Remote.dataOf(toggling.model.webhooks)?.webhooks[0]?.enabled).toBe(false);
      expect(toggling.model.webhooksForm.busyId).toBeNull();
      const togglingHtml = await renderText((send) => Settings.view(toggling.model, ctx, send));
      expect(togglingHtml).not.toMatch(
        new RegExp(`id="kb-webhook-enabled-${hookId}"[^>]*disabled`),
      );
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
      const busy = Settings.update(
        testing.model,
        Settings.Message.ClickedTestWebhook({ id: hookId }),
        ctx,
      );
      expect(busy.commands ?? []).toEqual([]);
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

  test("an owner rotates a webhook signing secret with grace window and can expire previous secret early", async () => {
    const { ctx, model } = loadedFor("owner");
    const asking = Settings.update(
      model,
      Settings.Message.ClickedAskRotateWebhook({ id: hookId }),
      ctx,
    ).model;
    expect(asking.webhooksForm.rotatingId).toBe(hookId);
    expect(asking.webhooksForm.rotateGraceSeconds).toBe(86_400);
    expect(await renderText((send) => Settings.view(asking, ctx, send))).toContain(
      "Rotate signing secret",
    );

    const chosen = Settings.update(
      asking,
      Settings.Message.ChangedRotateWebhookGrace({ seconds: 3_600 }),
      ctx,
    ).model;
    const rotating = Settings.update(chosen, Settings.Message.ClickedConfirmRotateWebhook(), ctx);
    expect(Arr.map(rotating.commands ?? [], operationName)).toEqual([
      "Settings.RotateWebhookSecret",
    ]);

    const expiresAt = "2026-12-19T12:00:00Z";
    const rotatedHook: WebhookView = { ...hook, previousSecretExpiresAt: expiresAt };
    const seenPaths: Array<{ path: string; body: unknown }> = [];
    const fetch = mockWire(async (request) => {
      const path = new URL(request.url).pathname;
      const body =
        request.method === "POST" && request.headers.get("content-type") !== null
          ? await request.json()
          : null;
      seenPaths.push({ path, body });
      if (Str.endsWith("/rotate-secret")(path)) {
        return Response.json({
          webhook: rotatedHook,
          secret: "whsec_rotated_secret",
          previousSecretExpiresAt: expiresAt,
        });
      }
      return Response.json({ ...hook, previousSecretExpiresAt: null });
    });
    try {
      const reply = await run(commandNamed(rotating.commands, "RotateWebhookSecret"));
      expect(reply._tag).toBe("RotatedWebhookSecret");
      const rotated = Settings.update(rotating.model, reply, ctx);
      expect(rotated.model.webhooksForm.secret).toBe("whsec_rotated_secret");
      expect(rotated.model.webhooksForm.rotatingId).toBeNull();
      expect(rotated.outMessage).toBeDefined();

      const rotatedHtml = await renderText((send) => Settings.view(rotated.model, ctx, send));
      expect(rotatedHtml).toContain("whsec_rotated_secret");
      expect(rotatedHtml).toContain("data-feedback-private");
      expect(rotatedHtml).toContain("Rotating");
      expect(rotatedHtml).toContain("Expire previous secret now");

      const askExpire = Settings.update(
        rotated.model,
        Settings.Message.ClickedAskExpireWebhookPrevious({ id: hookId }),
        ctx,
      ).model;
      expect(await renderText((send) => Settings.view(askExpire, ctx, send))).toContain(
        "Expire the previous signing secret for Ops immediately?",
      );
      const expiring = Settings.update(
        askExpire,
        Settings.Message.ClickedConfirmExpireWebhookPrevious(),
        ctx,
      );
      const expiredReply = await run(
        commandNamed(expiring.commands, "ExpireWebhookPreviousSecret"),
      );
      expect(expiredReply._tag).toBe("ExpiredWebhookPreviousSecret");
      const expired = Settings.update(expiring.model, expiredReply, ctx).model;
      expect(Remote.dataOf(expired.webhooks)?.webhooks[0]?.previousSecretExpiresAt).toBeNull();
      expect(seenPaths[0]?.body).toEqual({ gracePeriodSeconds: 3_600 });
    } finally {
      fetch.mockRestore();
    }
  });

  test("an owner views paginated webhook deliveries and manually redelivers a failed attempt", async () => {
    const { ctx, model } = loadedFor("owner");
    const redelivered: WebhookDeliveryView = {
      ...deliveryOne,
      id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000103"),
      status: "delivered",
      httpStatus: 200,
      attempt: 1,
      durationMs: 42,
      error: null,
      redeliveredFromId: deliveryOne.id,
      deliveredAt: "2026-12-01T10:05:00Z",
      createdAt: "2026-12-01T10:05:00Z",
    };
    const requests: Array<string> = [];
    const fetch = mockWire((request) => {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}${url.search}`);
      if (Str.endsWith("/redeliver")(url.pathname)) {
        return Response.json({ delivery: redelivered });
      }
      if (url.searchParams.get("cursor") === "cur_2") {
        return Response.json({ items: [deliveryTwo], nextCursor: null });
      }
      return Response.json({ items: [deliveryOne], nextCursor: "cur_2" });
    });
    try {
      const opened = Settings.update(
        model,
        Settings.Message.ClickedToggleWebhookDeliveries({ id: hookId }),
        ctx,
      );
      expect(Arr.map(opened.commands ?? [], operationName)).toEqual([
        "Settings.ListWebhookDeliveries",
      ]);
      const page1 = Settings.update(
        opened.model,
        await run(commandNamed(opened.commands, "ListWebhookDeliveries")),
        ctx,
      ).model;
      const html1 = await renderText((send) => Settings.view(page1, ctx, send));
      expect(html1).toContain("Delivery log");
      expect(html1).toContain("Last 30 days");
      expect(html1).toContain("Paid documents");
      expect(html1).toContain("HTTP 500");
      expect(html1).toContain("245 ms");
      expect(html1).toContain("Load more");
      expect(html1).toContain("Redeliver");

      const more = Settings.update(
        page1,
        Settings.Message.ClickedLoadMoreWebhookDeliveries({ id: hookId }),
        ctx,
      );
      const page2 = Settings.update(
        more.model,
        await run(commandNamed(more.commands, "ListWebhookDeliveries")),
        ctx,
      ).model;
      expect(page2.webhooksForm.deliveries[hookId]?.items.length).toBe(2);
      expect(page2.webhooksForm.deliveries[hookId]?.nextCursor).toBeNull();

      const retrying = Settings.update(
        page2,
        Settings.Message.ClickedRedeliverWebhook({ webhookId: hookId, deliveryId: deliveryOne.id }),
        ctx,
      );
      const redeliverReply = await run(commandNamed(retrying.commands, "RedeliverWebhookDelivery"));
      expect(redeliverReply._tag).toBe("RedeliveredWebhook");
      const afterRedeliver = Settings.update(retrying.model, redeliverReply, ctx);
      expect(afterRedeliver.model.webhooksForm.deliveries[hookId]?.items[0]?.id).toBe(
        redelivered.id,
      );
      expect(afterRedeliver.outMessage).toBeDefined();
      expect(await renderText((send) => Settings.view(afterRedeliver.model, ctx, send))).toContain(
        "Redelivered",
      );

      const collapsed = Settings.update(
        afterRedeliver.model,
        Settings.Message.ClickedToggleWebhookDeliveries({ id: hookId }),
        ctx,
      );
      expect(collapsed.commands ?? []).toEqual([]);
      expect(await renderText((send) => Settings.view(collapsed.model, ctx, send))).not.toContain(
        'data-testid="webhook-deliveries"',
      );
      expect(requests.length).toBe(3);
    } finally {
      fetch.mockRestore();
    }
  });

  test("copying a webhook secret shows the checkmark only after a successful copy and resets on dismiss", async () => {
    const { ctx, model } = loadedFor("owner");
    const withSecret = Settings.update(
      model,
      Settings.Message.CreatedWebhook({ created: { webhook: hook, secret: "whsec_live_123" } }),
      ctx,
    ).model;
    expect(withSecret.webhooksForm.secretCopied).toBe(false);
    expect(await renderText((send) => Settings.view(withSecret, ctx, send))).not.toContain(
      'data-testid="webhook-secret-copied"',
    );

    const failedCopy = Settings.update(
      withSecret,
      Settings.Message.CopiedWebhookSecret({ copied: false }),
      ctx,
    );
    expect(failedCopy.model.webhooksForm.secretCopied).toBe(false);
    expect(failedCopy.outMessage).toBeUndefined();

    const copied = Settings.update(
      withSecret,
      Settings.Message.CopiedWebhookSecret({ copied: true }),
      ctx,
    );
    expect(copied.model.webhooksForm.secretCopied).toBe(true);
    expect(copied.outMessage).toBeDefined();
    expect(await renderText((send) => Settings.view(copied.model, ctx, send))).toContain(
      'data-testid="webhook-secret-copied"',
    );

    const dismissed = Settings.update(
      copied.model,
      Settings.Message.ClickedDismissWebhookSecret(),
      ctx,
    ).model;
    expect(dismissed.webhooksForm.secret).toBeNull();
    expect(dismissed.webhooksForm.secretCopied).toBe(false);
  });

  test("hides the empty state while the webhook create form is open", async () => {
    const { ctx, model } = loadedFor("owner");
    const empty = Settings.update(
      model,
      Settings.Message.DeletedWebhook({ id: hookId }),
      ctx,
    ).model;
    expect(await renderText((send) => Settings.view(empty, ctx, send))).toContain(
      "No webhooks yet.",
    );
    const opened = Settings.update(empty, Settings.Message.ClickedToggleCreateWebhook(), ctx).model;
    expect(await renderText((send) => Settings.view(opened, ctx, send))).not.toContain(
      "No webhooks yet.",
    );
  });

  test("optimistically toggles and resets overrides, rolls back only the failed cell, and keeps optimistic state when queued", async () => {
    const { ctx, model } = loadedFor("member");
    const queuedIntent = (kind: IntentKind, id: string): Intent => ({
      id,
      kind,
      scope: { _tag: "Workspace", userId: "user-1", workspaceId: DEMO_WORKSPACE.id },
      aggregate: `workspace:${DEMO_WORKSPACE.id}:notifications`,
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
    const runQueued = (command: PageCommand<Settings.Message> | undefined) => {
      if (command?._tag !== "Effect") throw new Error("Expected Effect command");
      return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi({ store }))));
    };

    // Optimistic toggle updates model.overrides immediately
    const toggled = Settings.update(
      model,
      Settings.Message.ToggledOverride({
        topic: "export.failed",
        channel: "in_app",
        enabled: false,
      }),
      ctx,
    );
    expect(
      Arr.findFirst(
        Remote.dataOf(toggled.model.overrides)?.preferences ?? [],
        (p) => p.topic === "export.failed" && p.channel === "in_app",
      ).pipe(Option.map((p) => ({ enabled: p.enabled, inherited: p.inherited }))),
    ).toEqual(Option.some({ enabled: false, inherited: false }));

    // Sibling reset while first toggle is in flight also applies optimistically
    const reset = Settings.update(
      toggled.model,
      Settings.Message.ClickedResetOverride({ topic: "member.joined", channel: "email" }),
      ctx,
    );
    expect(
      Arr.findFirst(
        Remote.dataOf(reset.model.overrides)?.preferences ?? [],
        (p) => p.topic === "member.joined" && p.channel === "email",
      ),
    ).toEqual(Option.none());

    // Failure of the first toggle reverts ONLY export.failed/in_app, preserving the sibling reset
    const failFetch = mockWire(() => new Response("down", { status: 503 }));
    try {
      const failReply = await run(commandNamed(toggled.commands, "SaveOverrides"));
      expect(failReply._tag).toBe("FailedSaveOverrides");
      const rolledBack = Settings.update(reset.model, failReply, ctx).model;
      expect(rolledBack.actionFailure).not.toBeNull();
      expect(
        Arr.findFirst(
          Remote.dataOf(rolledBack.overrides)?.preferences ?? [],
          (p) => p.topic === "export.failed" && p.channel === "in_app",
        ),
      ).toEqual(Option.none());
      expect(
        Arr.findFirst(
          Remote.dataOf(rolledBack.overrides)?.preferences ?? [],
          (p) => p.topic === "member.joined" && p.channel === "email",
        ),
      ).toEqual(Option.none());

      // Failure of the reset restores member.joined/email back to its prior custom override
      const resetFailReply = await run(commandNamed(reset.commands, "SaveOverrides"));
      expect(resetFailReply._tag).toBe("FailedSaveOverrides");
      const resetRestored = Settings.update(rolledBack, resetFailReply, ctx).model;
      expect(
        Arr.findFirst(
          Remote.dataOf(resetRestored.overrides)?.preferences ?? [],
          (p) => p.topic === "member.joined" && p.channel === "email",
        ).pipe(Option.map((p) => ({ enabled: p.enabled, inherited: p.inherited }))),
      ).toEqual(Option.some({ enabled: false, inherited: false }));
    } finally {
      failFetch.mockRestore();
    }

    // Queued offline write keeps optimistic override state without rollback or error
    const queuedReply = await runQueued(commandNamed(toggled.commands, "SaveOverrides"));
    expect(queuedReply._tag).toBe("QueuedOverrides");
    const afterQueued = Settings.update(toggled.model, queuedReply, ctx).model;
    expect(afterQueued.actionFailure).toBeNull();
    expect(
      Arr.findFirst(
        Remote.dataOf(afterQueued.overrides)?.preferences ?? [],
        (p) => p.topic === "export.failed" && p.channel === "in_app",
      ).pipe(Option.map((p) => ({ enabled: p.enabled, inherited: p.inherited }))),
    ).toEqual(Option.some({ enabled: false, inherited: false }));
    expect(recorded[0]?.kind).toBe("workspaceNotifications.updatePreferences");
  });

  test("optimistically toggles webhook enabled without locking checkboxes, rolls back on failure, and keeps optimistic state when queued", async () => {
    const { ctx, model } = loadedFor("owner");
    const queuedIntent = (kind: IntentKind, id: string): Intent => ({
      id,
      kind,
      scope: { _tag: "Workspace", userId: "user-1", workspaceId: DEMO_WORKSPACE.id },
      aggregate: `webhook:${hookId}`,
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
    const runQueued = (command: PageCommand<Settings.Message> | undefined) => {
      if (command?._tag !== "Effect") throw new Error("Expected Effect command");
      return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi({ store }))));
    };

    const toggling = Settings.update(
      model,
      Settings.Message.ToggledWebhookEnabled({ id: hookId, enabled: false }),
      ctx,
    );
    expect(Remote.dataOf(toggling.model.webhooks)?.webhooks[0]?.enabled).toBe(false);
    expect(toggling.model.webhooksForm.busyId).toBeNull();

    // Queued offline keeps optimistic disabled state with no failure
    const queuedReply = await runQueued(commandNamed(toggling.commands, "UpdateWebhook"));
    expect(queuedReply._tag).toBe("QueuedWebhookToggle");
    const afterQueued = Settings.update(toggling.model, queuedReply, ctx).model;
    expect(afterQueued.actionFailure).toBeNull();
    expect(Remote.dataOf(afterQueued.webhooks)?.webhooks[0]?.enabled).toBe(false);
    expect(recorded[0]).toEqual({
      kind: "workspaceWebhooks.updateWebhook",
      input: {
        workspaceId: DEMO_WORKSPACE.id,
        webhookId: hookId,
        payload: { enabled: false },
      },
    });

    // Failure reverts only that webhook's enabled flag and reports actionFailure
    const failFetch = mockWire(() => new Response("down", { status: 503 }));
    try {
      const failReply = await run(commandNamed(toggling.commands, "UpdateWebhook"));
      expect(failReply._tag).toBe("FailedWebhookToggle");
      const reverted = Settings.update(toggling.model, failReply, ctx).model;
      expect(Remote.dataOf(reverted.webhooks)?.webhooks[0]?.enabled).toBe(true);
      expect(reverted.actionFailure).not.toBeNull();

      // Rapid second toggle supersedes the first: a stale failure or confirmation from the first
      // toggle cannot clobber the newer local enabled state.
      const reEnabled = Settings.update(
        toggling.model,
        Settings.Message.ToggledWebhookEnabled({ id: hookId, enabled: true }),
        ctx,
      );
      expect(Remote.dataOf(reEnabled.model.webhooks)?.webhooks[0]?.enabled).toBe(true);
      const afterStaleFail = Settings.update(reEnabled.model, failReply, ctx).model;
      expect(Remote.dataOf(afterStaleFail.webhooks)?.webhooks[0]?.enabled).toBe(true);
      const firstHook = Remote.dataOf(model.webhooks)?.webhooks[0];
      expect(firstHook).toBeDefined();
      if (firstHook === undefined) return;
      const staleOk = Settings.Message.UpdatedWebhook({
        webhook: { ...firstHook, enabled: false },
        seq: 1,
      });
      const afterStaleOk = Settings.update(reEnabled.model, staleOk, ctx).model;
      expect(Remote.dataOf(afterStaleOk.webhooks)?.webhooks[0]?.enabled).toBe(true);
    } finally {
      failFetch.mockRestore();
    }
  });
});
