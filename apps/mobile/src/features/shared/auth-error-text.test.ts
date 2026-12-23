import { describe, expect, test } from "bun:test";
import { UiError } from "@kvitbit/ui-port/api";
import { authErrorText } from "./auth-error-text";

describe("authErrorText", () => {
  test("shows a pathless auth issue as the form-level summary", () => {
    const error: UiError = { _tag: "Invalid", issues: [{ path: [], code: "auth.passkey_failed" }] };
    expect(authErrorText(error)).toMatchObject({ key: "issue.auth.passkey_failed" });
  });

  test("keeps the generic copy when every issue belongs to a field", () => {
    const error: UiError = {
      _tag: "Invalid",
      issues: [{ path: ["currentPassword"], code: "auth.password_wrong" }],
    };
    expect(authErrorText(error)).toMatchObject({ key: "error.invalid" });
  });

  test("keeps the error's own copy for other failures", () => {
    expect(authErrorText(UiError.unexpected())).toMatchObject({ key: "error.unknown" });
  });
});
