import { describe, expect, test } from "bun:test";
import { loadedPageCount } from "./loaded-page-count";

describe("loaded page count", () => {
  test("notifications during append or replay preserve the same target depth", () => {
    const page = { status: "loading_more" };
    const depth = loadedPageCount.beginRefresh({ page, loadedPages: 1, refresh: null });
    expect(depth).toEqual({ requested: 2, completed: 1 });
    expect(loadedPageCount.beginRefresh({ page, loadedPages: 1, refresh: depth })).toEqual(depth);
  });

  test("replaying pages preserves the count and tracks a shorter cursor chain", () => {
    let count = loadedPageCount.update(0, { _tag: "FirstPage" });
    count = loadedPageCount.update(count, { _tag: "AppendPage" });
    count = loadedPageCount.update(count, { _tag: "AppendPage" });

    for (let refresh = 0; refresh < 3; refresh += 1) {
      count = loadedPageCount.update(count, { _tag: "Replay", pages: 3 });
    }
    expect(count).toBe(3);

    count = loadedPageCount.update(count, { _tag: "Replay", pages: 1 });
    expect(count).toBe(1);
    count = loadedPageCount.update(count, { _tag: "Replay", pages: 3 });
    expect(count).toBe(3);
  });
});
