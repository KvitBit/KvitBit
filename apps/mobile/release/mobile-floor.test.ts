import { describe, expect, test } from "bun:test";
import { MOBILE_MIN_SUPPORTED_VERSION_CODE } from "@kvitbit/api-contract";
import appConfig from "../app.json" with { type: "json" };
import { androidVersionCode } from "./storage-layout";

describe("native compatibility floor", () => {
  // A build from app.json below the floor gets a native upgrade gate from every server.
  test("app.json's version is at or above the server's native floor", () => {
    expect(androidVersionCode(appConfig.expo.version)).toBeGreaterThanOrEqual(
      MOBILE_MIN_SUPPORTED_VERSION_CODE,
    );
  });
});
