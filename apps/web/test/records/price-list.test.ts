import { describe, expect, test } from "bun:test";
import { HtmlServer } from "@effect/ui/html";
import { PreconditionFailed } from "@kvitbit/api-contract";
import { PriceListItemView } from "@kvitbit/domain";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { definePage } from "../../src/app/page";
import * as PriceList from "../../src/page/records/price-list";
import type { PriceListItemRecord } from "../../src/page/records/shared";
import { queuedIntent, queuingStore, type RecordedWrite, runCommand } from "../documents/fixtures";
import { ctxFor, renderPath, WS } from "../support";
import { testRunApi } from "../support/local-store";

const SAMPLE_ITEM: PriceListItemRecord = {
  id: "0193a000-0000-7000-8000-000000000301",
  name: "UX & produktový design",
  description: "Návrh rozhraní",
  unit: "hod",
  unitPrice: "1850.00",
  currency: "CZK",
  vat: "standard",
  archived: false,
  revision: 1,
};

describe("PriceList page TEA", () => {
  test("init loads items, shows shimmer skeleton while loading, and enforces stale-seq safety", () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const ctxCs = ctxFor({ route, locale: "cs" });
    const ctxEn = ctxFor({ route, locale: "en" });
    let { model, commands } = PriceList.init(route, ctxCs);
    expect(model.items._tag).toBe("Loading");
    expect(commands?.length).toBe(1);
    expect(PriceList.title(model, ctxCs)).toBe("Ceník");
    expect(PriceList.title(model, ctxEn)).toBe("Price list");

    // Toggle archived bumps seq to 2
    model = PriceList.update(
      model,
      PriceList.Message.ToggledIncludeArchived({ checked: true }),
      ctxCs,
    ).model;

    // Late seq 1 response ignored
    model = PriceList.update(
      model,
      PriceList.Message.LoadedItems({ seq: 1, items: [] }),
      ctxCs,
    ).model;
    expect(model.items._tag).toBe("Loading");

    // Current seq 2 response applied
    model = PriceList.update(
      model,
      PriceList.Message.LoadedItems({ seq: 2, items: [SAMPLE_ITEM] }),
      ctxCs,
    ).model;
    expect(model.items._tag).toBe("Loaded");
    if (model.items._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(model.items.data).toHaveLength(1);
  });

  test("clearing an applied search navigates back to the unfiltered list at once", () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS, text: "design" };
    const ctx = ctxFor({ route });
    const { model } = PriceList.init(route, ctx);
    expect(model.search).toBe("design");

    const cleared = PriceList.update(model, PriceList.Message.ClearedSearch(), ctx);
    expect(cleared.model.search).toBe("");
    expect(cleared.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/price-list`,
      replace: false,
    });

    const unfiltered: PriceList.Route = { _tag: "PriceList", ws: WS };
    const unfilteredCtx = ctxFor({ route: unfiltered });
    let idle = PriceList.init(unfiltered, unfilteredCtx).model;
    // Toggling archived changes no URL, so a clear of unsubmitted text must not navigate.
    idle = PriceList.update(
      idle,
      PriceList.Message.ToggledIncludeArchived({ checked: true }),
      unfilteredCtx,
    ).model;
    idle = PriceList.update(
      idle,
      PriceList.Message.ChangedSearch({ value: "draft" }),
      unfilteredCtx,
    ).model;
    const noop = PriceList.update(idle, PriceList.Message.ClearedSearch(), unfilteredCtx);
    expect(noop.model.search).toBe("");
    expect(noop.model.includeArchived).toBe(true);
    expect(noop.outMessage).toBeUndefined();
    expect(noop.commands ?? []).toEqual([]);
  });

  test("create/edit validation and save flow updates list optimistically on success", () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const ctx = ctxFor({ route });
    let { model } = PriceList.init(route, ctx);
    model = PriceList.update(
      model,
      PriceList.Message.LoadedItems({ seq: 1, items: [] }),
      ctx,
    ).model;

    model = PriceList.update(model, PriceList.Message.ClickedNew(), ctx).model;
    expect(model.editor).not.toBeNull();

    // Empty name blocked
    const bad = PriceList.update(model, PriceList.Message.SubmittedEditor(), ctx);
    expect(bad.commands ?? []).toHaveLength(0);
    expect(bad.model.editor?.error).not.toBeNull();

    // Valid name + price submits command
    model = PriceList.update(
      model,
      PriceList.Message.ChangedField({ field: "name", value: "Design sprint" }),
      ctx,
    ).model;
    model = PriceList.update(
      model,
      PriceList.Message.ChangedField({ field: "unitPrice", value: "25000" }),
      ctx,
    ).model;
    const ok = PriceList.update(model, PriceList.Message.SubmittedEditor(), ctx);
    expect(ok.commands?.length).toBe(1);
    expect(ok.model.editor?.saving).toBe(true);

    const saved = PriceList.update(
      ok.model,
      PriceList.Message.SavedItem({ item: SAMPLE_ITEM }),
      ctx,
    );
    expect(saved.model.editor).toBeNull();
    expect(saved.outMessage?._tag).toBe("Toast");
    if (saved.model.items._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(saved.model.items.data).toHaveLength(1);
  });

  test("archive flow removes item when includeArchived is false", () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const ctx = ctxFor({ route });
    let { model } = PriceList.init(route, ctx);
    model = PriceList.update(
      model,
      PriceList.Message.LoadedItems({ seq: 1, items: [SAMPLE_ITEM] }),
      ctx,
    ).model;
    model = PriceList.update(
      model,
      PriceList.Message.RequestedArchive({ item: SAMPLE_ITEM }),
      ctx,
    ).model;
    const confirmed = PriceList.update(model, PriceList.Message.ConfirmedArchive(), ctx);
    expect(confirmed.commands?.length).toBe(1);
    const archived = PriceList.update(
      confirmed.model,
      PriceList.Message.ArchivedItem({ id: SAMPLE_ITEM.id }),
      ctx,
    );
    expect(archived.model.confirmArchive).toBeNull();
    if (archived.model.items._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(archived.model.items.data).toHaveLength(0);
  });

  test("SSR renders price list with zero-CLS shimmer skeleton in cs and en", async () => {
    const cs = await renderPath(`/w/${WS}/price-list`, { locale: "cs" });
    expect(cs.title).toContain("Ceník");
    expect(cs.html).toContain("kb-skeleton");

    const en = await renderPath(`/w/${WS}/price-list`, { locale: "en" });
    expect(en.title).toContain("Price list");
  });

  test("renders a loaded price list and the selected item's editor", async () => {
    const page = definePage("LoadedPriceListFixture", {
      ...PriceList,
      init(route, ctx) {
        const { model } = PriceList.init(route, ctx);
        const loaded = PriceList.Message.LoadedItems({ seq: 1, items: [SAMPLE_ITEM] });
        const list = PriceList.update(model, loaded, ctx).model;
        const edit = PriceList.Message.ClickedEdit({ item: SAMPLE_ITEM });
        return { model: PriceList.update(list, edit, ctx).model };
      },
    });
    const renderContext = ctxFor({ route: { _tag: "PriceList", ws: WS } });
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(page, renderContext).pipe(Effect.provide(testRunApi())),
    );
    expect(html).toContain("UX &amp; produktový design");
    expect(html).toContain('id="pli-price"');
    expect(html).toContain('value="1850.00"');
  });

  test("pending edits decorate their row in place and offline creates are rows of the table (ADR-0018 L2)", async () => {
    const NEW_ID = "0193a000-0000-7000-8000-000000000399";
    const created = { ...SAMPLE_ITEM, id: NEW_ID, name: "Offline položka", revision: null };
    const render = async (pending: ReadonlyArray<PriceList.Model["pending"][number]>) => {
      const page = definePage("OverlayPriceListFixture", {
        ...PriceList,
        init(route, ctx) {
          const { model } = PriceList.init(route, ctx);
          const loaded = PriceList.Message.LoadedItems({ seq: 1, items: [SAMPLE_ITEM] });
          const list = PriceList.update(model, loaded, ctx).model;
          return {
            model: PriceList.update(list, PriceList.Message.PendingChanged({ pending }), ctx).model,
          };
        },
      });
      const renderContext = ctxFor({ route: { _tag: "PriceList", ws: WS } });
      const { html } = await Effect.runPromise(
        HtmlServer.renderToHtml(page, renderContext).pipe(Effect.provide(testRunApi())),
      );
      return html;
    };
    const synced = await render([]);
    const overlaid = await render([
      {
        id: SAMPLE_ITEM.id,
        revision: 1,
        payload: { ...SAMPLE_ITEM, name: "Queued rename" },
        attention: false,
        intentIds: ["edit"],
        sync: "deferred",
      },
      {
        id: NEW_ID,
        revision: null,
        payload: created,
        attention: false,
        intentIds: ["create"],
        sync: "sending",
      },
    ]);
    const tbody = (html: string) => Str.split(Str.split(html, "<tbody")[1] ?? "", "</tbody>")[0];
    const count = (html: string, part: string) => Str.split(html, part).length - 1;
    const rowCount = (html: string) => count(tbody(html), "<tr");
    // One table, no pending block above it: the create is a row and the edit keeps its row.
    expect(count(overlaid, "<table")).toBe(1);
    expect(Str.split(overlaid, "<table")[0]).not.toContain("Offline položka");
    expect(tbody(overlaid)).toContain("Offline položka");
    expect(rowCount(synced)).toBe(1);
    expect(rowCount(overlaid)).toBe(2);
    // The confirmed row shows the confirmed value, never the queued payload.
    expect(overlaid).toContain("UX &amp; produktový design");
    expect(overlaid).not.toContain("Queued rename");
    // Every row reserves its trailing sync slot; only its state changes.
    expect(count(tbody(synced), 'data-slot="row-sync"')).toBe(1);
    expect(tbody(synced)).toContain('data-sync="synced"');
    expect(count(tbody(overlaid), 'data-slot="row-sync"')).toBe(2);
    expect(tbody(overlaid)).toContain('data-sync="deferred"');
    expect(tbody(overlaid)).toContain('data-sync="sending"');
    expect(overlaid).not.toContain("data-pending");
  });

  test("closing editor on ValidationError, Failed, or Stale closes immediately without trapping", () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const ctx = ctxFor({ route });
    const base = PriceList.update(
      PriceList.init(route, ctx).model,
      PriceList.Message.LoadedItems({ seq: 1, items: [SAMPLE_ITEM] }),
      ctx,
    ).model;

    // ValidationError -> close immediately
    let model = PriceList.update(
      base,
      PriceList.Message.ClickedEdit({ item: SAMPLE_ITEM }),
      ctx,
    ).model;
    model = PriceList.update(
      model,
      PriceList.Message.ChangedField({ field: "name", value: "   " }),
      ctx,
    ).model;
    model = PriceList.update(model, PriceList.Message.BlurredEditor(), ctx).model;
    expect(model.editor?.autosave.status._tag).toBe("ValidationError");
    const closedValidation = PriceList.update(model, PriceList.Message.ClickedCloseEditor(), ctx);
    expect(closedValidation.model.editor).toBeNull();

    // Stale -> close immediately
    model = PriceList.update(base, PriceList.Message.ClickedEdit({ item: SAMPLE_ITEM }), ctx).model;
    model = PriceList.update(
      model,
      PriceList.Message.ChangedField({ field: "name", value: "Updated name" }),
      ctx,
    ).model;
    const flushed = PriceList.update(model, PriceList.Message.BlurredEditor(), ctx);
    const seq = flushed.model.editor?.autosave.seq ?? 0;
    const stale = PriceList.update(
      flushed.model,
      PriceList.Message.AutosaveSettled({
        editorKey: flushed.model.editor?.idempotencyKey ?? "",
        seq,
        outcome: { _tag: "Stale" },
      }),
      ctx,
    ).model;
    expect(stale.editor?.autosave.status._tag).toBe("Stale");
    const reload = PriceList.update(stale, PriceList.Message.ClickedReloadAutosave(), ctx);
    expect(reload.model.editor).toEqual(stale.editor);
    const notified = PriceList.update(reload.model, PriceList.Message.CacheChanged(), ctx);
    expect(notified.model).toEqual(reload.model);
    const validated = PriceList.update(
      notified.model,
      PriceList.Message.ValidatedItems({ seq: 2, items: [SAMPLE_ITEM] }),
      ctx,
    );
    expect(validated.model.editor).toBeNull();
    const closedStale = PriceList.update(stale, PriceList.Message.ClickedCloseEditor(), ctx);
    expect(closedStale.model.editor).toBeNull();
  });

  test("closing while Saving keeps modal open if trailing edit is invalid, and closes when Saved", () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const ctx = ctxFor({ route });
    const base = PriceList.update(
      PriceList.init(route, ctx).model,
      PriceList.Message.LoadedItems({ seq: 1, items: [SAMPLE_ITEM] }),
      ctx,
    ).model;

    // 1. Save in flight + invalid trailing edit + Close -> stays open on AutosaveConfirmed
    let model = PriceList.update(
      base,
      PriceList.Message.ClickedEdit({ item: SAMPLE_ITEM }),
      ctx,
    ).model;
    model = PriceList.update(
      model,
      PriceList.Message.ChangedField({ field: "name", value: "Valid name" }),
      ctx,
    ).model;
    const saving = PriceList.update(model, PriceList.Message.BlurredEditor(), ctx).model;
    const seq = saving.editor?.autosave.seq ?? 0;
    expect(saving.editor?.autosave.status._tag).toBe("Saving");

    const withInvalidTrailing = PriceList.update(
      saving,
      PriceList.Message.ChangedField({ field: "name", value: "" }),
      ctx,
    ).model;
    const requestedClose = PriceList.update(
      withInvalidTrailing,
      PriceList.Message.ClickedCloseEditor(),
      ctx,
    ).model;
    expect(requestedClose.editor?.closingAfterSave).toBe(true);

    const confirmedInvalid = PriceList.update(
      requestedClose,
      PriceList.Message.AutosaveConfirmed({
        editorKey: saving.editor?.idempotencyKey ?? "",
        seq,
        item: { ...SAMPLE_ITEM, name: "Valid name", revision: SAMPLE_ITEM.revision + 1 },
      }),
      ctx,
    ).model;
    expect(confirmedInvalid.editor).not.toBeNull();
    expect(confirmedInvalid.editor?.name).toBe("");
    expect(confirmedInvalid.editor?.autosave.status._tag).toBe("ValidationError");
    expect(confirmedInvalid.editor?.closingAfterSave).toBe(false);

    // 2. Save in flight + Close without trailing edit -> closes on AutosaveConfirmed
    const requestedCloseClean = PriceList.update(
      saving,
      PriceList.Message.ClickedCloseEditor(),
      ctx,
    ).model;
    expect(requestedCloseClean.editor?.closingAfterSave).toBe(true);
    const confirmedClean = PriceList.update(
      requestedCloseClean,
      PriceList.Message.AutosaveConfirmed({
        editorKey: saving.editor?.idempotencyKey ?? "",
        seq,
        item: { ...SAMPLE_ITEM, name: "Valid name", revision: SAMPLE_ITEM.revision + 1 },
      }),
      ctx,
    ).model;
    expect(confirmedClean.editor).toBeNull();
  });

  test("autosave sends unitPrice as a string payload", async () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const ctx = ctxFor({ route });
    let model = PriceList.init(route, ctx).model;
    model = PriceList.update(
      model,
      PriceList.Message.LoadedItems({ seq: 1, items: [SAMPLE_ITEM] }),
      ctx,
    ).model;
    model = PriceList.update(
      model,
      PriceList.Message.ClickedEdit({ item: SAMPLE_ITEM }),
      ctx,
    ).model;
    model = PriceList.update(
      model,
      PriceList.Message.ChangedField({ field: "unitPrice", value: "2100" }),
      ctx,
    ).model;
    const flushed = PriceList.update(model, PriceList.Message.BlurredEditor(), ctx);
    expect(flushed.model.editor?.autosave.status._tag).toBe("Saving");
    let bodyText = "";
    const msg = await runCommand({
      commands: flushed.commands,
      fetch: async (request) => {
        bodyText = await request.clone().text();
        return Response.json({ ...SAMPLE_ITEM, unitPrice: "2100", revision: 2 });
      },
    });
    expect(msg._tag).toBe("AutosaveConfirmed");
    expect(bodyText).toContain('"unitPrice":"2100"');
  });

  test("defaults new price list item VAT to outside_scope in non-VAT workspaces and spans VAT select (J22)", async () => {
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const vatCtx = ctxFor({ route, locale: "en" });
    expect(vatCtx.workspace).not.toBeNull();
    if (vatCtx.workspace === null) return;
    const nonVatCtx = {
      ...vatCtx,
      workspace: { ...vatCtx.workspace, taxRegime: "non_vat_payer" as const },
    };

    const vatModel = PriceList.update(
      PriceList.init(route, vatCtx).model,
      PriceList.Message.ClickedNew(),
      vatCtx,
    ).model;
    expect(vatModel.editor?.vat).toBe("standard");

    const nonVatModel = PriceList.update(
      PriceList.init(route, nonVatCtx).model,
      PriceList.Message.ClickedNew(),
      nonVatCtx,
    ).model;
    expect(nonVatModel.editor?.vat).toBe("outside_scope");

    const page = definePage("NewPriceListVatFixture", {
      ...PriceList,
      init(r, c) {
        const { model } = PriceList.init(r, c);
        return { model: PriceList.update(model, PriceList.Message.ClickedNew(), c).model };
      },
    });
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(page, vatCtx).pipe(Effect.provide(testRunApi())),
    );
    expect(html).toContain("@form:col-span-2");
    expect(html).toContain("min-w-[min(100%,18rem)]");
    expect(html).toContain("Standard rate, 21% today");
  });
});

const pendingSave = () => {
  const route: PriceList.Route = { _tag: "PriceList", ws: WS };
  const ctx = ctxFor({ route });
  const msg = PriceList.Message;
  const update = (model: PriceList.Model, message: PriceList.Message) =>
    PriceList.update(model, message, ctx);
  const pending = [
    {
      id: SAMPLE_ITEM.id,
      revision: null,
      intentIds: ["create"],
      attention: false,
      sync: "deferred" as const,
      payload: { ...SAMPLE_ITEM },
    },
  ];
  const loaded = update(PriceList.init(route, ctx).model, msg.PendingChanged({ pending }));
  const opened = update(loaded.model, msg.EditPending({ id: SAMPLE_ITEM.id }));
  const change = (value: string) => msg.ChangedField({ field: "name", value });
  const edited = update(opened.model, change("Edited"));
  const save = update(edited.model, msg.BlurredEditor());
  const drained = msg.PendingChanged({ pending: [] });
  return { update, save, change, drained };
};

test("price-list matches a drained create by editor and save sequence and keeps trailing input", async () => {
  const { update, save, change, drained } = pendingSave();
  const reply = PriceList.Message.AutosaveConfirmed({
    editorKey: save.model.editor?.idempotencyKey ?? "",
    seq: save.model.editor?.autosave.seq ?? 0,
    item: { ...SAMPLE_ITEM, revision: 3 },
  });
  const saved = update(update(save.model, drained).model, reply);
  expect(saved.model.editor).toMatchObject({
    id: SAMPLE_ITEM.id,
    revision: 3,
    autosave: { status: { _tag: "Saved" } },
  });
  const other = pendingSave().save.model;
  expect(update(other, reply).model.editor).toEqual(other.editor);
  const trailing = update(save.model, change("Latest"));
  const follow = update(trailing.model, reply);
  expect(update(follow.model, drained).model.editor?.name).toBe("Latest");
  const writes: RecordedWrite[] = [];
  await runCommand({ commands: follow.commands, store: queuingStore({ writes }) });
  expect(writes[0]?.input).toMatchObject({
    itemId: SAMPLE_ITEM.id,
    expectedRevision: 3,
    payload: { name: "Latest" },
  });
});

test("price-list retains an interactive conflict in the outbox", async () => {
  const { save } = pendingSave();
  const discarded: string[] = [];
  const reply = await runCommand({
    commands: save.commands,
    store: {
      write: (kind) =>
        Effect.succeed({
          _tag: "Stale",
          intent: queuedIntent({
            kind,
            targetId: SAMPLE_ITEM.id,
            state: { _tag: "Stale", reason: "revisionChanged" },
          }),
          error: PreconditionFailed.make({ currentRevision: 4 }),
        }),
      discard: (_, id) =>
        Effect.sync(() => {
          discarded.push(id);
        }),
    },
  });
  expect(reply).toMatchObject({ _tag: "AutosaveSettled", outcome: { _tag: "Stale" } });
  expect(discarded).toEqual([]);
});

test("price-list uses its own replayed revision even if blur beats the outbox reply", async () => {
  const { update, save, change, drained } = pendingSave();
  const writes: RecordedWrite[] = [];
  const store: Partial<LocalStoreService> = {
    ...queuingStore({ writes, id: "edit" }),
    list: () =>
      Schema.decodeEffect(Schema.toCodecJson(PriceListItemView))({
        ...SAMPLE_ITEM,
        revision: 4,
      }).pipe(
        Effect.orDie,
        Effect.map((item) => ({ value: [item], source: "cache" as const, pending: [] })),
      ),
  };
  const queued = update(
    save.model,
    await runCommand({ commands: save.commands, store: queuingStore({ writes, id: "edit" }) }),
  );
  const refresh = update(queued.model, drained);
  const changed = update(refresh.model, change("After reconnect"));
  const replay = await runCommand({ commands: refresh.commands, store });
  const adopted = update(changed.model, replay);
  expect(adopted.model.editor).toMatchObject({
    id: SAMPLE_ITEM.id,
    revision: 4,
    name: "After reconnect",
  });
  const assertBlur = async (beforeBlur: typeof changed) => {
    const next = update(beforeBlur.model, PriceList.Message.BlurredEditor());
    await runCommand({ commands: next.commands, store });
    expect(writes.at(-1)?.input).toMatchObject({ itemId: SAMPLE_ITEM.id, expectedRevision: 4 });
  };
  await assertBlur(changed);
  await assertBlur(adopted);
});
