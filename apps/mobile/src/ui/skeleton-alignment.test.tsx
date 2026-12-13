import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { createElement, type ReactElement } from "react";
import { ApiContext, type ApiRunner, useRemote, useStoreRemote } from "../runtime/api-context";
import { find, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { TestWindowDimensions } from "../testing/window-dimensions";
import { RemoteView } from "./remote-view";
import {
  BrandingSkeleton,
  CardListSkeleton,
  DetailCardSkeleton,
  DocumentDetailSkeleton,
  DocumentEditorFooterSkeleton,
  DocumentEditorSkeleton,
  FormSectionSkeleton,
  InvitationSkeleton,
  TaxRegimeSkeleton,
  ToggleListSkeleton,
} from "./screen-skeletons";
import { DashboardOverviewSkeleton, ScreenSkeleton } from "./skeleton";

const SCREEN_SIZES = [
  { name: "compact", width: 390, height: 844 },
  { name: "medium", width: 768, height: 1024 },
  { name: "expanded", width: 1200, height: 900 },
] as const;

const withinWidth =
  (width: number, height: number) =>
  (node: ReactElement): ReactElement => (
    <TestWindowDimensions.Provider value={{ width, height, scale: 2, fontScale: 1 }}>
      <TestProviders>{node}</TestProviders>
    </TestWindowDimensions.Provider>
  );

const WHITESPACE_RE = /\s+/;
const LOADING_TAG_RE = /<Loading\b/;
const MARK_LOADER_RE = /\bMarkLoader\b/;
const REMOTE_VIEW_TAG_RE = /<RemoteView\b[^>]*>/gs;
const LOADING_PROP_RE = /\bloading\s*=/;

const hasClass = (className: string | undefined, token: string): boolean =>
  className !== undefined && Arr.contains(Str.split(WHITESPACE_RE)(className), token);

const isProductFile = (rel: string): boolean =>
  !(
    Str.endsWith(".test.ts")(rel) ||
    Str.endsWith(".test.tsx")(rel) ||
    Str.includes("test-ui-shim")(rel)
  );

describe("mobile loading screen audit", () => {
  test("no feature or route renders <Loading> or MarkLoader splash screens", async () => {
    const mobileRoot = new URL("../..", import.meta.url).pathname;
    const glob = new Bun.Glob("{app,src/features}/**/*.{ts,tsx}");
    const allowedMarkLoader = new Set(["src/features/auth/auth-link-screen.tsx"]);
    const violations: string[] = [];

    for await (const rel of glob.scan({ cwd: mobileRoot })) {
      if (!isProductFile(rel)) continue;
      const source = await Bun.file(`${mobileRoot}${rel}`).text();
      if (LOADING_TAG_RE.test(source)) {
        violations.push(`${rel}: uses <Loading> spinner screen`);
      }
      if (!allowedMarkLoader.has(rel) && MARK_LOADER_RE.test(source)) {
        violations.push(`${rel}: uses MarkLoader outside launch/auth verification`);
      }
      for (const match of Str.matchAll(REMOTE_VIEW_TAG_RE)(source)) {
        if (!LOADING_PROP_RE.test(match[0])) {
          violations.push(`${rel}: <RemoteView> missing explicit loading skeleton`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

const viewsWith = (
  tree: ReturnType<typeof hostTree>,
  predicate: (className: string | undefined) => boolean,
) =>
  Arr.filter(findAll<{ readonly className?: string }>(tree, "View"), (n) =>
    predicate(n.props.className),
  );

describe("skeleton alignment across distinct screen sizes", () => {
  test("DashboardOverviewSkeleton matches compact 2x2 and wide 4x1 + 5:3 SplitRow", () => {
    const compact = hostTree(
      <DashboardOverviewSkeleton label="Loading dashboard" />,
      withinWidth(390, 844),
    );
    expect(
      viewsWith(compact, (c) => hasClass(c, "flex-wrap") && hasClass(c, "gap-3")).length,
    ).toBeGreaterThanOrEqual(1);
    expect(viewsWith(compact, (c) => hasClass(c, "basis-[45%]")).length).toBe(4);
    expect(
      Arr.filter(
        findAll<{ readonly style?: { readonly flex?: number } }>(compact, "View"),
        (n) => n.props.style?.flex === 5,
      ).length,
    ).toBe(0);

    for (const size of Arr.filter(SCREEN_SIZES, (s) => s.name !== "compact")) {
      const wide = hostTree(
        <DashboardOverviewSkeleton label="Loading dashboard" />,
        withinWidth(size.width, size.height),
      );
      expect(viewsWith(wide, (c) => hasClass(c, "basis-0")).length).toBe(4);
      const styledViews = findAll<{ readonly style?: { readonly flex?: number } }>(wide, "View");
      expect(Arr.filter(styledViews, (n) => n.props.style?.flex === 5).length).toBe(1);
      expect(Arr.filter(styledViews, (n) => n.props.style?.flex === 3).length).toBe(1);
    }
  });

  test("ScreenSkeleton matches compact single-column, medium w-20 rail, and expanded w-55 drawer", () => {
    const isRail = (c: string | undefined) => hasClass(c, "w-20") && hasClass(c, "flex-1");
    const isDrawer = (c: string | undefined) => hasClass(c, "w-55") && hasClass(c, "flex-1");

    const compact = hostTree(<ScreenSkeleton label="Loading app" />, withinWidth(390, 844));
    expect(viewsWith(compact, isRail).length).toBe(0);
    expect(viewsWith(compact, isDrawer).length).toBe(0);
    expect(viewsWith(compact, (c) => hasClass(c, "max-w-7xl")).length).toBe(1);
    expect(viewsWith(compact, (c) => hasClass(c, "min-h-16")).length).toBeGreaterThanOrEqual(1);

    const medium = hostTree(<ScreenSkeleton label="Loading app" />, withinWidth(768, 1024));
    expect(viewsWith(medium, isRail).length).toBe(1);
    expect(viewsWith(medium, isDrawer).length).toBe(0);
    expect(viewsWith(medium, (c) => hasClass(c, "max-w-7xl")).length).toBe(1);

    const expanded = hostTree(<ScreenSkeleton label="Loading app" />, withinWidth(1200, 900));
    expect(viewsWith(expanded, isDrawer).length).toBe(1);
    expect(viewsWith(expanded, isRail).length).toBe(0);
    expect(viewsWith(expanded, (c) => hasClass(c, "max-w-7xl")).length).toBe(1);
  });

  test("all screen skeletons match their page card/field/row structure with zero spinners across all sizes", () => {
    const isCard = (c: string | undefined) => hasClass(c, "rounded-panel");
    const isFieldBox = (c: string | undefined) =>
      hasClass(c, "h-11") && hasClass(c, "w-full") && hasClass(c, "rounded-sm");

    const cases: ReadonlyArray<{
      readonly name: string;
      readonly element: ReactElement;
      readonly minCards: number;
      readonly minFieldBoxes?: number;
    }> = [
      {
        name: "DocumentEditorSkeleton",
        element: <DocumentEditorSkeleton label="Loading" />,
        minCards: 3,
        minFieldBoxes: 6,
      },
      {
        name: "DocumentDetailSkeleton",
        element: <DocumentDetailSkeleton label="Loading" />,
        minCards: 2,
      },
      {
        name: "DetailCardSkeleton",
        element: <DetailCardSkeleton label="Loading" />,
        minCards: 2,
      },
      {
        name: "FormSectionSkeleton",
        element: <FormSectionSkeleton fields={4} label="Loading" />,
        minCards: 1,
        minFieldBoxes: 4,
      },
      {
        name: "TaxRegimeSkeleton (editable)",
        element: <TaxRegimeSkeleton editable={true} label="Loading" />,
        minCards: 3,
        minFieldBoxes: 1,
      },
      {
        name: "TaxRegimeSkeleton (read-only)",
        element: <TaxRegimeSkeleton editable={false} label="Loading" />,
        minCards: 2,
      },
      {
        name: "BrandingSkeleton",
        element: <BrandingSkeleton label="Loading" />,
        minCards: 3,
        minFieldBoxes: 4,
      },
      {
        name: "ToggleListSkeleton",
        element: <ToggleListSkeleton rows={4} label="Loading" />,
        minCards: 1,
      },
      {
        name: "CardListSkeleton",
        element: <CardListSkeleton cards={3} label="Loading" />,
        minCards: 3,
      },
      {
        name: "InvitationSkeleton",
        element: <InvitationSkeleton label="Loading" />,
        minCards: 1,
      },
    ];

    for (const size of SCREEN_SIZES) {
      for (const item of cases) {
        const tree = hostTree(item.element, withinWidth(size.width, size.height));
        const progress = Arr.findFirst(
          findAll<{ readonly accessibilityRole?: string }>(tree, "View"),
          (n) => n.props.accessibilityRole === "progressbar",
        );
        expect(Option.isSome(progress)).toBe(true);
        expect(find(tree, "ActivityIndicator")).toBeUndefined();
        expect(find(tree, "Svg")).toBeUndefined();
        expect(viewsWith(tree, isCard).length).toBe(item.minCards);
        expect(
          item.minFieldBoxes === undefined ||
            viewsWith(tree, isFieldBox).length === item.minFieldBoxes,
        ).toBe(true);
      }
      const footer = hostTree(
        <DocumentEditorFooterSkeleton />,
        withinWidth(size.width, size.height),
      );
      expect(viewsWith(footer, (c) => hasClass(c, "h-11")).length).toBe(2);
    }
  });

  test("useRemote and useStoreRemote render their RemoteView skeleton on first synchronous paint", () => {
    const neverSettled = Promise.withResolvers<never>().promise;
    const stubRunner: ApiRunner = {
      run: () => neverSettled,
      store: () => neverSettled,
      session: () => neverSettled,
      subscribe: () => () => undefined,
      subscribeStatus: () => () => undefined,
      origin: "https://kvitbit.test",
      credentials: { _tag: "SessionCookie" },
    };

    const withApi = (node: ReactElement) => (
      <TestProviders>
        <ApiContext.Provider value={stubRunner}>{node}</ApiContext.Provider>
      </TestProviders>
    );

    const hasProgressbar = (node: ReactElement) =>
      Option.isSome(
        Arr.findFirst(
          findAll<{ readonly accessibilityRole?: string }>(hostTree(node, withApi), "View"),
          (n) => n.props.accessibilityRole === "progressbar",
        ),
      );

    expect(hasProgressbar(createElement(useRemoteProbe, { active: true }))).toBe(true);
    expect(hasProgressbar(createElement(useStoreProbe, { active: true }))).toBe(true);
    expect(hasProgressbar(createElement(useRemoteProbe, { active: false }))).toBe(false);
    expect(hasProgressbar(createElement(useStoreProbe, { active: false }))).toBe(false);
  });
});

const pendingCall = () => Effect.never;

function useRemoteProbe({ active }: { readonly active: boolean }) {
  const remote = useRemote(active ? pendingCall : null);
  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<DetailCardSkeleton label="Loading" />}
    >
      {() => null}
    </RemoteView>
  );
}

function useStoreProbe({ active }: { readonly active: boolean }) {
  const remote = useStoreRemote(active ? pendingCall : null);
  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<DetailCardSkeleton label="Loading" />}
    >
      {() => null}
    </RemoteView>
  );
}
