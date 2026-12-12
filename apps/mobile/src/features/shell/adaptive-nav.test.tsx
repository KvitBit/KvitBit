import { describe, expect, mock, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { Href } from "expo-router";
import { act, type ReactElement, useEffect } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { SessionProvider } from "../../session/session-provider";
import { clientRoot } from "../../testing/client-root";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { type OverlayObstruction, ReportObstructionContext } from "../../ui/overlay-context";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { reactEventHandler } from "../documents/react-event.test-utils";

let currentPathname = "/w/acme";
const navigated: Href[] = [];
const pushed: Href[] = [];
mock.module("expo-router", () => {
  const standIn = expoRouterStandIn();
  return {
    ...standIn,
    router: {
      ...standIn.router,
      navigate: (href: Href) => {
        navigated.push(href);
      },
      push: (href: Href) => {
        pushed.push(href);
      },
    },
    usePathname: () => currentPathname,
    // The pane renders on a focused workspace screen.
    useFocusEffect: (effect: () => undefined | (() => void)) => useEffect(effect, [effect]),
  };
});

const { AdaptiveWorkspaceNav } = await import("./adaptive-nav");

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-769446044ae9"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

const within = (node: ReactElement) => (
  <TestProviders locale="en">
    <SessionProvider origin="http://localhost">
      <WorkspaceProvider workspace={workspace} workspaces={[workspace]} reload={() => undefined}>
        <ApiProvider token={null} origin="http://localhost">
          {node}
        </ApiProvider>
      </WorkspaceProvider>
    </SessionProvider>
  </TestProviders>
);

const FIXED_WIDTH = /\bw-\d/;

interface PaneProps {
  readonly className?: string;
  readonly edges?: ReadonlyArray<string>;
}

describe("AdaptiveWorkspaceNav", () => {
  const root = clientRoot();

  test.each(["rail", "drawer"] as const)(
    "%s grows by the left inset instead of squeezing its fixed-width items",
    (mode) => {
      const tree = hostTree(<AdaptiveWorkspaceNav mode={mode} />, within);
      const pane = findAll<PaneProps>(tree, "SafeAreaView")[0];
      expect(pane?.props.edges).toEqual(["top", "left", "bottom"]);
      expect(pane?.props.className).not.toMatch(FIXED_WIDTH);
      const width = mode === "rail" ? "w-20" : "w-55";
      expect(findAll<PaneProps>(tree, "View")[0]?.props.className).toContain(width);
    },
  );

  test("reports its laid-out width so bottom toasts and banners stay right of it", async () => {
    const reports: Array<OverlayObstruction | undefined> = [];
    const report = (_id: string, obstruction: OverlayObstruction | undefined) => {
      reports.push(obstruction);
    };
    await root.render(
      within(
        <ReportObstructionContext.Provider value={report}>
          <AdaptiveWorkspaceNav mode="rail" />
        </ReportObstructionContext.Provider>,
      ),
    );
    const pane = root.container().querySelector("SafeAreaView");
    await act(() =>
      reactEventHandler(
        pane,
        "onLayout",
      )({
        nativeEvent: { layout: { x: 0, y: 0, width: 124, height: 390 } },
      }),
    );
    expect(Arr.last(reports)).toEqual(Option.some({ bottom: 0, left: 124 }));
    await root.render(null);
    expect(Arr.last(reports)).toEqual(Option.some(undefined));
  });

  test.each(["rail", "drawer"] as const)(
    "%s opens Account index and stays active on both index and sub-screen",
    (mode) => {
      navigated.length = 0;
      pushed.length = 0;
      for (const path of ["/w/acme/account", "/w/acme/account/security"]) {
        currentPathname = path;
        const tree = hostTree(<AdaptiveWorkspaceNav mode={mode} />, within);
        const accountButton = Option.getOrUndefined(
          Arr.findFirst(
            findAll<{
              accessibilityLabel?: string;
              accessibilityState?: { selected?: boolean };
              onPress?: () => void;
            }>(tree, "Pressable"),
            (el) => el.props.accessibilityLabel === "Account" || allText(el) === "Account",
          ),
        );
        expect(accountButton).toBeDefined();
        expect(accountButton?.props.accessibilityState?.selected).toBe(true);
        accountButton?.props.onPress?.();
      }
      expect(navigated).toEqual([
        { pathname: "/w/[ws]/account", params: { ws: "acme" } },
        { pathname: "/w/[ws]/account", params: { ws: "acme" } },
      ]);
      expect(pushed).toEqual([]);
      currentPathname = "/w/acme";
    },
  );

  test.each(["rail", "drawer"] as const)(
    "%s opens Settings index and stays active on both index and sub-screen",
    (mode) => {
      navigated.length = 0;
      pushed.length = 0;
      for (const path of ["/w/acme/settings", "/w/acme/settings/issuing-entity"]) {
        currentPathname = path;
        const tree = hostTree(<AdaptiveWorkspaceNav mode={mode} />, within);
        const settingsButton = Option.getOrUndefined(
          Arr.findFirst(
            findAll<{
              accessibilityLabel?: string;
              accessibilityState?: { selected?: boolean };
              onPress?: () => void;
            }>(tree, "Pressable"),
            (el) => el.props.accessibilityLabel === "Settings" || allText(el) === "Settings",
          ),
        );
        expect(settingsButton).toBeDefined();
        expect(settingsButton?.props.accessibilityState?.selected).toBe(true);
        settingsButton?.props.onPress?.();
      }
      expect(navigated).toEqual([
        { pathname: "/w/[ws]/settings", params: { ws: "acme" } },
        { pathname: "/w/[ws]/settings", params: { ws: "acme" } },
      ]);
      expect(pushed).toEqual([]);
      currentPathname = "/w/acme";
    },
  );

  test("drawer navigation items and workspace header meet the 44px touch-target floor", () => {
    const tree = hostTree(<AdaptiveWorkspaceNav mode="drawer" />, within);
    const buttons = findAll<{ className?: string }>(tree, "Pressable");
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.props.className).toContain("min-h-11");
    }
  });
});
