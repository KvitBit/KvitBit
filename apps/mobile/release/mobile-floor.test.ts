import { describe, expect, test } from "bun:test";
import {
  MOBILE_MIN_SUPPORTED_JS_API_VERSION,
  MOBILE_MIN_SUPPORTED_VERSION_CODE,
} from "@kvitbit/api-contract";
import appConfig from "../app.json" with { type: "json" };
import { JS_API_VERSION } from "../src/updates/app-version";
import { androidVersionCode } from "./storage-layout";

describe("mobile compatibility floor", () => {
  // A build from app.json below the floor gets a native upgrade gate from every server.
  test("app.json's version is at or above the server's native floor", () => {
    expect(androidVersionCode(appConfig.expo.version)).toBeGreaterThanOrEqual(
      MOBILE_MIN_SUPPORTED_VERSION_CODE,
    );
  });

  // A JS bundle below the floor gets a JS upgrade gate no OTA can satisfy.
  test("JS_API_VERSION is at or above the server's JS API floor", () => {
    expect(JS_API_VERSION).toBeGreaterThanOrEqual(MOBILE_MIN_SUPPORTED_JS_API_VERSION);
  });
});
