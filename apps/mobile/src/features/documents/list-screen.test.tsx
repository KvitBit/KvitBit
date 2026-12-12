import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  ContactId,
  IsoDate,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { Routes } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Str from "effect/String";
import { act } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { TestWindowDimensions } from "../../testing/window-dimensions";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { reactEventHandler } from "./react-event.test-utils";
import { uiShim } from "./test-ui-shim";

const pushed: string[] = [];
const replaced: string[] = [];
let mockParams: Record<string, string | string[]> = {};
const overlay = recordedOverlay();

mock.module("expo-router", () => ({
  ...expoRouterStandIn({
    useLocalSearchParams: () => mockParams,
  }),
  router: {
    push: (href: string) => pushed.push(href),
    replace: (href: string) => replaced.push(href),
    back: () => undefined,
    canGoBack: () => true,
  },
}));

const realUi = { ...(await import("../../ui")) };
const { default: DocumentsRoute } = await import("../../../app/w/[ws]/documents/index");

const waitFor = (check: () => boolean, label?: string): Promise<void> =>
  waitForRender({ check, label, attempts: 200 });

const WS_ID = WorkspaceId.make("01930000-0000-7000-8000-000000000001");
const WS_SLUG = WorkspaceSlug.make("acme");
const OTHER_WS_ID = WorkspaceId.make("01930000-0000-7000-8000-000000000002");
const OTHER_WS_SLUG = WorkspaceSlug.make("beta");
const FIRST_ROW_ID = "01930000-0000-7000-8000-000000000101";
const SECOND_ROW_ID = "01930000-0000-7000-8000-000000000102";
const SECOND_CONTACT_ID = "01930000-0000-7000-8000-000000000202";

const makeWorkspace = (role: WorkspaceSummary["role"] = "member"): WorkspaceSummary => ({
  id: WS_ID,
  slug: WS_SLUG,
  name: "Acme s.r.o.",
  role,
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
});

