import { describe, expect, test } from "bun:test";
import { BREAKPOINTS, windowSizeClass } from "./layout";

describe("windowSizeClass", () => {
  test("classifies compact, medium (foldable/portrait tablet), and expanded (landscape tablet)", () => {
    expect(windowSizeClass(360)).toBe("compact");
    expect(windowSizeClass(BREAKPOINTS.medium - 1)).toBe("compact");
    expect(windowSizeClass(BREAKPOINTS.medium)).toBe("medium");
    expect(windowSizeClass(780)).toBe("medium");
    expect(windowSizeClass(BREAKPOINTS.expanded - 1)).toBe("medium");
    expect(windowSizeClass(BREAKPOINTS.expanded)).toBe("expanded");
    expect(windowSizeClass(1180)).toBe("expanded");
  });
});
