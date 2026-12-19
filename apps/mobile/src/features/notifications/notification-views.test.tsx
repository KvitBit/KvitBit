import { describe, expect, mock, test } from "bun:test";
import { NotificationPreferences as PreferencesSchema } from "@kvitbit/api-contract";
import { PushDeviceId } from "@kvitbit/domain/contract";
import {
  notificationChannels,
  preferenceRows,
  preferenceRowsFor,
  pushDeviceRows,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ReactElement } from "react";
import { Switch, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn());

const { NotificationBellView } = await import("./notification-bell");
const { NotificationPreferencesView } = await import("./notification-preferences");
const { SystemNoticeBarView, SystemNoticeFrameView } = await import("./system-notice-bar");
const { useInsetPadding } = await import("../../ui/safe-area");
const { PushDevicesView } = await import("./push-devices");

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;
const decodePrefs = (input: { readonly preferences: ReadonlyArray<unknown> }) =>
  Fn.pipe(
    {
      timeZone: "Europe/Prague",
      quietHours: { enabled: false, start: "22:00", end: "07:00" },
      ...input,
    },
    Schema.decodeUnknownEffect(PreferencesSchema),
    Effect.runSync,
  );

describe("NotificationBellView", () => {
  test("labels the unread count and caps the badge", () => {
    const tree = hostTree(<NotificationBellView count={120} onPress={() => undefined} />, within);
    expect(allText(tree)).toContain("99+");
    expect(
      allText(hostTree(<NotificationBellView count={0} onPress={() => undefined} />, within)),
    ).not.toContain("0");
  });
});

describe("NotificationPreferencesView", () => {
  test("shows the mandatory in-app cell on and disabled, and toggles the rest", () => {
    const rows = preferenceRows(
      decodePrefs({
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
            enabled: false,
            mandatory: false,
            digestMode: "instant",
          },
        ],
      }),
    );
    const onToggle = mock(() => undefined);
    const tree = hostTree(
      <NotificationPreferencesView rows={rows} error={null} onToggle={onToggle} />,
      within,
    );
    expect(allText(tree)).toContain("Always on");
    const switches = findAll(tree, Switch);
    expect(switches.length).toBe(rows.length * 2);
    const locked = Arr.filter(switches, (s) => s.props.disabled === true);
    expect(locked.length).toBe(1);
    expect(locked[0]?.props.value).toBe(true);
    expect(Arr.some(switches, (s) => s.props.value === false)).toBe(true);
  });
});

