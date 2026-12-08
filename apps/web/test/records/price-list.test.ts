import { describe, expect, test } from "bun:test";
import { HtmlServer } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import { definePage } from "../../src/app/page";
import * as PriceList from "../../src/page/records/price-list.etsx";
import type { PriceListItemRecord } from "../../src/page/records/shared.etsx";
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
});
