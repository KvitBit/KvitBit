import { expect, test } from "bun:test";
import * as Str from "effect/String";
import { redirectSystemPath } from "../../../app/+native-intent";
import { googleCallback, googleCallbackCode } from "./google-sign-in-link";

test("the Google callback reaches the browser session without navigating Expo Router", () => {
  const code = Str.repeat("x", 43);
  const path = `${googleCallback}?code=${code}`;
  expect(googleCallbackCode(path)).toBe(code);
  expect(redirectSystemPath({ path, initial: false })).toBe("");
  expect(redirectSystemPath({ path, initial: true })).toBe("/sign-in");
  expect(googleCallbackCode(`${googleCallback}/other?code=${code}`)).toBeNull();
  expect(googleCallbackCode(`${path}&error=google`)).toBeNull();
  expect(googleCallbackCode(`${googleCallback}?code=short`)).toBeNull();
});