describe("push", () => {
  test("adds a push switch per topic when push is enabled", () => {
    const rows = preferenceRowsFor({
      prefs: decodePrefs({ preferences: [] }),
      channels: notificationChannels(true),
    });
    const tree = hostTree(
      <NotificationPreferencesView rows={rows} error={null} onToggle={() => undefined} />,
      within,
    );
    expect(findAll(tree, Switch).length).toBe(rows.length * 3);
    expect(allText(tree)).toContain("Push");
  });

  test("adds a webhook channel switch and groups operational and business topics", () => {
    const rows = preferenceRowsFor({
      prefs: decodePrefs({ preferences: [] }),
      channels: notificationChannels({ push: true, webhook: true }),
    });
    const tree = hostTree(
      <NotificationPreferencesView rows={rows} error={null} onToggle={() => undefined} />,
      within,
    );
    const text = allText(tree);
    expect(rows.length).toBe(18);
    expect(findAll(tree, Switch).length).toBe(rows.length * 4);
    expect(text).toContain("Webhook");
    expect(text).toContain("Operational and security alerts");
    expect(text).toContain("Business activity (opt-in)");
  });

  test("lists devices with test and remove actions, or an empty state", () => {
    const id = PushDeviceId.make("0193a0b0-0000-7000-8000-0000000000c1");
    const onTest = mock((_: PushDeviceId) => undefined);
    const onRemove = mock((_: PushDeviceId) => undefined);
    const props = { busyId: null, error: null, onTest, onRemove };
    const empty = hostTree(<PushDevicesView rows={[]} notice={null} {...props} />, within);
    expect(allText(empty)).toContain("No devices receive push notifications yet.");
    const rows = pushDeviceRows([
      { id, platform: "android_fcm", deviceLabel: "Pixel", lastSeenAt: "2026-11-30T10:00:00Z" },
    ]);
    const tree = hostTree(
      <PushDevicesView rows={rows} notice={{ id, sent: true }} {...props} />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("Pixel");
    expect(text).toContain("Send test push");
    expect(text).toContain("Remove device");
    expect(text).toContain("Test push sent.");
  });
});

describe("PushDevicesView enrollment", () => {
  const noop = () => undefined;
  const props = { rows: [], notice: null, busyId: null, error: null, onTest: noop, onRemove: noop };
  const enrollment = { enrolling: false, disabled: false, onEnroll: noop, onOpenSettings: noop };

  test("explains unsupported builds without rendering the enrollment action", () => {
    const tree = hostTree(
      <PushDevicesView {...props} enrollment={{ ...enrollment, permission: "unsupported" }} />,
      within,
    );
    expect(allText(tree)).toContain("Push enrollment is unavailable on this device.");
    expect(allText(tree)).not.toContain("Enable push on this device");
  });

  test("offers Android settings when permission cannot be requested again", () => {
    const tree = hostTree(
      <PushDevicesView {...props} enrollment={{ ...enrollment, permission: "blocked" }} />,
      within,
    );
    expect(allText(tree)).toContain("Open Android settings");
  });
});

describe("SystemNoticeBarView", () => {
  test("renders the notice in the current locale with a dismiss action", () => {
    const onDismiss = mock((_: string) => undefined);
    const tree = hostTree(
      <SystemNoticeBarView
        notices={[
          {
            id: "n1",
            version: "0123456789abcdef",
            dismissible: true,
            severity: "warning",
            text: { en: "Maintenance tonight", cs: "Údržba dnes" },
          },
        ]}
        onDismiss={onDismiss}
      />,
      within,
    );
    expect(allText(tree)).toContain("Maintenance tonight");
    expect(allText(tree)).toContain("Dismiss");
  });
});

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only hook fixture.
function InsetProbe() {
  const local = useSafeAreaInsets();
  const modal = useInsetPadding({ base: 16 });
  return <View testID="probe" style={{ marginTop: local.top, paddingTop: modal.paddingTop }} />;
}

function probeStyle(tree: ReturnType<typeof hostTree>) {
  return Arr.findFirst(
    findAll<{ testID?: string; style?: unknown }>(tree, "View"),
    (view) => view.props.testID === "probe",
  ).pipe(
    Option.map((view) => view.props.style),
    Option.getOrUndefined,
  );
}

describe("SystemNoticeFrameView", () => {
  test("moves screens below the notices but keeps modals clear of the status bar", () => {
    const tree = hostTree(
      <SafeAreaInsetsContext.Provider value={{ top: 59, right: 0, bottom: 34, left: 0 }}>
        <SystemNoticeFrameView
          notices={[
            {
              id: "n1",
              version: "0123456789abcdef",
              dismissible: false,
              severity: "info",
              text: { en: "Hi", cs: "Ahoj" },
            },
          ]}
          onDismiss={() => undefined}
        >
          <InsetProbe />
        </SystemNoticeFrameView>
      </SafeAreaInsetsContext.Provider>,
      within,
    );
    expect(probeStyle(tree)).toEqual({
      marginTop: 0,
      paddingTop: 59 + 16,
    });
  });

  test("keeps background loading silent and preserves the screen inset", () => {
    const tree = hostTree(
      <SafeAreaInsetsContext.Provider value={{ top: 59, right: 0, bottom: 34, left: 0 }}>
        <SystemNoticeFrameView notices={[]} backfill="incomplete" onDismiss={() => undefined}>
          <InsetProbe />
        </SystemNoticeFrameView>
      </SafeAreaInsetsContext.Provider>,
      within,
    );
    expect(allText(tree)).toBe("");
    expect(probeStyle(tree)).toMatchObject({ marginTop: 59 });
  });

  test("shows an offline completeness warning and hides it after backfill completes", () => {
    const warning = hostTree(
      <SystemNoticeFrameView notices={[]} backfill="quota" onDismiss={() => undefined}>
        <View />
      </SystemNoticeFrameView>,
      within,
    );
    expect(allText(warning)).toContain(
      "Offline data is incomplete because device storage is full.",
    );

    const complete = hostTree(
      <SystemNoticeFrameView notices={[]} backfill="complete" onDismiss={() => undefined}>
        <View />
      </SystemNoticeFrameView>,
      within,
    );
    expect(allText(complete)).not.toContain("Offline data is incomplete");
  });
});
