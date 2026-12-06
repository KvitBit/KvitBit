import { describe, expect, test } from "bun:test";
import {
  dismissUpdatePrompt,
  nextReadyUpdate,
  noUpdatePromptDismissals,
  selectUpdatePrompt,
} from "./update-prompt";

const update = (updateId: string) => ({ kind: "update", updateId }) as const;
const embedded = { kind: "embedded" } as const;
const native = {
  version: "0.2.0",
  versionCode: 2000,
  apkUrl: "/api/mobile/releases/0.2.0/apk",
  apkSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  sizeBytes: 12345,
};

describe("selectUpdatePrompt", () => {
  test("shows nothing while no update is ready", () => {
    expect(
      selectUpdatePrompt({ readyUpdate: undefined, runsEmbeddedUpdate: true }),
    ).toBeUndefined();
  });

  test("prefers a native APK release over a ready OTA update or rollback", () => {
    expect(
      selectUpdatePrompt({
        nativeUpdate: native,
        readyUpdate: update("a"),
        runsEmbeddedUpdate: false,
      }),
    ).toEqual({ kind: "native-release", ...native });
  });

  test("falls through to OTA update once a native release prompt is dismissed", () => {
    const dismissed = dismissUpdatePrompt(noUpdatePromptDismissals, {
      kind: "native-release",
      ...native,
    });
    expect(
      selectUpdatePrompt({
        nativeUpdate: native,
        readyUpdate: update("a"),
        runsEmbeddedUpdate: false,
        dismissals: dismissed,
      }),
    ).toEqual({ kind: "ota-update", updateId: "a" });
  });

  test("hides a dismissed OTA update until a newer updateId arrives", () => {
    const dismissed = dismissUpdatePrompt(noUpdatePromptDismissals, {
      kind: "ota-update",
      updateId: "a",
    });
    expect(
      selectUpdatePrompt({
        readyUpdate: update("a"),
        runsEmbeddedUpdate: true,
        dismissals: dismissed,
      }),
    ).toBeUndefined();
    expect(
      selectUpdatePrompt({
        readyUpdate: update("b"),
        runsEmbeddedUpdate: true,
        dismissals: dismissed,
      }),
    ).toEqual({ kind: "ota-update", updateId: "b" });
  });

  test("offers a reload into the embedded update after a rollback while an update runs", () => {
    expect(selectUpdatePrompt({ readyUpdate: embedded, runsEmbeddedUpdate: false })).toEqual({
      kind: "roll-back",
    });
    expect(selectUpdatePrompt({ readyUpdate: embedded, runsEmbeddedUpdate: true })).toBeUndefined();
  });
});

describe("nextReadyUpdate", () => {
  test("keeps a ready update through a later empty or failed check", () => {
    expect(nextReadyUpdate(update("a"), undefined)).toEqual(update("a"));
  });

  test("a newer update or rollback replaces the ready one", () => {
    expect(nextReadyUpdate(update("a"), update("b"))).toEqual(update("b"));
    expect(nextReadyUpdate(update("a"), embedded)).toEqual(embedded);
  });
});
