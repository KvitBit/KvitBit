import { describe, expect, test } from "bun:test";
import { renderText } from "../src/output";

describe("renderText", () => {
  test("records align their keys and show nested values as JSON", () => {
    expect(
      renderText({ id: "a", name: "Acme", total: { amount: "10", currency: "CZK" }, note: null }),
    ).toBe('id:    a\nname:  Acme\ntotal: {"amount":"10","currency":"CZK"}\nnote:  -');
  });

  test("pages print one summary row per item and the next cursor", () => {
    expect(
      renderText({
        items: [
          { id: "1", number: "2026-0001", status: "issued", total: { amount: "1" } },
          { other: true },
          "plain",
        ],
        nextCursor: "c2",
      }),
    ).toBe('1  2026-0001  issued\n{"other":true}\nplain\nMore results: --cursor c2');
  });

  test("arrays and scalars", () => {
    expect(renderText([{ id: "x", name: "Y" }])).toBe("x  Y");
    expect(renderText(true)).toBe("true");
    expect(renderText(null)).toBe("-");
  });

  test("summary rows format Money amounts and bank movement fields", () => {
    expect(
      renderText({
        items: [
          {
            id: "m1",
            bookedOn: "2026-12-10",
            direction: "in",
            amount: { amount: "1210", currency: "CZK" },
            status: "unmatched",
            variableSymbol: "20260001",
            counterpartyName: "Acme s.r.o.",
          },
          {
            id: "m2",
            amount: { amount: "10", currency: "CZK", extra: true },
            status: "ignored",
          },
        ],
        nextCursor: null,
      }),
    ).toBe("m1  2026-12-10  in  1210 CZK  unmatched  20260001  Acme s.r.o.\nm2  ignored");
  });
});
