import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { DocumentInput } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import type { PageContext, PageReturn } from "../../src/app/page";
import * as Remote from "../../src/app/remote";
import * as Documents from "../../src/page/documents/documents.etsx";
import { DocumentSummaryData } from "../../src/page/documents/shared.etsx";
import { mockWire, run } from "../public/wire";
import { ctxFor, renderPath, WS } from "../support";
import { queuedIntent, runCommand } from "./fixtures";

const items = Effect.runSync(
  Schema.decodeEffect(Schema.Array(DocumentSummaryData))([
    {
      id: "0193a000-0000-7000-8000-000000000601",
      kind: "invoice",
      number: "2026-0041",
      status: "issued",
      locked: false,
      settlement: "unpaid",
      overdue: true,
      revision: 1,
      contact: { id: "0193a000-0000-7000-8000-000000000201", name: "Alza.cz a.s." },
      issuedOn: "2026-10-15",
      dueOn: "2026-10-29",
      total: { amount: BigDecimal.fromBigInt(87120n), currency: "CZK" },
    },
  ]),
);

const pendingDraftId = "0193a000-0000-7000-8000-000000000611";
const pendingInput = Effect.runSync(
  Schema.decodeEffect(DocumentInput)({
    kind: "invoice",
    contact: "0193a000-0000-7000-8000-000000000201",
    lines: [{ description: "Saved offline draft" }],
  }),
);

const pendingBadgePattern = /data-pending/g;

const loadedMessage = (seq: Remote.Seq) =>
  Documents.Message.Loaded({ seq, data: { items, nextCursor: "c1", pending: [] }, append: false });

const loadedFrom = (route: Documents.Route, ctx: PageContext): Documents.Model => {
  const { model } = Documents.init(route, ctx);
  return Documents.update(model, loadedMessage(Remote.seqOf(model.list)), ctx).model;
};

const applyLiveSearch = (model: Documents.Model, ctx: PageContext, value: string) => {
  const typed = Documents.update(model, Documents.Message.ChangedSearch({ value }), ctx);
  const applied = Documents.update(typed.model, Documents.Message.DebouncedSearch(), ctx);
  return Documents.update(applied.model, loadedMessage(Remote.seqOf(applied.model.list)), ctx)
    .model;
};

type Reply = PageReturn<Documents.Model, Documents.Message>;

// RunApi commands are told apart by their group key, the JSON of the API call's name.
const LOAD = '{"name":"LoadDocuments"}';

const commandLabels = (reply: Reply) =>
  Arr.map(reply.commands ?? [], (command) => `${command._tag}:${command.groupKey ?? command.name}`);

// The URL the reply writes with a history replace, which keeps the page mounted.
const replacedPath = (reply: Reply) => {
  if (reply.outMessage?._tag !== "Navigate" || !reply.outMessage.replace)
    throw new Error("Expected a replace navigation");
  return reply.outMessage.path;
};

const navigatedQuery = (reply: Reply) => {
  if (reply.outMessage?._tag !== "Navigate") throw new Error("Expected a navigation intent");
  return EffectRecord.fromEntries(
    new URL(reply.outMessage.path, "https://kvitbit.test").searchParams,
  );
};

// Runs the reply's LoadDocuments command against a stub server and returns its query string.
const requestedQuery = async (reply: Reply) => {
  const load = Arr.findLast(reply.commands ?? [], (command) => command.groupKey === LOAD);
  const requests: Array<URL> = [];
  const wire = mockWire((request) => {
    requests.push(new URL(request.url));
    return Response.json({ items: [], nextCursor: null });
  });
  await load.pipe(Option.getOrUndefined, run).finally(() => wire.mockRestore());
  const [sent] = requests;
  if (requests.length !== 1 || sent === undefined) throw new Error("Expected one list request");
  return EffectRecord.fromEntries(sent.searchParams);
};

