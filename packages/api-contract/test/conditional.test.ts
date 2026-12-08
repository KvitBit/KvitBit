import { describe, expect, test } from "bun:test";
import { ifNoneMatchHits, strongTag } from "../src/http";

describe("ifNoneMatchHits", () => {
  const tag = strongTag("42.3");

  test.each([
    ['"42.3"', true],
    ['W/"42.3"', true],
    ['"1", "42.3"', true],
    ['"1",W/"42.3"', true],
    ["*", true],
    ['"42"', false],
    ['"42.30"', false],
    ["42.3", false],
    ["", false],
  ] as const)("%j → %s", (header, hit) => {
    expect(ifNoneMatchHits(header, tag)).toBe(hit);
  });

  test("an absent header never matches", () => {
    expect(ifNoneMatchHits(undefined, tag)).toBe(false);
  });

  test("is pipeable", () => {
    expect(ifNoneMatchHits(tag)(tag)).toBe(true);
  });
});
