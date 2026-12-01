import { describe, expect, test } from "bun:test";
import type { WebhookView } from "@kvitbit/api-contract";
import { WebhookId } from "@kvitbit/domain/contract";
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
  emptyWebhookDraft,
  isWebhookDraftValid,
  overrideResetPatch,
  overrideRows,
  overrideTogglePatch,
  quietHoursPatch,
  quietHoursSummary,
  setDigest,
  supportedTimeZones,
  timeZoneOptions,
  toggleDraftTopic,
  upsertWebhook,
  webhookCreateBody,
  webhookDraftErrors,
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

  test("patch keeps the email toggle", () => {
    expect(digestPatch({ prefs, topic: "member.joined", mode: "off" })).toEqual({
      preferences: [
        { topic: "member.joined", channel: "email", enabled: false, digestMode: "off" },
      ],
    });
    expect(
      digestPatch({ prefs, topic: "export.failed", mode: "daily" }).preferences[0]?.enabled,
    ).toBe(true);
  });

  test("labels translate in both locales", () => {
    for (const mode of DIGEST_MODES)
      for (const locale of ["cs", "en"] as const)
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

  test("rows mark inherited and overridden cells", () => {
    expect(joined?.digestMode).toBe("daily");
    expect(joined?.cells[0]).toMatchObject({ enabled: false, inherited: false });
    expect(joined?.cells[0]?.source.key).toBe("workspace.notifications.overridden");
    expect(joined?.cells[1]).toMatchObject({ enabled: true, inherited: true });
    const locked = byTopic(rows, "document.delivery_failed")?.cells[1];
    expect(locked).toMatchObject({ enabled: true, locked: true });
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

  test("rows describe delivery status", () => {
    const status = (w: WebhookView) => webhookRows([w])[0]?.status.key;
    expect(status(hook)).toBe("workspace.webhooks.status.never");
    expect(status({ ...hook, lastDeliveredAt: "2026-12-01" })).toBe(
      "workspace.webhooks.status.delivered",
    );
    expect(status({ ...hook, lastError: "500" })).toBe("workspace.webhooks.status.error");
    expect(webhookRows([{ ...hook, lastError: "500" }])[0]?.failing).toBe(true);
    expect(status({ ...hook, enabled: false })).toBe("workspace.webhooks.status.disabled");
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
