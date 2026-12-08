import { describe, expect, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { ReactElement } from "react";
import { credentialsFor, makeMobileLocalStore } from "../runtime/api-runtime";
import { find, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { TestWindowDimensions } from "../testing/window-dimensions";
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
});

describe("mobile LocalStore integration", () => {
  test("LocalStore caches lists with ETag 304, serves snapshots, and wipes cache on session loss", async () => {
    const workspaceId = WorkspaceId.make("01930000-0000-7000-8000-000000000001");
    let priceListRequests = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const url = new URL(request.url);
        if (Str.endsWith("/price-list-items")(url.pathname)) {
          priceListRequests += 1;
          if (request.headers.get("if-none-match") === '"pl-v1"') {
            return new Response(null, { status: 304, headers: { etag: '"pl-v1"' } });
          }
          return Response.json(
            [
              {
                id: "01930000-0000-7000-8000-000000000101",
                workspaceId,
                revision: 1,
                name: "Consulting",
                description: null,
                sku: null,
                unit: "hod",
                unitPrice: { amount: 150000, currency: "CZK" },
                vatTreatment: "standard",
                archived: false,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            { headers: { etag: '"pl-v1"' } },
          );
        }
        if (Str.endsWith("/contacts")(url.pathname)) {
          return Response.json({ items: [], nextCursor: null }, { headers: { etag: '"c-v1"' } });
        }
        if (Str.endsWith("/documents")(url.pathname)) {
          return Response.json({ items: [], nextCursor: null }, { headers: { etag: '"d-v1"' } });
        }
        if (Str.endsWith("/expenses")(url.pathname)) {
          return Response.json({ items: [], nextCursor: null }, { headers: { etag: '"e-v1"' } });
        }
        if (Str.endsWith("/changes")(url.pathname)) {
          return Response.json({
            changes: [],
            nextCursor: "0",
            hasMore: false,
            tag: "feed-v1",
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    const store = makeMobileLocalStore({
      origin: server.url.origin,
      credentials: credentialsFor("tok"),
      acceptLanguage: () => "en",
    });
    try {
      await store.activate("user-1");
      await store.sync(workspaceId);

      const snap = await store.snapshot(workspaceId);
      expect(snap.priceListItems.length).toBe(1);
      expect(snap.priceListItems[0]?.["name"]).toBe("Consulting");

      const second = await store.list({ collection: "priceListItems", workspaceId, query: {} });
      expect(second._tag === "Ok" ? second.value.source : null).toBe("notModified");
      expect(priceListRequests).toBe(2);

      await store.onSessionLost();
      const afterLoss = await store.snapshot(workspaceId);
      expect(afterLoss.priceListItems.length).toBe(0);
    } finally {
      await store.dispose();
      await server.stop(true);
    }
  });
});
