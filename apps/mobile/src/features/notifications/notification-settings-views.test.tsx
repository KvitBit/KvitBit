import { describe, expect, mock, test } from "bun:test";
import { WebhookView, WorkspaceNotificationPreferences } from "@kvitbit/api-contract";
import { message, translator } from "@kvitbit/ui-port/i18n";
import {
  digestRows,
  emptyWebhookDraft,
  NOTIFICATION_CHANNELS,
  overrideRows,
  webhookRows,
} from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactElement } from "react";
import { Switch } from "react-native";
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
const { confirmWebhookDelete, copyWebhookSecret } = await import("./webhook-intents");

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;
const noop = () => undefined;

const webhook = Schema.decodeEffect(WebhookView)({
  id: "0193a0b0-0000-7000-8000-0000000000d1",
  name: "CI",
  url: "https://example.test/hook",
  topics: ["member.joined"],
  enabled: true,
  lastDeliveredAt: null,
  lastError: "timeout",
  createdAt: "2026-11-30T10:00:00Z",
}).pipe(Effect.runSync);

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
    expect(Str.split("Use account default")(text).length).toBe(2);
    expect(findAll(tree, Switch).length).toBe(rows.length * 2);
  });
});

describe("WebhooksView", () => {
  const props = {
    draft: null,
    busy: null,
    notice: null,
    secret: null,
    error: null,
    openDraft: noop,
    editDraft: noop,
    cancelDraft: noop,
    dismissSecret: noop,
    create: noop,
    setEnabled: noop,
    test: noop,
    onCopySecret: noop,
    onDelete: noop,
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
    expect(text).toContain("Last delivery failed: timeout");
    expect(text).toContain("Test event delivered (HTTP 204).");
    expect(text).toContain("Send test");
    expect(text).toContain("Delete");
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

  test("renders the create form with one switch per event", () => {
    const tree = hostTree(<WebhooksView {...props} rows={[]} draft={emptyWebhookDraft} />, within);
    const text = allText(tree);
    expect(text).toContain("Create webhook");
    expect(text).toContain("HTTPS URL");
    expect(findAll(tree, Switch).length).toBe(emptyWebhookDraft.topics.length);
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
});
