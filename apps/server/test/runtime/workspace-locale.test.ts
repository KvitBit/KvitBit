import { describe, expect, test } from "bun:test";
import { LOCALES } from "@kvitbit/domain/contract";
import { workspaceLocale } from "../../src/runtime/workspaceLocale";

describe("workspaceLocale (export reporting files)", () => {
  test.each(LOCALES)("keeps a %s workspace default", (locale) => {
    expect(workspaceLocale(locale)).toBe(locale);
  });

  test("falls back to cs for a missing row or an unknown value", () => {
    expect(workspaceLocale(undefined)).toBe("cs");
    expect(workspaceLocale("de")).toBe("cs");
    expect(workspaceLocale("EN")).toBe("cs");
  });
});
