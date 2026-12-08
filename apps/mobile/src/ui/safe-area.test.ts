import { describe, expect, test } from "bun:test";
import { insetPadding } from "./safe-area";

const INSETS = { top: 47, right: 59, bottom: 34, left: 44 };

describe("insetPadding", () => {
  test("adds each window inset to the base padding by default", () => {
    expect(insetPadding({ insets: INSETS, base: 16 })).toEqual({
      paddingTop: 63,
      paddingRight: 75,
      paddingBottom: 50,
      paddingLeft: 60,
    });
  });

  test("keeps the base padding alone on edges it was not asked to clear", () => {
    expect(insetPadding({ insets: INSETS, base: 8, edges: ["bottom", "left", "right"] })).toEqual({
      paddingTop: 8,
      paddingRight: 67,
      paddingBottom: 42,
      paddingLeft: 52,
    });
  });
});
