import { expect, test } from "bun:test";
import { googleCallbackError, googleCopy } from "../../src/app/google-auth";

test("Marked Google errors produce a localized sign-in message", () => {
  const error = googleCallbackError("?googleAuth=failed&error=state_mismatch");
  expect(error).toBe("failed");
  expect(googleCopy({ locale: "en", key: "failed" })).toBe("Google sign-in failed. Try again.");
  expect(googleCopy({ locale: "cs", key: "failed" })).toBe(
    "Přihlášení přes Google se nezdařilo. Zkuste to znovu.",
  );
  expect(googleCallbackError("?magic=complete&error=INVALID_TOKEN")).toBeNull();
  expect(googleCallbackError("?returnTo=%2Fonboarding")).toBeNull();
});
