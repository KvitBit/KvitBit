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
});
