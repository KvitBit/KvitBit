import { describe, expect, test } from "bun:test";
import type { PersonalWebhookView, WebhookDeliveryView, WebhookView } from "@kvitbit/api-contract";
import {
  LOCALES,
  PersonalWebhookId,
  WebhookDeliveryId,
  WebhookId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { translate } from "../../src/i18n";
import {
  canManageWebhooks,
  DEFAULT_TIME_ZONE,
  DIGEST_MODES,
  digestModeLabel,
  digestPatch,
  digestRows,
  emptyPersonalWebhookDraft,
  emptyWebhookDraft,
  isPersonalWebhookDraftValid,
  isWebhookDraftValid,
  isWebhookRotating,
  overrideResetPatch,
  overrideRows,
  overrideTogglePatch,
  personalWebhookCreateBody,
  personalWebhookDraftErrors,
  personalWebhookDraftFromView,
  personalWebhookPatchBody,
  personalWebhookRows,
  personalWebhookScopeLabel,
  prependWebhookDelivery,
  quietHoursPatch,
  quietHoursSummary,
  setDigest,
  setPersonalDraftAllWorkspaces,
  supportedTimeZones,
  timeZoneOptions,
  toggleDraftTopic,
  togglePersonalDraftTopic,
  togglePersonalDraftWorkspace,
  upsertPersonalWebhook,
  upsertWebhook,
  WEBHOOK_ROTATE_GRACE_PRESETS,
  webhookCreateBody,
  webhookDeliveryRows,
  webhookDeliveryStatusLabel,
  webhookDraftErrors,
  webhookRotateBody,
  webhookRotationLabel,
  webhookRows,
  webhookTestText,
} from "../../src/view-models";

const byTopic = <T extends { readonly topic: string }>(rows: ReadonlyArray<T>, topic: string) =>
  Option.getOrUndefined(Arr.findFirst(rows, (r) => r.topic === topic));

const quiet = { enabled: false, start: "22:00", end: "07:00" };
const prefs = {
  preferences: [
    {
      topic: "member.joined" as const,
      channel: "email" as const,
      enabled: false,
      mandatory: false,
      digestMode: "weekly" as const,
    },
  ],
  timeZone: DEFAULT_TIME_ZONE,
  quietHours: quiet,
};

describe("digest", () => {
  test("rows default to instant and read the email row", () => {
    const rows = digestRows(prefs);
    expect(byTopic(rows, "member.joined")?.mode).toBe("weekly");
    expect(byTopic(rows, "export.failed")?.mode).toBe("instant");
    const next = setDigest({ rows, topic: "export.failed", mode: "daily" });
    expect(byTopic(next, "export.failed")?.mode).toBe("daily");
  });

  test("patch keeps the email toggle and uses topicDefaultEnabled for missing rows", () => {
    expect(digestPatch({ prefs, topic: "member.joined", mode: "off" })).toEqual({
      preferences: [
        { topic: "member.joined", channel: "email", enabled: false, digestMode: "off" },
      ],
    });
    expect(
      digestPatch({ prefs, topic: "export.failed", mode: "daily" }).preferences[0]?.enabled,
    ).toBe(true);
    expect(
      digestPatch({ prefs, topic: "document.issued", mode: "daily" }).preferences[0]?.enabled,
    ).toBe(false);
    expect(
      digestPatch({ prefs, topic: "contact.updated", mode: "weekly" }).preferences[0]?.enabled,
    ).toBe(false);
  });

  test("labels translate in every locale", () => {
    for (const mode of DIGEST_MODES)
      for (const locale of LOCALES)
        expect(translate(locale, digestModeLabel(mode))).not.toContain("account.");
  });
});

describe("time zone and quiet hours", () => {
  test("options are sorted, unique and include the saved zone", () => {
    expect(timeZoneOptions({ supported: ["UTC", "Europe/Prague"], current: "Asia/Tokyo" })).toEqual(
      ["Asia/Tokyo", "Europe/Prague", "UTC"],
    );
    expect(supportedTimeZones()).toContain("Europe/Prague");
  });

  test("quiet hours validate HH:MM", () => {
    expect(quietHoursPatch({ enabled: true, start: "22:00", end: "07:00" })).toEqual({
      ok: true,
      patch: { quietHours: { enabled: true, start: "22:00", end: "07:00" } },
    });
    expect(quietHoursPatch({ enabled: true, start: "24:00", end: "07:00" }).ok).toBe(false);
    expect(translate("en", quietHoursSummary({ ...quiet, enabled: true }))).toBe(
      "Quiet from 22:00 to 07:00",
    );
    expect(quietHoursSummary(quiet).key).toBe("account.notifications.quietHours.off");
  });
});

describe("workspace overrides", () => {
  const rows = overrideRows({
    prefs: {
      preferences: [
        {
          topic: "member.joined",
          channel: "email",
          enabled: false,
          digestMode: "daily",
          mandatory: false,
          inherited: false,
        },
        {
          topic: "document.delivery_failed",
          channel: "in_app",
          enabled: false,
          digestMode: "instant",
          mandatory: true,
          inherited: true,
        },
      ],
    },
    channels: ["email", "in_app"],
  });
  const joined = byTopic(rows, "member.joined");

  test("rows mark inherited and overridden cells and default business topics off", () => {
    expect(joined?.digestMode).toBe("daily");
    expect(joined?.cells[0]).toMatchObject({ enabled: false, inherited: false });
    expect(joined?.cells[0]?.source.key).toBe("workspace.notifications.overridden");
    expect(joined?.cells[1]).toMatchObject({ enabled: true, inherited: true });
    const locked = byTopic(rows, "document.delivery_failed")?.cells[1];
    expect(locked).toMatchObject({ enabled: true, locked: true });
    const paid = byTopic(rows, "document.paid");
    expect(paid?.cells[0]).toMatchObject({ enabled: false, inherited: true });
    expect(paid?.cells[1]).toMatchObject({ enabled: false, inherited: true });
  });

  test("toggle patches skip locked cells", () => {
    expect(
      overrideTogglePatch({ rows, topic: "member.joined", channel: "in_app", enabled: false }),
    ).toEqual(
      Option.some({ preferences: [{ topic: "member.joined", channel: "in_app", enabled: false }] }),
    );
    expect(
      overrideTogglePatch({
        rows,
        topic: "document.delivery_failed",
        channel: "in_app",
        enabled: false,
      }).pipe(Option.isNone),
    ).toBe(true);
  });

  test("reset only applies to overridden cells", () => {
    expect(overrideResetPatch({ rows, topic: "member.joined", channel: "email" })).toEqual(
      Option.some({
        preferences: [{ topic: "member.joined", channel: "email", enabled: false, inherit: true }],
      }),
    );
    expect(
      overrideResetPatch({ rows, topic: "member.joined", channel: "in_app" }).pipe(Option.isNone),
    ).toBe(true);
  });
});

describe("webhooks", () => {
  const id = WebhookId.make("0190a0a0-0000-7000-8000-000000000001");
  const hook: WebhookView = {
    id,
    name: "Ops",
    url: "https://example.test/hook",
    topics: ["export.failed"],
    enabled: true,
    previousSecretExpiresAt: null,
    lastDeliveredAt: null,
    lastError: null,
    createdAt: "2026-12-01T00:00:00Z",
  };

  test("only owner and admin manage webhooks", () => {
    expect(canManageWebhooks("owner")).toBe(true);
    expect(canManageWebhooks("admin")).toBe(true);
    expect(canManageWebhooks("member")).toBe(false);
    expect(canManageWebhooks("accountant")).toBe(false);
  });

  test("rows describe delivery status and rotation grace window", () => {
    const now = "2026-12-18T12:00:00Z";
    const status = (w: WebhookView) => webhookRows({ webhooks: [w], now })[0]?.status.key;
    expect(status(hook)).toBe("workspace.webhooks.status.never");
    expect(status({ ...hook, lastDeliveredAt: "2026-12-01" })).toBe(
      "workspace.webhooks.status.delivered",
    );
    const formatted = webhookRows({
      webhooks: [{ ...hook, lastDeliveredAt: "2026-12-18T07:55:00Z" }],
      formatDate: () => "18 Dec 2026, 08:55",
    })[0];
    expect(formatted?.status && translate("en", formatted.status)).toBe(
      "Last delivered 18 Dec 2026, 08:55",
    );
    const httpErr = webhookRows({ webhooks: [{ ...hook, lastError: "http_502" }], now })[0];
    expect(httpErr?.status && translate("en", httpErr.status)).toBe(
      "Last delivery failed: HTTP 502",
    );
    expect(status({ ...hook, lastError: "500" })).toBe("workspace.webhooks.status.error");
    expect(webhookRows({ webhooks: [{ ...hook, lastError: "500" }], now })[0]?.failing).toBe(true);
    expect(status({ ...hook, enabled: false })).toBe("workspace.webhooks.status.disabled");

    const rotating = { ...hook, previousSecretExpiresAt: "2026-12-19T12:00:00Z" };
    const expired = { ...hook, previousSecretExpiresAt: "2026-12-18T11:59:59Z" };
    expect(isWebhookRotating({ ...hook, now })).toBe(false);
    expect(isWebhookRotating(rotating)).toBe(true);
    expect(isWebhookRotating({ ...rotating, now })).toBe(true);
    expect(isWebhookRotating({ ...expired, now })).toBe(false);
    expect(webhookRows({ webhooks: [rotating], now })[0]).toMatchObject({
      previousSecretExpiresAt: "2026-12-19T12:00:00Z",
      isRotating: true,
    });
    expect(webhookRows({ webhooks: [expired], now })[0]?.isRotating).toBe(false);
    expect(Option.isSome(webhookRotationLabel({ ...rotating, now }))).toBe(true);
    expect(Option.isNone(webhookRotationLabel({ ...expired, now }))).toBe(true);
  });

  test("rotate secret presets and validation", () => {
    expect(WEBHOOK_ROTATE_GRACE_PRESETS).toHaveLength(4);
    expect(webhookRotateBody()).toEqual(Option.some({}));
    expect(webhookRotateBody(0)).toEqual(Option.some({ gracePeriodSeconds: 0 }));
    expect(webhookRotateBody(86_400)).toEqual(Option.some({ gracePeriodSeconds: 86_400 }));
    expect(webhookRotateBody(604_800)).toEqual(Option.some({ gracePeriodSeconds: 604_800 }));
    expect(Option.isNone(webhookRotateBody(-1))).toBe(true);
    expect(Option.isNone(webhookRotateBody(604_801))).toBe(true);
    expect(Option.isNone(webhookRotateBody(1.5))).toBe(true);
    for (const preset of WEBHOOK_ROTATE_GRACE_PRESETS) {
      for (const locale of LOCALES) {
        expect(translate(locale, preset.label)).not.toContain("workspace.webhooks.");
      }
    }
  });

  test("draft validation and create body", () => {
    expect(isWebhookDraftValid(emptyWebhookDraft)).toBe(false);
    const errors = webhookDraftErrors({ name: " ", url: "http://x", topics: [] });
    expect([errors.name?.key, errors.url?.key, errors.topics?.key]).toEqual([
      "workspace.webhooks.error.name",
      "workspace.webhooks.error.url",
      "workspace.webhooks.error.topics",
    ]);
    const draft = { ...emptyWebhookDraft, name: " Ops ", url: "https://x.test/h" };
    const body = webhookCreateBody(draft).pipe(Option.getOrThrow);
    expect([body.name, body.url, body.topics.length]).toEqual([
      "Ops",
      "https://x.test/h",
      emptyWebhookDraft.topics.length,
    ]);
    expect(webhookCreateBody({ ...draft, topics: [] }).pipe(Option.isNone)).toBe(true);
  });

  test("topic toggling keeps catalog order", () => {
    const none = { ...emptyWebhookDraft, topics: [] };
    const two = toggleDraftTopic({
      draft: toggleDraftTopic({ draft: none, topic: "member.joined" }),
      topic: "export.failed",
    });
    expect(two.topics).toEqual(["export.failed", "member.joined"]);
    expect(toggleDraftTopic({ draft: two, topic: "export.failed" }).topics).toEqual([
      "member.joined",
    ]);
  });

  test("test result text", () => {
    expect(translate("en", webhookTestText({ delivered: true, status: 204, error: null }))).toBe(
      "Test event delivered (HTTP 204).",
    );
    expect(
      translate("cs", webhookTestText({ delivered: false, status: null, error: "timeout" })),
    ).toContain("timeout");
    expect(
      translate("en", webhookTestText({ delivered: false, status: 500, error: null })),
    ).toContain("500");
  });

  test("upsert replaces or appends", () => {
    const other = { ...hook, id: WebhookId.make("0190a0a0-0000-7000-8000-000000000002") };
    expect(
      upsertWebhook({ webhooks: [hook], webhook: { ...hook, enabled: false } })[0]?.enabled,
    ).toBe(false);
    expect(upsertWebhook({ webhooks: [hook], webhook: other })).toHaveLength(2);
  });
});

describe("webhook delivery log", () => {
  const delivery = (overrides: Partial<WebhookDeliveryView> = {}): WebhookDeliveryView => ({
    id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000011"),
    eventId: "evt_1",
    topic: "document.paid",
    status: "delivered",
    httpStatus: 200,
    attempt: 1,
    durationMs: 145,
    error: null,
    redeliveredFromId: null,
    deliveredAt: "2026-12-18T10:00:00Z",
    createdAt: "2026-12-18T10:00:00Z",
    ...overrides,
  });

  test("presents status tone, HTTP status, duration, topic label and redeliver eligibility", () => {
    const rows = webhookDeliveryRows([
      delivery(),
      delivery({
        id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000012"),
        topic: "webhook.test",
        status: "failed",
        httpStatus: 502,
        attempt: 3,
        durationMs: null,
        error: "Bad Gateway",
        deliveredAt: null,
      }),
      delivery({
        id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000013"),
        topic: "future.topic",
        status: "rejected",
        httpStatus: 302,
        error: "Redirect rejected",
      }),
      delivery({
        id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000014"),
        status: "failed",
        httpStatus: 500,
        error: "http_500",
        deliveredAt: null,
      }),
    ]);
    expect(rows[0]).toMatchObject({
      tone: "success",
      httpStatus: 200,
      attempt: 1,
      durationMs: 145,
      canRedeliver: true,
    });
    expect(translate("en", rows[0]?.topicLabel ?? { key: "common.action.retry" })).toBe(
      "Paid documents",
    );
    expect(translate("en", rows[0]?.httpStatusLabel ?? { key: "common.action.retry" })).toBe(
      "HTTP 200",
    );
    expect(translate("en", rows[0]?.durationLabel ?? { key: "common.action.retry" })).toBe(
      "145 ms",
    );

    expect(rows[1]).toMatchObject({
      tone: "danger",
      durationLabel: undefined,
      canRedeliver: false,
    });
    expect(translate("en", rows[1]?.topicLabel ?? { key: "common.action.retry" })).toBe(
      "Test event",
    );

    expect(rows[2]).toMatchObject({
      tone: "warning",
      canRedeliver: true,
    });
    expect(rows[2]?.topicLabel.key).toBe("notifications.topic.unknown.title");
    expect(rows[3]?.error).toBeNull();

    const disabledRows = webhookDeliveryRows({
      deliveries: [delivery()],
      webhookEnabled: false,
    });
    expect(disabledRows[0]?.canRedeliver).toBe(false);

    for (const status of ["delivered", "failed", "rejected"] as const) {
      for (const locale of LOCALES) {
        expect(translate(locale, webhookDeliveryStatusLabel(status))).not.toContain("workspace.");
      }
    }
  });

  test("prependWebhookDelivery inserts at top and deduplicates by id", () => {
    const first = delivery();
    const second = delivery({
      id: WebhookDeliveryId.make("0190a0a0-0000-7000-8000-000000000014"),
      redeliveredFromId: first.id,
    });
    const list = prependWebhookDelivery({ deliveries: [first], delivery: second });
    expect(Arr.map(list, (d) => d.id)).toEqual([second.id, first.id]);
    const deduped = prependWebhookDelivery({ deliveries: list, delivery: first });
    expect(Arr.map(deduped, (d) => d.id)).toEqual([first.id, second.id]);
  });
});

describe("personal webhooks", () => {
  const ws1 = WorkspaceId.make("0190a0a0-0000-7000-8000-000000000101");
  const ws2 = WorkspaceId.make("0190a0a0-0000-7000-8000-000000000102");
  const id = PersonalWebhookId.make("0190a0a0-0000-7000-8000-000000000201");
  const hook: PersonalWebhookView = {
    id,
    name: "My Phone Hook",
    url: "https://hooks.example.test/personal",
    workspaceFilterIds: null,
    topics: ["document.paid", "export.failed"],
    enabled: true,
    previousSecretExpiresAt: "2026-12-20T00:00:00Z",
    lastDeliveredAt: "2026-12-18T08:00:00Z",
    lastError: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-18T08:00:00Z",
  };

  test("presents workspace filter scope, status, and rotation across all locales", () => {
    const now = "2026-12-18T12:00:00Z";
    const rows = personalWebhookRows({
      webhooks: [hook, { ...hook, workspaceFilterIds: [ws1, ws2] }],
      now,
    });
    expect(rows[0]).toMatchObject({
      name: "My Phone Hook",
      workspaceFilterIds: null,
      isRotating: true,
      failing: false,
      lastDeliveredAt: "2026-12-18T08:00:00Z",
      lastError: null,
    });
    expect(translate("en", rows[0]?.workspaceScopeLabel ?? { key: "common.action.retry" })).toBe(
      "All workspaces",
    );
    expect(translate("en", rows[1]?.workspaceScopeLabel ?? { key: "common.action.retry" })).toBe(
      "2 workspaces",
    );
    expect(translate("cs", personalWebhookScopeLabel([ws1]))).toBe("1 pracovní prostor");
    expect(translate("cs", personalWebhookScopeLabel([ws1, ws2]))).toBe("2 pracovní prostory");
    for (const filter of [null, [], [ws1], [ws1, ws2]] as const) {
      for (const locale of LOCALES) {
        expect(translate(locale, personalWebhookScopeLabel(filter))).not.toContain("{");
      }
    }
  });

  test("draft validation, workspace filter helpers, create/patch bodies and upsert", () => {
    expect(emptyPersonalWebhookDraft.workspaceFilterIds).toBeNull();
    expect(emptyPersonalWebhookDraft.topics).toHaveLength(9);
    expect(isPersonalWebhookDraftValid(emptyPersonalWebhookDraft)).toBe(false);

    const bad = {
      ...emptyPersonalWebhookDraft,
      name: " ",
      url: "http://insecure.test",
      topics: [],
      workspaceFilterIds: [],
    };
    const errors = personalWebhookDraftErrors(bad);
    expect([
      errors.name?.key,
      errors.url?.key,
      errors.topics?.key,
      errors.workspaceFilterIds?.key,
    ]).toEqual([
      "workspace.webhooks.error.name",
      "workspace.webhooks.error.url",
      "workspace.webhooks.error.topics",
      "account.webhooks.error.workspaces",
    ]);

    let draft = {
      ...emptyPersonalWebhookDraft,
      name: " Personal ",
      url: "https://hooks.example.test/me",
    };
    draft = togglePersonalDraftTopic({ draft, topic: "document.paid" });
    expect(draft.topics).toContain("document.paid");

    draft = togglePersonalDraftWorkspace({ draft, workspaceId: ws1 });
    expect(draft.workspaceFilterIds).toEqual([ws1]);
    draft = togglePersonalDraftWorkspace({ draft, workspaceId: ws2 });
    expect(draft.workspaceFilterIds).toEqual([ws1, ws2]);
    draft = togglePersonalDraftWorkspace({ draft, workspaceId: ws1 });
    expect(draft.workspaceFilterIds).toEqual([ws2]);

    const createBody = personalWebhookCreateBody(draft).pipe(Option.getOrThrow);
    expect(createBody.name).toBe("Personal");
    expect(createBody.url).toBe("https://hooks.example.test/me");
    expect(createBody.workspaceFilterIds).toEqual([ws2]);

    const allWorkspaces = setPersonalDraftAllWorkspaces(draft);
    expect(allWorkspaces.workspaceFilterIds).toBeNull();
    const patchBody = personalWebhookPatchBody({ ...allWorkspaces, enabled: false }).pipe(
      Option.getOrThrow,
    );
    expect(patchBody.enabled).toBe(false);
    expect(patchBody.workspaceFilterIds).toBeNull();

    const fromView = personalWebhookDraftFromView(hook);
    expect(isPersonalWebhookDraftValid(fromView)).toBe(true);

    const other = { ...hook, id: PersonalWebhookId.make("0190a0a0-0000-7000-8000-000000000202") };
    expect(
      upsertPersonalWebhook({ webhooks: [hook], webhook: { ...hook, enabled: false } })[0]?.enabled,
    ).toBe(false);
    expect(upsertPersonalWebhook({ webhooks: [hook], webhook: other })).toHaveLength(2);
  });
});
