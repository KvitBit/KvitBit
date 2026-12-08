import { describe, expect, mock, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { act, type ReactElement } from "react";
import { ApiProvider } from "../../runtime/api-runtime";
import { SessionProvider } from "../../session/session-provider";
import { clientRoot } from "../../testing/client-root";
import { findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { type OverlayObstruction, ReportObstructionContext } from "../../ui/overlay-context";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

mock.module("expo-router", () => expoRouterStandIn());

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
    const key = Arr.findFirst(Object.keys(pane ?? {}), (name) => name.startsWith("__reactProps"));
    await act(() => {
      const onLayout: unknown = Option.match(key, {
        onNone: () => undefined,
        onSome: (k) => Reflect.get(Reflect.get(pane ?? {}, k) ?? {}, "onLayout"),
      });
      if (onLayout instanceof Function) {
        Reflect.apply(onLayout, undefined, [
          { nativeEvent: { layout: { x: 0, y: 0, width: 124, height: 390 } } },
        ]);
      }
    });
    expect(Arr.last(reports)).toEqual(Option.some({ bottom: 0, left: 124 }));
    await root.render(null);
    expect(Arr.last(reports)).toEqual(Option.some(undefined));
  });
});