describe("Documents list page (Screen 09)", () => {
  const route: Documents.Route = { _tag: "Documents", ws: WS, query: {} };

  test("init starts loading and computes localized titles", () => {
    const ctxCs = ctxFor({ route, locale: "cs" });
    const ctxEn = ctxFor({ route, locale: "en" });
    const res = Documents.init(route, ctxCs);
    expect(res.model.list._tag).toBe("Loading");
    expect(res.commands?.length).toBe(2);
    expect(Documents.title(res.model, ctxCs)).toBe("Doklady");
    expect(Documents.title(res.model, ctxEn)).toBe("Documents");
  });

  test("stale-seq safety and cursor pagination append", () => {
    const ctx = ctxFor({ route });
    const { model } = Documents.init(route, ctx);
    const stale = Documents.update(
      model,
      Documents.Message.Loaded({
        seq: 42,
        data: { items, nextCursor: "c1", pending: [] },
        append: false,
      }),
      ctx,
    );
    expect(stale.model.list._tag).toBe("Loading");

    const loaded = Documents.update(
      stale.model,
      Documents.Message.Loaded({
        seq: 1,
        data: { items, nextCursor: "c1", pending: [] },
        append: false,
      }),
      ctx,
    );
    expect(loaded.model.list._tag).toBe("Loaded");

    const more = Documents.update(loaded.model, Documents.Message.ClickedLoadMore(), ctx);
    expect(more.model.list._tag).toBe("Refreshing");
    expect(more.commands?.length).toBe(1);

    const appended = Documents.update(
      more.model,
      Documents.Message.Loaded({
        seq: 2,
        data: { items, nextCursor: null, pending: [] },
        append: true,
      }),
      ctx,
    );
    expect(appended.model.list._tag).toBe("Loaded");
    if (appended.model.list._tag !== "Loaded")
      throw new Error("Expected an appended document list");
    expect(appended.model.list.data.items.length).toBe(2);
    expect(appended.model.list.data.nextCursor).toBeNull();
  });

  test("a cache change during pagination keeps shown pages while refreshing them", () => {
    const ctx = ctxFor({ route });
    const loaded = loadedFrom(route, ctx);
    const more = Documents.update(loaded, Documents.Message.ClickedLoadMore(), ctx);
    const changed = Documents.update(more.model, Documents.Message.CacheChanged(), ctx);
    expect(changed.model.cacheDirty).toBe(true);

    const appended = Documents.update(
      changed.model,
      Documents.Message.Loaded({
        seq: Remote.seqOf(changed.model.list),
        data: { items, nextCursor: null, pending: [] },
        append: true,
      }),
      ctx,
    );
    expect(appended.model.list._tag).toBe("Refreshing");
    expect(Remote.dataOf(appended.model.list)?.items).toHaveLength(2);
    expect(appended.model.cacheDirty).toBe(false);
    expect(appended.commands).toHaveLength(1);
  });

  test("typing debounces a keyed live search and reloads in place", async () => {
    const ctx = ctxFor({ route });
    const loaded = loadedFrom(route, ctx);

    const typed = Documents.update(loaded, Documents.Message.ChangedSearch({ value: "Al" }), ctx);
    expect(typed.outMessage).toBeUndefined();
    expect(typed.model.searchInput).toBe("Al");
    expect(typed.model.list).toEqual(loaded.list);
    expect(commandLabels(typed)).toEqual(["Effect:documents.search"]);
    // Each keystroke issues the same switch-mode command, which restarts the 250 ms timer.
    const retyped = Documents.update(
      typed.model,
      Documents.Message.ChangedSearch({ value: "Alza" }),
      ctx,
    );
    expect(commandLabels(retyped)).toEqual(["Effect:documents.search"]);
    const started = performance.now();
    expect(await run(retyped.commands?.[0])).toEqual(Documents.Message.DebouncedSearch());
    expect(performance.now() - started).toBeGreaterThanOrEqual(240);

    const applied = Documents.update(retyped.model, Documents.Message.DebouncedSearch(), ctx);
    expect(replacedPath(applied)).toBe(`/w/${WS}/documents?text=Alza`);
    expect(applied.model.route.query).toEqual({ text: "Alza" });
    expect(applied.model.list._tag).toBe("Refreshing");
    expect(Remote.dataOf(applied.model.list)?.items.length).toBe(1);
    expect(commandLabels(applied)).toEqual([`Interrupt:${LOAD}`, `Effect:${LOAD}`]);
    expect(await requestedQuery(applied)).toEqual({ limit: "25", text: "Alza" });

    // A reply to the superseded load is ignored; the live one lands.
    const stale = Documents.update(applied.model, loadedMessage(1), ctx);
    expect(stale.model.list._tag).toBe("Refreshing");
    const fresh = Documents.update(
      applied.model,
      loadedMessage(Remote.seqOf(applied.model.list)),
      ctx,
    );
    expect(fresh.model.list._tag).toBe("Loaded");

    // Whitespace-only edits change nothing that is applied.
    const padded = Documents.update(
      fresh.model,
      Documents.Message.ChangedSearch({ value: " Alza " }),
      ctx,
    );
    const unchanged = Documents.update(padded.model, Documents.Message.DebouncedSearch(), ctx);
    expect(unchanged.model).toEqual(padded.model);
    expect(unchanged.outMessage).toBeUndefined();
    expect(unchanged.commands ?? []).toEqual([]);
  });

  test("clearing the search box reloads the unfiltered list", async () => {
    const searched: Documents.Route = { ...route, query: { text: "Alza" } };
    const ctx = ctxFor({ route: searched });
    const loaded = loadedFrom(searched, ctx);
    const cleared = Documents.update(loaded, Documents.Message.ChangedSearch({ value: "" }), ctx);
    const applied = Documents.update(cleared.model, Documents.Message.DebouncedSearch(), ctx);
    expect(replacedPath(applied)).toBe(`/w/${WS}/documents`);
    expect(applied.model.route.query).toEqual({});
    expect(applied.model.list._tag).toBe("Refreshing");
    expect(await requestedQuery(applied)).toEqual({ limit: "25" });
  });

  test("Enter applies the search at once and cancels the pending debounce", async () => {
    const ctx = ctxFor({ route });
    const loaded = loadedFrom(route, ctx);
    const typed = Documents.update(loaded, Documents.Message.ChangedSearch({ value: "Alza" }), ctx);
    const submitted = Documents.update(typed.model, Documents.Message.SubmittedSearch(), ctx);
    expect(replacedPath(submitted)).toBe(`/w/${WS}/documents?text=Alza`);
    expect(submitted.model.route.query).toEqual({ text: "Alza" });
    expect(commandLabels(submitted)).toEqual([
      "Interrupt:documents.search",
      `Interrupt:${LOAD}`,
      `Effect:${LOAD}`,
    ]);
    expect(await requestedQuery(submitted)).toEqual({ limit: "25", text: "Alza" });
    // A timer that fired anyway finds the search already applied.
    const late = Documents.update(submitted.model, Documents.Message.DebouncedSearch(), ctx);
    expect(late.model).toEqual(submitted.model);
    expect(late.commands ?? []).toEqual([]);
  });

  test("clear filters reloads in place when only the search text is applied", async () => {
    const ctx = ctxFor({ route });
    const live = applyLiveSearch(loadedFrom(route, ctx), ctx, "Alza");
    const typing = Documents.update(live, Documents.Message.ChangedSearch({ value: "Alzab" }), ctx);
    const cleared = Documents.update(typing.model, Documents.Message.ClickedClearFilters(), ctx);
    expect(replacedPath(cleared)).toBe(`/w/${WS}/documents`);
    expect(cleared.model.searchInput).toBe("");
    expect(cleared.model.route.query).toEqual({});
    expect(cleared.model.list._tag).toBe("Refreshing");
    expect(commandLabels(cleared)).toEqual([
      "Interrupt:documents.search",
      `Interrupt:${LOAD}`,
      `Effect:${LOAD}`,
    ]);
    expect(await requestedQuery(cleared)).toEqual({ limit: "25" });

    const filtered: Documents.Route = { ...route, query: { status: "issued", text: "Alza" } };
    const filteredCtx = ctxFor({ route: filtered });
    const navigated = Documents.update(
      loadedFrom(filtered, filteredCtx),
      Documents.Message.ClickedClearFilters(),
      filteredCtx,
    );
    expect(navigated.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/documents`,
      replace: true,
    });
    expect(navigated.commands ?? []).toEqual([]);
  });

  test("a text-only URL change keeps the page mounted", async () => {
    const at = (query: Documents.Route["query"]) =>
      Documents.instanceKey(ctxFor({ route: { ...route, query } }));
    expect(at({ text: "Alza" })).toBe(at({}));
    expect(at({ status: "issued", text: "Alza" })).toBe(at({ status: "issued" }));
    expect(at({ status: "issued" })).not.toBe(at({}));
    expect(at({ kind: "invoice" })).not.toBe(at({}));

    const [subscription] = Documents.subscriptions(
      ctxFor({ route: { ...route, query: { text: "Alza" } } }),
    );
    const [unfiltered] = Documents.subscriptions(ctxFor({ route }));
    expect(subscription?.key).not.toBe(unfiltered?.key);
    if (subscription === undefined) throw new Error("Expected a URL text subscription");
    const emitted = await subscription.stream.pipe(Stream.runCollect, Effect.runPromise);
    expect(Arr.fromIterable(emitted)).toEqual([Documents.Message.ChangedUrlText({ text: "Alza" })]);
  });

  test("a URL that drops or changes the text re-applies it in place", async () => {
    const ctx = ctxFor({ route });
    const live = applyLiveSearch(loadedFrom(route, ctx), ctx, "Alza");

    // The page's own URL write comes back as the text it already applied.
    const echoed = Documents.update(live, Documents.Message.ChangedUrlText({ text: "Alza" }), ctx);
    expect(echoed.model).toEqual(live);
    expect(echoed.commands ?? []).toEqual([]);
    expect(echoed.outMessage).toBeUndefined();

    // The All tab links to the unfiltered path, which keeps the page mounted.
    const dropped = Documents.update(live, Documents.Message.ChangedUrlText({ text: "" }), ctx);
    expect(dropped.outMessage).toBeUndefined();
    expect(dropped.model.searchInput).toBe("");
    expect(dropped.model.route.query).toEqual({});
    expect(dropped.model.list._tag).toBe("Refreshing");
    expect(await requestedQuery(dropped)).toEqual({ limit: "25" });

    const changed = Documents.update(
      live,
      Documents.Message.ChangedUrlText({ text: "Nordic" }),
      ctx,
    );
    expect(changed.model.searchInput).toBe("Nordic");
    expect(await requestedQuery(changed)).toEqual({ limit: "25", text: "Nordic" });
  });

  test("filters, pagination and retry follow the live search", async () => {
    const ctx = ctxFor({ route });
    const live = applyLiveSearch(loadedFrom(route, ctx), ctx, "Alza");
    const pending = Documents.update(
      live,
      Documents.Message.ChangedSearch({ value: "Nordic" }),
      ctx,
    );

    // Filters remount the page, so they carry what is typed even before the debounce fires.
    const status = Documents.update(
      pending.model,
      Documents.Message.SelectedStatus({ value: "issued" }),
      ctx,
    );
    expect(navigatedQuery(status)).toEqual({ status: "issued", text: "Nordic" });
    const settlement = Documents.update(
      pending.model,
      Documents.Message.SelectedSettlement({ value: "paid" }),
      ctx,
    );
    expect(navigatedQuery(settlement)).toEqual({ settlement: "paid", text: "Nordic" });
    const overdue = Documents.update(
      live,
      Documents.Message.ToggledOverdue({ checked: true }),
      ctx,
    );
    expect(navigatedQuery(overdue)).toEqual({ overdue: "true", text: "Alza" });

    // The next page and a retry belong to the applied query the current rows came from.
    const more = Documents.update(live, Documents.Message.ClickedLoadMore(), ctx);
    expect(more.model.list._tag).toBe("Refreshing");
    expect(await requestedQuery(more)).toEqual({ cursor: "c1", limit: "25", text: "Alza" });
    const retried = Documents.update(live, Documents.Message.ClickedRetry(), ctx);
    expect(await requestedQuery(retried)).toEqual({ limit: "25", text: "Alza" });

    // While a search refreshes the rows, their cursor belongs to the old query.
    const refreshing = Documents.update(pending.model, Documents.Message.DebouncedSearch(), ctx);
    const ignored = Documents.update(refreshing.model, Documents.Message.ClickedLoadMore(), ctx);
    expect(ignored.model).toEqual(refreshing.model);
    expect(ignored.commands ?? []).toEqual([]);
  });

  test("offers import when an owner has no documents or filters", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = Documents.init(route, ctx);
    const loaded = Documents.update(
      model,
      Documents.Message.Loaded({
        seq: 1,
        data: { items: [], nextCursor: null, pending: [] },
        append: false,
      }),
      ctx,
    );
    const fixture = Html.component({
      name: "EmptyDocumentsFixture",
      model: Schema.Null,
      message: Documents.Message,
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => renderActions(h, Documents.view(loaded.model, ctx, createSend(Symbol("test")))),
    });
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
    expect(html).toContain("New invoice");
    expect(html).toContain(`href="/w/${WS}/settings/import-data"`);
  });

  test("marks rows with queued edits and counts queued creates, keeping confirmed values", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const row = items[0];
    if (row === undefined) throw new Error("Expected a sample row");
    const pending = [
      {
        intentId: "intent-1",
        kind: "documents.editDraft" as const,
        targetId: row.id,
        attention: false,
      },
      {
        intentId: "intent-2",
        kind: "documents.createDraft" as const,
        targetId: null,
        attention: true,
      },
    ];
    const { model } = Documents.init(route, ctx);
    const loaded = Documents.update(
      model,
      Documents.Message.Loaded({
        seq: 1,
        data: { items, nextCursor: null, pending },
        append: false,
      }),
      ctx,
    );
    const fixture = Html.component({
      name: "PendingDocumentsFixture",
      model: Schema.Null,
      message: Documents.Message,
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => renderActions(h, Documents.view(loaded.model, ctx, createSend(Symbol("test")))),
    });
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
    expect(
      Fn.pipe(
        html,
        Str.match(pendingBadgePattern),
        Option.map((m) => m.length),
      ),
    ).toEqual(Option.some(2));
    expect(html).toContain("Waiting to sync");
    expect(html).toContain("Needs attention");
    expect(html).toContain(`data-testid="document-row-actions-${row.id}"`);
    expect(Remote.dataOf(loaded.model.list)?.items).toEqual(items);
  });

  test("an empty list still shows queued draft creates", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const pending = [
      {
        intentId: "intent-9",
        kind: "documents.createDraft" as const,
        targetId: null,
        attention: false,
      },
    ];
    const { model } = Documents.init(route, ctx);
    const loaded = Documents.update(
      model,
      Documents.Message.Loaded({
        seq: 1,
        data: { items: [], nextCursor: null, pending },
        append: false,
      }),
      ctx,
    );
    const fixture = Html.component({
      name: "EmptyPendingFixture",
      model: Schema.Null,
      message: Documents.Message,
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => renderActions(h, Documents.view(loaded.model, ctx, createSend(Symbol("test")))),
    });
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
    expect(html).toContain("Waiting to sync");
    expect(html).toContain("New invoice");
  });

  test("lists pending creates with a link that reopens their editor", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const { model, commands } = Documents.init(route, ctx);
    const create = {
      ...queuedIntent({ kind: "documents.createDraft", targetId: null, id: pendingDraftId }),
      payload: Effect.runSync(Schema.encodeEffect(Schema.toCodecJson(DocumentInput))(pendingInput)),
    };
    const message = await runCommand({
      commands: Arr.filter(
        commands ?? [],
        (command) => command.groupKey === '{"name":"LoadPendingDrafts"}',
      ),
      store: { outbox: () => Effect.succeed([create]) },
    });
    expect(message).toMatchObject({
      _tag: "LoadedPendingDrafts",
      items: [{ intentId: pendingDraftId, input: pendingInput }],
    });
    const loaded = Documents.update(model, message, ctx);
    const fixture = Html.component({
      name: "ReopenPendingDraftFixture",
      model: Schema.Null,
      message: Documents.Message,
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => renderActions(h, Documents.view(loaded.model, ctx, createSend(Symbol("test")))),
    });
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
    expect(html).toContain("Drafts on this device");
    expect(html).toContain("Continue editing");
    expect(html).toContain(`/w/${WS}/documents/new/invoice?pending=${pendingDraftId}`);
  });

  test("renders cs and en via SSR with zero-CLS skeleton table", async () => {
    const cs = await renderPath(`/w/${WS}/documents`, { locale: "cs" });
    expect(cs.html).toContain("Doklady");
    expect(cs.html).toContain("kb-skeleton");
    const en = await renderPath(`/w/${WS}/documents`, { locale: "en" });
    expect(en.html).toContain("Documents");
    expect(en.html).toContain("New invoice");
  });
});
