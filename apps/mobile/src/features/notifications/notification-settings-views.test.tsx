import { describe, expect, mock, test } from "bun:test";
import {
  PersonalWebhookView,
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  WebhookDeliveryView,
  WebhookView,
  WorkspaceNotificationPreferences,
} from "@kvitbit/api-contract";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { formatDateTime } from "@kvitbit/ui-port/format";
import { message, translator } from "@kvitbit/ui-port/i18n";
import {
  digestRows,
  emptyPersonalWebhookDraft,
  emptyWebhookDraft,
  NOTIFICATION_CHANNELS,
  overrideRows,
  personalWebhookRows,
  webhookRows,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactElement } from "react";
import { Pressable, Switch, View } from "react-native";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { installExpoClipboardStandIn } from "../../testing/expo-modules-stand-in";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";

installExpoRouterStandIn();
const clipboard: string[] = [];
installExpoClipboardStandIn({
  setStringAsync: (value: string) =>
    Effect.runPromise(
      Effect.sync(() => {
        clipboard.push(value);
        return true;
      }),
    ),
});

const { NotificationTimingView } = await import("./notification-timing");
const { WorkspaceOverridesView } = await import("./workspace-notifications");
const { WebhooksView } = await import("./webhooks");
const { PersonalWebhooksView } = await import("./personal-webhooks");
const {
  confirmExpirePreviousSecret,
  confirmPersonalWebhookDelete,
  confirmWebhookDelete,
  copyWebhookSecret,
} = await import("./webhook-intents");

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;
const noop = () => undefined;

const webhook = Schema.decodeEffect(WebhookView)({
  id: "0193a0b0-0000-7000-8000-0000000000d1",
  name: "CI",
  url: "https://example.test/hook",
  topics: ["member.joined"],
  enabled: true,
  previousSecretExpiresAt: null,
  lastDeliveredAt: null,
  lastError: "timeout",
  createdAt: "2026-11-30T10:00:00Z",
}).pipe(Effect.runSync);

const rotatingWebhook = Schema.decodeEffect(WebhookView)({
  id: "0193a0b0-0000-7000-8000-0000000000d2",
  name: "Billing",
  url: "https://example.test/billing",
  topics: ["document.paid"],
  enabled: true,
  previousSecretExpiresAt: "2026-12-01T10:00:00Z",
  lastDeliveredAt: null,
  lastError: null,
  createdAt: "2026-11-30T10:00:00Z",
}).pipe(Effect.runSync);

const personalWebhook = Schema.decodeEffect(PersonalWebhookView)({
  id: "0193a0b0-0000-7000-8000-0000000000f1",
  name: "My Phone Hook",
  url: "https://example.test/me",
  workspaceFilterIds: ["0193a0b0-0000-7000-8000-0000000000bb"],
  topics: ["member.joined"],
  enabled: true,
  previousSecretExpiresAt: "2026-12-01T10:00:00Z",
  lastDeliveredAt: null,
  lastError: null,
  createdAt: "2026-11-30T10:00:00Z",
  updatedAt: "2026-11-30T10:00:00Z",
}).pipe(Effect.runSync);

const delivery = Schema.decodeEffect(WebhookDeliveryView)({
  id: "0193a0b0-0000-7000-8000-0000000000e1",
  eventId: "evt_1",
  topic: "document.paid",
  status: "failed",
  httpStatus: 502,
  attempt: 3,
  durationMs: 120,
  error: "Bad gateway",
  redeliveredFromId: null,
  deliveredAt: null,
  createdAt: "2026-11-30T10:00:00Z",
}).pipe(Effect.runSync);

