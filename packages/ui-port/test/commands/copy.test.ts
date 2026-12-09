import { describe, expect, test } from "bun:test";

import { commandCopy, copyLocale, paletteText } from "../../src/commands";

describe("command copy", () => {
  test("Czech and Slovak read Czech copy; every other UI locale falls back to English", () => {
    expect(copyLocale("cs")).toBe("cs");
    expect(copyLocale("sk")).toBe("cs");
    for (const locale of ["en", "pl", "uk", "vi"] as const) expect(copyLocale(locale)).toBe("en");
    expect(commandCopy("nav.documents", copyLocale("vi")).title).toBe(
      commandCopy("nav.documents", "en").title,
    );
  });

  test("placeholders take values literally, including replacement patterns", () => {
    const text = paletteText("en");
    expect(text("palette.empty", { query: "$& $1 $$" })).toBe("Nothing matches “$& $1 $$”");
    expect(text("palette.entity.switchTo", { name: "Acme" })).toBe("Switch to Acme");
  });
});