describe("DocumentsListScreen", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let requests: string[] = [];
  let queryMark = 0;
  let listItems: Array<{
    id: string;
    contact: { id: string; name: string };
    issuedOn: string;
    kind: string;
    number: string | null;
    status: string;
    locked: boolean;
    settlement: string;
    overdue: boolean;
    revision: number;
    dueOn: string;
    total: { amount: string; currency: string };
  }> = [];
  let handleList: ((url: URL) => Promise<Response>) | undefined;

  const row = (id: string) => root.container().querySelector(`[data-testid="document-row-${id}"]`);
  const button = (label: string) =>
    Option.getOrUndefined(
      Arr.findFirst(
        [...root.container().querySelectorAll("button")],
        (node) => node.textContent === label,
      ),
    );
  const click = (node: HTMLButtonElement | undefined) =>
    act(async () => reactEventHandler(node ?? null, "onClick")());

  const holdRequests = () => {
    const held: Array<{ url: URL; respond: (response: Response) => void }> = [];
    handleList = (url) => {
      const response = Promise.withResolvers<Response>();
      held.push({ url, respond: response.resolve });
      return response.promise;
    };
    return async (index: number) => {
      await waitFor(() => held[index] !== undefined, `held request ${index}`);
      const request = held[index];
      if (request === undefined) throw new Error(`Missing request ${index}`);
      const send = (response: Response) =>
        act(async () => {
          request.respond(response);
          // Give the loopback HTTP client and React a turn to process even ignored responses.
          await Effect.runPromise(Effect.sleep(25));
        });
      return {
        url: request.url,
        respond: (items: ReadonlyArray<unknown>, nextCursor: string | null = null) =>
          send(Response.json({ items, nextCursor })),
        fail: () => send(new Response(null, { status: 500 })),
      };
    };
  };

  beforeAll(() => {
    mock.module("../../ui", () => uiShim);
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        requests.push(`${req.method} ${url.pathname}${url.search}`);
        if (Str.endsWith("/documents")(url.pathname)) {
          if (handleList !== undefined) return handleList(url);
          const contact = url.searchParams.get("contact");
          const from = url.searchParams.get("from");
          const to = url.searchParams.get("to");
          const items = Arr.filter(
            listItems,
            (item) =>
              (contact === null || item.contact.id === contact) &&
              (from === null || item.issuedOn >= from) &&
              (to === null || item.issuedOn <= to),
          );
          return Response.json({ items, nextCursor: null });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
  });

  beforeEach(() => {
    pushed.length = 0;
    replaced.length = 0;
    overlay.toasts.length = 0;
    requests = [];
    queryMark = 0;
    handleList = undefined;
    mockParams = {};
    listItems = [
      {
        id: FIRST_ROW_ID,
        kind: "invoice",
        number: "2026-0001",
        status: "issued",
        locked: false,
        settlement: "unpaid",
        overdue: true,
        revision: 1,
        contact: { id: "01930000-0000-7000-8000-000000000201", name: "Beta s.r.o." },
        issuedOn: "2026-10-01",
        dueOn: "2026-10-15",
        total: { amount: "12100.00", currency: "CZK" },
      },
      {
        id: SECOND_ROW_ID,
        kind: "proforma",
        number: null,
        status: "draft",
        locked: false,
        settlement: "unpaid",
        overdue: false,
        revision: 1,
        contact: { id: SECOND_CONTACT_ID, name: "Gamma a.s." },
        issuedOn: "2026-11-20",
        dueOn: "2026-12-04",
        total: { amount: "500.00", currency: "EUR" },
      },
    ];
  });

  afterEach(async () => {
    await act(async () => {
      await Effect.runPromise(Effect.sleep(25));
    });
    await root.render(null);
  });

  afterAll(() => {
    server.stop(true);
    mock.module("../../ui", () => realUi);
  });

  const renderScreen = (ws = makeWorkspace(), width = 360) =>
    root.render(
      <TestWindowDimensions.Provider value={{ width, height: 800, scale: 2, fontScale: 1 }}>
        <TestProviders locale="en" overlay={overlay}>
          <ApiProvider token="test-token" origin={server.url.origin}>
            <WorkspaceProvider workspace={ws} workspaces={[ws]} reload={() => undefined}>
              <DocumentsRoute />
            </WorkspaceProvider>
          </ApiProvider>
        </TestProviders>
      </TestWindowDimensions.Provider>,
    );
  const WIDE = 900;

  const byTestId = (id: string) =>
    Option.getOrUndefined(
      Option.liftPredicate(
        root.container().querySelector(`[data-testid="${id}"]`),
        (node): node is HTMLElement => node instanceof HTMLElement,
      ),
    );
  const within = (scope: HTMLElement | undefined, label: string) =>
    Option.getOrUndefined(
      Arr.findFirst(
        [...(scope?.querySelectorAll("button") ?? [])],
        (node) => node.textContent === label || node.getAttribute("aria-label") === label,
      ),
    );
  const pressed = (id: string) => byTestId(id)?.getAttribute("aria-pressed");
  const tap = (id: string) => act(async () => reactEventHandler(byTestId(id) ?? null, "onClick")());
  const queryOf = (request: string) =>
    EffectRecord.fromEntries(new URL(Str.slice(4)(request), server.url).searchParams);
  const lastQuery = () => queryOf(requests.at(-1) ?? "");
  const isQuery = (expected: Record<string, string>) => (request: string) => {
    const actual = queryOf(request);
    const keys = EffectRecord.keys(expected);
    return (
      EffectRecord.keys(actual).length === keys.length + 1 &&
      Arr.every(keys, (key) => actual[key] === expected[key])
    );
  };
  // A filter change does not cancel the previous fetch, so overlapping requests can reach the
  // server out of order. Match any request since the last satisfied wait, not the last arrival.
  const waitForQuery = (expected: Record<string, string>, label: string) =>
    waitFor(() => Arr.some(requests.slice(queryMark), isQuery(expected)), label).then(() => {
      queryMark = requests.length;
    });

  test("renders documents with formatted amounts, badges and quick create actions", async () => {
    await renderScreen();
    await waitFor(
      () => Str.includes("2026-0001")(root.container().textContent ?? ""),
      "document list loaded",
    );

    const text = root.container().textContent ?? "";
    expect(text).toContain("2026-0001");
    expect(text).toContain("Beta s.r.o.");
    expect(text).toContain("Overdue");
    expect(text).toContain("Draft");
    expect(text).toContain("Gamma a.s.");
    expect(text).toContain("€500.00");
    expect(byTestId(`document-quick-actions-${FIRST_ROW_ID}`)?.getAttribute("aria-label")).toBe(
      "Quick actions for invoice 2026-0001",
    );
    expect(byTestId(`document-quick-actions-${SECOND_ROW_ID}`)).toBeUndefined();

    expect(root.container().querySelector('[data-testid="documents-create-invoice"]')).toBeNull();
    expect(root.container().querySelector('[data-testid="documents-create-proforma"]')).toBeNull();
    expect(
      root.container().querySelector('[data-testid="documents-create-credit-note"]'),
    ).toBeNull();

    const quickCreate = root
      .container()
      .querySelector('[data-testid="documents-quick-create-invoice"]');
    await act(() => {
      reactEventHandler(quickCreate, "onClick")();
    });
    expect(pushed).toEqual(["/w/acme/documents/new/invoice"]);
  });

  test("search input refetches with text query param", async () => {
    await renderScreen();
    await waitFor(() => requests.length > 0, "initial request");

    const searchInput = root.container().querySelector('[data-testid="documents-search-input"]');
    await act(() => {
      reactEventHandler(
        searchInput,
        "onChange",
      )({
        target: { value: "Beta" },
      });
    });

    await waitFor(
      () => Arr.some(requests, (r) => Str.includes("text=Beta")(r)),
      "search query request",
    );
    expect(Arr.some(requests, (r) => Str.includes("text=Beta")(r))).toBe(true);
  });

  test.each(["wide", "compact"] as const)(
    "uses all filters from a document route and clears them together (%s)",
    async (layout) => {
      const href = Routes.toPath(
        {
          _tag: "Documents",
          ws: WS_SLUG,
          query: {
            text: "Gamma + Co",
            kind: "proforma",
            status: "draft",
            settlement: "unpaid",
            overdue: false,
            contact: ContactId.make(SECOND_CONTACT_ID),
            from: IsoDate.make("2026-11-01"),
            to: IsoDate.make("2026-11-30"),
          },
        },
        "/",
      );
      mockParams = EffectRecord.fromEntries(new URL(href, server.url).searchParams);
      mockParams["contact"] = [SECOND_CONTACT_ID, "ignored-duplicate"];

      await renderScreen(makeWorkspace(), layout === "wide" ? WIDE : 360);
      await waitFor(() => row(SECOND_ROW_ID) !== null, "scoped document list");
      expect(row(FIRST_ROW_ID)).toBeNull();
      const query = new URL(Str.slice(4)(requests[0] ?? ""), server.url).searchParams;
      expect(EffectRecord.fromEntries(query)).toEqual({
        text: "Gamma + Co",
        kind: "proforma",
        status: "draft",
        settlement: "unpaid",
        overdue: "false",
        contact: SECOND_CONTACT_ID,
        from: "2026-11-01",
        to: "2026-11-30",
        limit: "50",
      });

      // Contact and period come only from links, so they surface as removable chips.
      const summary =
        layout === "wide"
          ? byTestId("documents-filter-kind")?.textContent
          : byTestId("documents-filters-open-count")?.textContent;
      expect(summary).toBe(layout === "wide" ? "Type: Proforma invoices" : "5");
      expect(byTestId("documents-filter-remove-contact")?.getAttribute("aria-label")).toBe(
        "Remove filter Contact",
      );
      expect(byTestId("documents-filter-remove-period")?.textContent).toBe("Period");
      await tap("documents-filter-remove-period");
      await waitFor(() => lastQuery()["from"] === undefined, "period chip removed");
      expect(lastQuery()).toEqual({
        text: "Gamma + Co",
        kind: "proforma",
        status: "draft",
        settlement: "unpaid",
        overdue: "false",
        contact: SECOND_CONTACT_ID,
        limit: "50",
      });
      expect(byTestId("documents-filter-remove-period")).toBeUndefined();
      if (layout === "wide") {
        await click(button("Clear filters"));
      } else {
        await tap("documents-filters-open");
        await tap("documents-filters-reset");
        await waitForQuery({ text: "Gamma + Co" }, "sheet reset keeps search");
        await click(button("Clear"));
      }
      await waitFor(() => row(FIRST_ROW_ID) !== null, "unfiltered document list");
      expect(lastQuery()).toEqual({ limit: "50" });
    },
  );

  test("wide layout uses an inline bar with picker pills, an overdue toggle and clear", async () => {
    await renderScreen(makeWorkspace(), WIDE);
    await waitFor(() => row(FIRST_ROW_ID) !== null, "wide list loaded");
    expect(byTestId("documents-filters-open")).toBeUndefined();
    expect(byTestId("documents-quick-filters")).toBeUndefined();
    expect(button("Clear filters")).toBeUndefined();
    expect(byTestId("documents-filter-kind")?.textContent).toBe("Type: All");
    expect(pressed("documents-filter-kind")).toBe("false");

    const pick = async (pill: string, choice: string) => {
      expect(byTestId(pill)?.getAttribute("aria-expanded")).toBe("false");
      await tap(pill);
      expect(byTestId(pill)?.getAttribute("aria-expanded")).toBe("true");
      const sheet = byTestId(`${pill}-sheet`);
      expect(sheet).toBeDefined();
      await click(within(sheet, choice));
      expect(byTestId(`${pill}-sheet`)).toBeUndefined();
    };
    await pick("documents-filter-kind", "Invoices");
    await pick("documents-filter-status", "Issued");
    await pick("documents-filter-settlement", "Paid");
    await waitForQuery({ kind: "invoice", status: "issued", settlement: "paid" }, "picker query");
    expect(byTestId("documents-filter-kind")?.textContent).toBe("Type: Invoices");
    expect(byTestId("documents-filter-status")?.textContent).toBe("Status: Issued");
    expect(byTestId("documents-filter-settlement")?.textContent).toBe("Payment: Paid");
    expect(pressed("documents-filter-kind")).toBe("true");

    await tap("documents-filter-status");
    await click(within(byTestId("documents-filter-status-sheet"), "Close"));
    expect(byTestId("documents-filter-status-sheet")).toBeUndefined();

    expect(byTestId("documents-filter-overdue")?.getAttribute("data-tone")).toBe("overdue");
    await tap("documents-filter-overdue");
    expect(pressed("documents-filter-overdue")).toBe("true");
    await waitForQuery(
      { kind: "invoice", status: "issued", settlement: "paid", overdue: "true" },
      "overdue query",
    );
    await tap("documents-filter-overdue");
    await waitForQuery({ kind: "invoice", status: "issued", settlement: "paid" }, "overdue off");

    await click(button("Clear filters"));
    await waitForQuery({}, "cleared wide filters");
    expect(byTestId("documents-filter-kind")?.textContent).toBe("Type: All");
    expect(button("Clear filters")).toBeUndefined();
  });

  test("compact layout pairs search with a filters sheet, quick chips and removable chips", async () => {
    await renderScreen();
    await waitFor(() => row(FIRST_ROW_ID) !== null, "compact list loaded");
    expect(byTestId("documents-filter-kind")).toBeUndefined();
    expect(byTestId("documents-filters-open")?.getAttribute("aria-label")).toBe("Filters");
    expect(byTestId("documents-filters-open-count")).toBeUndefined();

    await act(() => {
      reactEventHandler(
        byTestId("documents-search-input") ?? null,
        "onChange",
      )({
        target: { value: "Beta" },
      });
    });
    await waitForQuery({ text: "Beta" }, "compact search");
    await click(button("Clear"));
    await waitForQuery({}, "search cleared");
    expect(button("Clear")).toBeUndefined();

    await tap("documents-quick-unpaid");
    await tap("documents-quick-overdue");
    await tap("documents-quick-draft");
    await tap("documents-quick-proforma");
    await waitForQuery(
      { settlement: "unpaid", overdue: "true", status: "draft", kind: "proforma" },
      "quick filters on",
    );
    expect(byTestId("documents-filters-open-count")?.textContent).toBe("4");
    expect(pressed("documents-quick-overdue")).toBe("true");
    expect(byTestId("documents-quick-overdue")?.getAttribute("data-tone")).toBe("overdue");
    await tap("documents-quick-proforma");
    await waitForQuery({ settlement: "unpaid", overdue: "true", status: "draft" }, "toggle off");
    expect(pressed("documents-quick-proforma")).toBe("false");
    expect(byTestId("documents-filters-open-count")?.textContent).toBe("3");

    await tap("documents-filters-open");
    const sheet = byTestId("documents-filters-sheet");
    expect(sheet).toBeDefined();
    await click(within(sheet, "Invoices"));
    await click(within(sheet, "Partially paid"));
    await waitForQuery(
      { settlement: "partially_paid", overdue: "true", status: "draft", kind: "invoice" },
      "sheet edits",
    );
    expect(pressed("documents-quick-unpaid")).toBe("false");
    const kindChip = byTestId("documents-filter-remove-kind");
    expect(kindChip?.textContent).toBe("Invoices");
    expect(kindChip?.getAttribute("aria-label")).toBe("Remove filter Invoices");
    expect(kindChip?.getAttribute("data-kind")).toBe("remove");
    expect(byTestId("documents-filter-remove-settlement")?.textContent).toBe("Partially paid");
    expect(byTestId("documents-filter-remove-status")).toBeUndefined();
    const strip = [...(byTestId("documents-quick-filters")?.children ?? [])];
    expect(strip[0]?.getAttribute("data-testid")).toBe("documents-filter-remove-kind");
    await waitFor(
      () => byTestId("documents-filters-apply")?.textContent === "Show 2 documents",
      "exact result count",
    );

    await tap("documents-filter-remove-kind");
    await waitForQuery(
      { settlement: "partially_paid", overdue: "true", status: "draft" },
      "removed kind chip",
    );
    expect(byTestId("documents-filter-remove-kind")).toBeUndefined();

    await tap("documents-filters-reset");
    await waitForQuery({}, "sheet reset");
    expect(byTestId("documents-filters-reset")).toBeUndefined();
    expect(byTestId("documents-filters-open-count")).toBeUndefined();
    await tap("documents-filters-apply");
    expect(byTestId("documents-filters-sheet")).toBeUndefined();

    await tap("documents-filters-open");
    await click(within(byTestId("documents-filters-sheet"), "Close"));
    expect(byTestId("documents-filters-sheet")).toBeUndefined();
  });

  test.each(["route query", "workspace"] as const)(
    "a late first page cannot replace results after a %s change",
    async (change) => {
      const request = holdRequests();
      mockParams = { text: "Beta" };
      await renderScreen();
      const earlier = await request(0);

      if (change === "route query") {
        mockParams = { contact: SECOND_CONTACT_ID };
        await renderScreen();
      } else {
        await renderScreen({ ...makeWorkspace(), id: OTHER_WS_ID, slug: OTHER_WS_SLUG });
      }
      const current = await request(1);
      expect(current.url.pathname).toContain(change === "workspace" ? OTHER_WS_ID : WS_ID);
      expect(current.url.searchParams.get("contact")).toBe(
        change === "route query" ? SECOND_CONTACT_ID : null,
      );
      await current.respond(listItems.slice(1));
      await waitFor(() => row(SECOND_ROW_ID) !== null, "new list results");

      await earlier.respond(listItems.slice(0, 1), "old-cursor");
      expect(row(FIRST_ROW_ID)).toBeNull();
      expect(row(SECOND_ROW_ID)).not.toBeNull();
      expect(button("Load more")).toBeUndefined();
    },
  );

  test.each(["filter", "workspace"] as const)(
    "drops a pending continuation when the %s changes",
    async (change) => {
      const request = holdRequests();
      await renderScreen();
      const first = await request(0);
      await first.respond(listItems.slice(0, 1), "old-cursor");
      await waitFor(() => row(FIRST_ROW_ID) !== null, "initial document page");
      await click(button("Load more"));
      const earlier = await request(1);
      expect(earlier.url.searchParams.get("cursor")).toBe("old-cursor");

      if (change === "workspace") {
        await renderScreen({ ...makeWorkspace(), id: OTHER_WS_ID, slug: OTHER_WS_SLUG });
      } else {
        const search = root.container().querySelector('[data-testid="documents-search-input"]');
        await act(() => {
          reactEventHandler(
            search,
            "onChange",
          )({
            target: { value: "Gamma" },
          });
        });
      }

      expect(row(FIRST_ROW_ID)).toBeNull();
      const current = await request(2);
      expect(current.url.pathname).toContain(change === "workspace" ? OTHER_WS_ID : WS_ID);
      expect(current.url.searchParams.get("text")).toBe(change === "filter" ? "Gamma" : null);
      expect(current.url.searchParams.has("cursor")).toBe(false);
      await current.respond(listItems.slice(1), "current-cursor");
      await waitFor(() => row(SECOND_ROW_ID) !== null, "current document page");
      await click(button("Load more"));
      const next = await request(3);
      expect(next.url.searchParams.get("cursor")).toBe("current-cursor");

      if (change === "workspace") await earlier.fail();
      else await earlier.respond(listItems.slice(0, 1), "stale-cursor");
      expect(button("Load more")?.disabled).toBe(true);
      expect(overlay.toasts).toEqual([]);
      expect(row(FIRST_ROW_ID)).toBeNull();

      await next.respond([]);
      await waitFor(() => button("Load more") === undefined, "current last page");
      expect(row(SECOND_ROW_ID)).not.toBeNull();
    },
  );

  test("a refresh during load more preserves the requested second page", async () => {
    const request = holdRequests();
    await renderScreen();
    await (await request(0)).respond(listItems.slice(0, 1), "old");
    await waitFor(() => row(FIRST_ROW_ID) !== null, "first document");
    await click(button("Load more"));
    const pending = await request(1);
    await click(button("Refresh screen"));
    await (await request(2)).respond(listItems.slice(0, 1), "new");
    const replacement = await request(3);
    expect(replacement.url.searchParams.get("cursor")).toBe("new");
    await replacement.respond(listItems.slice(1));
    await pending.respond([]);
    await waitFor(() => row(SECOND_ROW_ID) !== null, "replacement second page");
    expect(requests).toHaveLength(4);
  });

  test("refresh replays the displayed pages without appending unseen pages", async () => {
    const request = holdRequests();
    await renderScreen();
    await (await request(0)).respond(listItems.slice(0, 1), "second");
    await waitFor(() => row(FIRST_ROW_ID) !== null, "first document");
    await click(button("Load more"));
    await (await request(1)).respond(listItems.slice(1), "third");
    await waitFor(() => row(SECOND_ROW_ID) !== null, "second document");

    const replay = async (index: number) => {
      await click(button("Refresh screen"));
      const first = await request(index);
      expect(first.url.searchParams.get("cursor")).toBeNull();
      await first.respond(listItems.slice(0, 1), "next");
      const second = await request(index + 1);
      expect(second.url.searchParams.get("cursor")).toBe("next");
      await second.respond(listItems.slice(1), "unseen");
      await waitFor(() => button("Load more")?.disabled === false, "refresh settled");
      expect(requests).toHaveLength(index + 2);
    };
    await replay(2);
    await replay(4);
    await click(button("Refresh screen"));
    await (await request(6)).respond(listItems.slice(0, 1));
    await waitFor(() => row(SECOND_ROW_ID) === null, "the cursor chain shrank");
    await click(button("Refresh screen"));
    await (await request(7)).respond(listItems.slice(0, 1), "next");
    await waitFor(() => button("Load more")?.disabled === false, "one refreshed page");
    expect(requests).toHaveLength(8);
  });

  test("a failed current continuation can retry the same cursor", async () => {
    const request = holdRequests();
    await renderScreen();
    const first = await request(0);
    await first.respond(listItems.slice(0, 1), "retry-cursor");
    await waitFor(() => row(FIRST_ROW_ID) !== null, "initial document page");

    await click(button("Load more"));
    const failed = await request(1);
    await failed.fail();
    await waitFor(() => overlay.toasts.length === 1, "load-more error toast");
    expect(row(FIRST_ROW_ID)).not.toBeNull();
    expect(button("Load more")?.disabled).toBe(false);

    await click(button("Load more"));
    const retry = await request(2);
    expect(retry.url.searchParams.get("cursor")).toBe("retry-cursor");
    await retry.respond(listItems.slice(1));
    await waitFor(() => row(SECOND_ROW_ID) !== null, "retried continuation");
    expect(row(FIRST_ROW_ID)).not.toBeNull();
    expect(button("Load more")).toBeUndefined();
  });

  test("accountant role sees read-only banner and no quick-create controls", async () => {
    await renderScreen(makeWorkspace("accountant"));
    await waitFor(
      () => Str.includes("2026-0001")(root.container().textContent ?? ""),
      "accountant list loaded",
    );
    expect(
      root.container().querySelector('[data-testid="documents-quick-create-invoice"]'),
    ).toBeNull();
    expect(root.container().querySelector('[data-testid="documents-create-invoice"]')).toBeNull();
    expect(byTestId(`document-quick-actions-${FIRST_ROW_ID}`)).toBeUndefined();
    expect(root.container().textContent ?? "").toContain("not change it");
  });
});