const WORKSPACE: WorkspaceSummary = {
  id: WorkspaceId.make("0193a0b0-0000-7000-8000-0000000000bb"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

describe("NotificationTimingView", () => {
  const base = {
    timeZone: "Europe/Prague",
    quietError: null,
    digest: digestRows({
      preferences: [],
      timeZone: "Europe/Prague",
      quietHours: { enabled: false, start: "22:00", end: "07:00" },
    }),
    error: null,
    onTimeZone: noop,
    onQuietEdit: noop,
    onQuietCommit: noop,
    onDigest: noop,
  };

  test("shows the zone, the quiet-hours summary and each digest cadence", () => {
    const tree = hostTree(
      <NotificationTimingView {...base} quiet={{ enabled: false, start: "22:00", end: "07:00" }} />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("Europe/Prague");
    expect(text).toContain("Quiet hours are off");
    expect(text).toContain("Daily digest");
    expect(text).toContain("Weekly digest");
    expect(text).not.toContain("From");
  });

  test("shows time fields and the validation message when quiet hours are on", () => {
    const onQuietCommit = mock(noop);
    const tree = hostTree(
      <NotificationTimingView
        {...base}
        quiet={{ enabled: true, start: "22:00", end: "07:00" }}
        quietError={message("account.notifications.quietHours.invalid")}
        onQuietCommit={onQuietCommit}
      />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("Quiet from 22:00 to 07:00");
    expect(text).toContain("From");
    expect(text).toContain("Until");
    expect(text).toContain("Enter the time as HH:MM.");
    const toggle = findAll(tree, Switch)[0];
    toggle?.props.onValueChange?.(false);
    expect(onQuietCommit).toHaveBeenCalledWith({ enabled: false, start: "22:00", end: "07:00" });
    const comboboxes = findAll<{ readonly testID?: string; readonly accessibilityRole?: string }>(
      tree,
      "Pressable",
    );
    expect(
      Arr.some(
        comboboxes,
        (n) => n.props.testID === "quiet-hours-start" && n.props.accessibilityRole === "combobox",
      ),
    ).toBe(true);
    expect(
      Arr.some(
        comboboxes,
        (n) => n.props.testID === "quiet-hours-end" && n.props.accessibilityRole === "combobox",
      ),
    ).toBe(true);
  });
});

describe("WorkspaceOverridesView", () => {
  test("marks inherited and overridden cells and offers reset only on overrides", () => {
    const prefs = Schema.decodeEffect(WorkspaceNotificationPreferences)({
      preferences: [
        {
          topic: "member.joined",
          channel: "email",
          enabled: false,
          mandatory: false,
          digestMode: "instant",
          inherited: false,
        },
      ],
    }).pipe(Effect.runSync);
    const rows = overrideRows({ prefs, channels: NOTIFICATION_CHANNELS });
    const onReset = mock(noop);
    const tree = hostTree(
      <WorkspaceOverridesView
        rows={rows}
        error={null}
        busy={false}
        onToggle={noop}
        onReset={onReset}
      />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("Account default");
    expect(text).toContain("Custom for this workspace");
    expect(text).toContain("Operational");
    expect(text).toContain("Business activity (opt-in)");
    const businessHeadingAt = Option.getOrElse(
      Str.indexOf("Business activity (opt-in)")(text),
      () => -1,
    );
    const paidAt = Option.getOrElse(Str.indexOf("Paid documents")(text), () => -1);
    expect(paidAt).toBeGreaterThan(businessHeadingAt);
    expect(Str.split("Use account default")(text).length).toBe(2);
    expect(findAll(tree, Switch).length).toBe(rows.length * 2);
  });
});

describe("WebhooksView", () => {
  const emptyDeliveries = {
    openId: null,
    items: [],
    nextCursor: null,
    loading: false,
    redeliveringId: null,
    error: null,
    notice: null,
  };
  const props = {
    draft: null,
    rotatingId: null,
    rotateGraceSeconds: WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
    deliveries: emptyDeliveries,
    busy: null,
    notice: null,
    secret: null,
    error: null,
    openDraft: noop,
    editDraft: noop,
    cancelDraft: noop,
    dismissSecret: noop,
    openRotate: noop,
    setRotateGraceSeconds: noop,
    cancelRotate: noop,
    create: noop,
    setEnabled: noop,
    test: noop,
    rotateSecret: noop,
    toggleDeliveries: noop,
    loadMoreDeliveries: noop,
    redeliver: noop,
    onCopySecret: noop,
    onDelete: noop,
    onExpirePrevious: noop,
  } as const;

  test("lists webhooks with status, a test result and actions, or an empty state", () => {
    const empty = hostTree(<WebhooksView {...props} rows={[]} />, within);
    expect(allText(empty)).toContain("No webhooks yet.");
    const onDelete = mock(noop);
    const tree = hostTree(
      <WebhooksView
        {...props}
        rows={webhookRows([webhook])}
        notice={{ id: webhook.id, delivered: true, status: 204, error: null }}
        onDelete={onDelete}
      />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("CI");
    expect(text).toContain("New team members");
    expect(text).toContain("Last delivery failed: timeout");
    expect(text).toContain("Test event delivered (HTTP 204).");
    expect(text).toContain("Send test");
    expect(text).toContain("Delete");
    const rotateBtn = Option.getOrUndefined(
      Arr.findFirst(
        findAll(tree, Pressable),
        (p) => p.props.testID === `webhook-rotate-${webhook.id}`,
      ),
    );
    expect(rotateBtn?.props.className).toContain("grow");
    expect(rotateBtn?.props.className).toContain("shrink-0");
    expect(rotateBtn?.props.className).not.toContain("flex-1");
  });

  test("shows the secret once with copy and the not-shown-again warning", () => {
    const onCopySecret = mock((_: string) => undefined);
    const tree = hostTree(
      <WebhooksView {...props} rows={[]} secret="whsec_1" onCopySecret={onCopySecret} />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("whsec_1");
    expect(text).toContain("Copy this secret now. It will not be shown again.");
    expect(text).toContain("Copy secret");
  });

  test("renders the create form with one switch per event, hides empty state, and sets URL keyboard props", () => {
    const tree = hostTree(<WebhooksView {...props} rows={[]} draft={emptyWebhookDraft} />, within);
    const text = allText(tree);
    expect(text).toContain("Create webhook");
    expect(text).toContain("HTTPS URL");
    expect(text).not.toContain("No webhooks yet.");
    expect(findAll(tree, Switch).length).toBe(emptyWebhookDraft.topics.length);
    const urlInput = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{
          readonly accessibilityLabel?: string;
          readonly keyboardType?: string;
          readonly autoCapitalize?: string;
          readonly autoCorrect?: boolean;
        }>(tree, "TextInput"),
        (n) => n.props.accessibilityLabel === "HTTPS URL",
      ),
    );
    expect(urlInput?.props).toMatchObject({
      keyboardType: "url",
      autoCapitalize: "none",
      autoCorrect: false,
    });
  });

  test("renders rotation status, grace presets picker and delivery log with redeliver", () => {
    const tree = hostTree(
      <WebhooksView
        {...props}
        rows={webhookRows([rotatingWebhook])}
        rotatingId={rotatingWebhook.id}
        deliveries={{
          ...emptyDeliveries,
          openId: rotatingWebhook.id,
          items: [delivery],
          nextCursor: "next",
        }}
      />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("Rotating");
    expect(text).toContain(
      `Previous secret active until ${formatDateTime({ locale: "en", instant: "2026-12-01T10:00:00Z" })}`,
    );
    expect(text).toContain("Expire previous secret now");
    expect(text).toContain("Immediate cutover (no grace window)");
    expect(text).toContain("24 hours");
    expect(text).toContain("Delivery log");
    expect(text).toContain("Last 30 days");
    expect(text).toContain("Paid documents");
    expect(text).toContain("HTTP 502");
    expect(text).toContain("Bad gateway");
    expect(text).toContain("Redeliver");
    expect(text).toContain("Load more");

    const delivered = {
      ...delivery,
      status: "delivered" as const,
      httpStatus: 200,
      error: null,
      createdAt: "2026-11-29T08:00:00Z",
      deliveredAt: "2026-11-30T10:15:00Z",
    };
    const finalTree = hostTree(
      <WebhooksView
        {...props}
        rows={webhookRows([rotatingWebhook])}
        deliveries={{ ...emptyDeliveries, openId: rotatingWebhook.id, items: [delivered] }}
      />,
      within,
    );
    const finalText = allText(finalTree);
    expect(finalText).toContain(formatDateTime({ locale: "en", instant: delivered.deliveredAt }));
    expect(finalText).not.toContain(formatDateTime({ locale: "en", instant: delivered.createdAt }));
    const rowView = Option.getOrUndefined(
      Arr.findFirst(
        findAll(finalTree, View),
        (v) => v.props.testID === `webhook-delivery-${delivered.id}`,
      ),
    );
    expect(rowView?.props.className).not.toContain("border-b");
  });
});

describe("PersonalWebhooksView", () => {
  const emptyDeliveries = {
    openId: null,
    items: [],
    nextCursor: null,
    loading: false,
    redeliveringId: null,
    error: null,
    notice: null,
  };
  const props = {
    draft: null,
    editingId: null,
    rotatingId: null,
    rotateGraceSeconds: WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
    deliveries: emptyDeliveries,
    busy: null,
    notice: null,
    secret: null,
    error: null,
    workspaces: [WORKSPACE],
    openDraft: noop,
    editDraft: noop,
    cancelDraft: noop,
    dismissSecret: noop,
    openRotate: noop,
    setRotateGraceSeconds: noop,
    cancelRotate: noop,
    create: noop,
    saveEdit: noop,
    setEnabled: noop,
    test: noop,
    rotateSecret: noop,
    toggleDeliveries: noop,
    loadMoreDeliveries: noop,
    redeliver: noop,
    onEdit: noop,
    onCopySecret: noop,
    onDelete: noop,
    onExpirePrevious: noop,
  } as const;

  test("lists personal webhooks with workspace scope, rotation status and 90-day deliveries", () => {
    const empty = hostTree(<PersonalWebhooksView {...props} rows={[]} />, within);
    expect(allText(empty)).toContain("No personal webhooks yet.");

    const tree = hostTree(
      <PersonalWebhooksView
        {...props}
        rows={personalWebhookRows([personalWebhook])}
        deliveries={{
          ...emptyDeliveries,
          openId: personalWebhook.id,
          items: [delivery],
        }}
      />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("My Phone Hook");
    expect(text).toContain("1 workspace");
    expect(text).toContain(
      `Previous secret active until ${formatDateTime({ locale: "en", instant: "2026-12-01T10:00:00Z" })}`,
    );
    expect(text).toContain("Last 90 days");
  });

  test("renders create form with workspace scope picker for selected workspaces", () => {
    const tree = hostTree(
      <PersonalWebhooksView
        {...props}
        rows={[]}
        draft={{ ...emptyPersonalWebhookDraft, workspaceFilterIds: [WORKSPACE.id] }}
      />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("Create personal webhook");
    expect(text).toContain("All workspaces");
    expect(text).toContain("Selected workspaces");
    expect(text).toContain("Acme s.r.o.");
    expect(text).not.toContain("No personal webhooks yet.");
    expect(findAll(tree, Switch).length).toBe(1 + 18);
    const urlInput = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{
          readonly accessibilityLabel?: string;
          readonly keyboardType?: string;
          readonly autoCapitalize?: string;
          readonly autoCorrect?: boolean;
        }>(tree, "TextInput"),
        (n) => n.props.accessibilityLabel === "HTTPS URL",
      ),
    );
    expect(urlInput?.props).toMatchObject({
      keyboardType: "url",
      autoCapitalize: "none",
      autoCorrect: false,
    });

    const listTree = hostTree(
      <PersonalWebhooksView {...props} rows={personalWebhookRows([personalWebhook])} />,
      within,
    );
    const editBtn = Option.getOrUndefined(
      Arr.findFirst(
        findAll(listTree, Pressable),
        (p) => p.props.testID === `personal-webhook-edit-${personalWebhook.id}`,
      ),
    );
    const rotateBtn = Option.getOrUndefined(
      Arr.findFirst(
        findAll(listTree, Pressable),
        (p) => p.props.testID === `personal-webhook-rotate-${personalWebhook.id}`,
      ),
    );
    expect(editBtn?.props.className).toContain("grow");
    expect(editBtn?.props.className).toContain("shrink-0");
    expect(editBtn?.props.className).not.toContain("flex-1");
    expect(rotateBtn?.props.className).toContain("grow");
    expect(rotateBtn?.props.className).toContain("shrink-0");
  });
});

describe("webhook intents", () => {
  const { t } = translator("en");
  const row = webhookRows([webhook])[0];

  test("deletes only after the user confirms", async () => {
    if (row === undefined) throw new Error("no row");
    const overlay = recordedOverlay();
    const remove = mock((_: string) => undefined);
    overlay.answer = false;
    expect(await Effect.runPromise(confirmWebhookDelete({ overlay, t, row, remove }))).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    overlay.answer = true;
    expect(await Effect.runPromise(confirmWebhookDelete({ overlay, t, row, remove }))).toBe(true);
    expect(remove).toHaveBeenCalledWith(row.id);
  });

  test("toasts after copying the secret", async () => {
    const overlay = recordedOverlay();
    expect(await Effect.runPromise(copyWebhookSecret({ overlay, t, secret: "whsec_1" }))).toBe(
      true,
    );
    expect(clipboard).toEqual(["whsec_1"]);
    expect(overlay.toasts).toEqual(["Secret copied."]);
  });

  test("confirms personal webhook deletion and previous secret expiry", async () => {
    const personalRow = personalWebhookRows([personalWebhook])[0];
    if (personalRow === undefined) throw new Error("no personal row");
    const overlay = recordedOverlay();
    const remove = mock((_: string) => undefined);
    const expire = mock((_: string) => undefined);
    overlay.answer = false;
    expect(
      await Effect.runPromise(
        confirmPersonalWebhookDelete({ overlay, t, row: personalRow, remove }),
      ),
    ).toBe(false);
    expect(remove).not.toHaveBeenCalled();

    overlay.answer = true;
    expect(
      await Effect.runPromise(
        confirmPersonalWebhookDelete({ overlay, t, row: personalRow, remove }),
      ),
    ).toBe(true);
    expect(remove).toHaveBeenCalledWith(personalRow.id);

    expect(
      await Effect.runPromise(
        confirmExpirePreviousSecret({ overlay, t, row: personalRow, expire }),
      ),
    ).toBe(true);
    expect(expire).toHaveBeenCalledWith(personalRow.id);
  });
});
