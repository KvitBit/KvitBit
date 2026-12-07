import { describe, expect, test } from "bun:test";
import * as Str from "effect/String";
import { confirmsOwnEmail } from "./account-delete-confirm";

describe("confirmsOwnEmail", () => {
  const email = "jana.novakova@example.cz";

  test("accepts the user's email ignoring case and surrounding whitespace", () => {
    expect(confirmsOwnEmail(email, email)).toBe(true);
    expect(confirmsOwnEmail(email, `  ${Str.toUpperCase(email)}\n`)).toBe(true);
  });

  test("rejects other text, the old confirmation words and an empty value", () => {
    for (const typed of ["", "DELETE", "SMAZAT", "other@example.cz", `${email}x`]) {
      expect(confirmsOwnEmail(email, typed)).toBe(false);
    }
  });

  test("never confirms without a signed-in user email", () => {
    expect(confirmsOwnEmail(undefined, "")).toBe(false);
    expect(confirmsOwnEmail("", "")).toBe(false);
  });
});
