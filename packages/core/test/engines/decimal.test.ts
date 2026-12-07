import { describe, expect, test } from "bun:test";
import * as BigDecimal from "effect/BigDecimal";
import { divideRound, HUNDRED, roundAt, sumAll, ZERO } from "../../src/engines/decimal";

const decimal = BigDecimal.fromStringUnsafe;
const format = BigDecimal.format;

describe("roundAt", () => {
  test.each([
    ["1.004999999999999999", 2, "1"],
    ["1.005", 2, "1.01"],
    ["-1.005", 2, "-1.01"],
    ["-1.004999999999999999", 2, "-1"],
    ["-0.004", 2, "0"],
    ["999.995", 2, "1000"],
    ["2.5", 0, "3"],
    ["-15", -1, "-20"],
    ["9007199254740993.125", 2, "9007199254740993.13"],
  ])("rounds %s at scale %i to %s", (input, scale, expected) => {
    expect(decimal(input).pipe(roundAt(scale), format)).toBe(expected);
  });

  // Effect caches `normalize` in an own `normalized` field, so whole-decimal toEqual depends on
  // which side was normalized first. Assert value and scale instead.
  test("normalizes the returned decimal, including zero", () => {
    expect(decimal("1.5000").pipe(roundAt(2))).toMatchObject({ value: 15n, scale: 1 });
    expect(decimal("-0.0001").pipe(roundAt(2))).toMatchObject({ value: 0n, scale: 0 });
  });
});

describe("divideRound", () => {
  test.each([
    ["1", "3", "0.33"],
    ["2", "3", "0.67"],
    ["1", "8", "0.13"],
    ["-1", "8", "-0.13"],
    ["1", "-8", "-0.13"],
    ["-1", "-8", "0.13"],
    ["0", "7", "0"],
  ])("divides %s by %s to two places", (numerator, denominator, expected) => {
    expect(decimal(numerator).pipe(divideRound(decimal(denominator), 2), format)).toBe(expected);
  });

  test("division by zero throws, even when the numerator is zero", () => {
    expect(() => divideRound(HUNDRED, ZERO, 2)).toThrow();
    expect(() => divideRound(ZERO, ZERO, 2)).toThrow();
  });
});

describe("sumAll", () => {
  test("sums mixed scales and signs exactly and returns a normalized result", () => {
    expect(
      sumAll(new Set([decimal("9007199254740993.100"), decimal("0.025"), decimal("-0.125")])),
    ).toMatchObject({ value: 9007199254740993n, scale: 0 });
  });

  test("empty input and cancellation both sum to zero", () => {
    expect(sumAll([]).pipe(format)).toBe("0");
    expect(sumAll([HUNDRED, decimal("-100.00")])).toMatchObject({ value: 0n, scale: 0 });
    expect(HUNDRED.pipe(format)).toBe("100");
  });
});
