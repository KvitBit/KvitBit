import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import { Platform } from "react-native";
import { ensureDom } from "../../testing/client-root";

mock.module("expo-image-picker", () => ({
  CameraType: { back: "back", front: "front" },
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  launchCameraAsync: async () => ({ canceled: true as const, assets: null }),
  launchImageLibraryAsync: async () => ({ canceled: true as const, assets: null }),
}));

mock.module("expo-document-picker", () => ({
  getDocumentAsync: async () => ({ canceled: true as const, assets: null }),
}));

const ImagePicker = await import("expo-image-picker");
const { defaultReceiptPicker } = await import("./capture-picker");

const originalPlatformOS = Platform.OS;

beforeAll(() => {
  ensureDom();
});

afterEach(() => {
  Platform.OS = originalPlatformOS;
  for (const input of document.querySelectorAll('input[type="file"]')) {
    input.remove();
  }
});

afterAll(() => {
  Platform.OS = originalPlatformOS;
});

describe("defaultReceiptPicker.takePhoto", () => {
  test("on web, synchronously clicks a rear-camera file input with capture=environment", async () => {
    Platform.OS = "web";
    const permissionSpy = spyOn(ImagePicker, "requestCameraPermissionsAsync");
    const launchSpy = spyOn(ImagePicker, "launchCameraAsync");
    let clicked = false;
    const origClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = () => {
      clicked = true;
    };
    try {
      const pending = defaultReceiptPicker.takePhoto();
      // Must click synchronously inside the user gesture before any async hop.
      expect(clicked).toBe(true);
      expect(permissionSpy).not.toHaveBeenCalled();
      expect(launchSpy).not.toHaveBeenCalled();
      const input = document.querySelector('input[type="file"]');
      expect(input).not.toBeNull();
      expect(input?.getAttribute("accept")).toBe("image/*");
      expect(input?.getAttribute("capture")).toBe("environment");
      input?.dispatchEvent(new Event("cancel"));
      const outcome = await pending;
      expect(outcome).toEqual({ _tag: "Cancelled" });
      expect(document.querySelector('input[type="file"]')).toBeNull();
    } finally {
      HTMLInputElement.prototype.click = origClick;
      permissionSpy.mockRestore();
      launchSpy.mockRestore();
    }
  });

  test("on native, requests camera permission and launches the rear camera", async () => {
    Platform.OS = "android";
    const permissionSpy = spyOn(ImagePicker, "requestCameraPermissionsAsync");
    const launchSpy = spyOn(ImagePicker, "launchCameraAsync");
    try {
      const outcome = await defaultReceiptPicker.takePhoto();
      expect(outcome).toEqual({ _tag: "Cancelled" });
      expect(permissionSpy).toHaveBeenCalledTimes(1);
      expect(launchSpy).toHaveBeenCalledWith({
        mediaTypes: ["images"],
        cameraType: "back",
        quality: 0.85,
      });
    } finally {
      permissionSpy.mockRestore();
      launchSpy.mockRestore();
    }
  });
});

describe("defaultReceiptPicker.takePhoto without a system camera app", () => {
  test("falls back to the in-app camera instead of surfacing the intent error", async () => {
    Platform.OS = "android";
    const launchSpy = spyOn(ImagePicker, "launchCameraAsync").mockImplementation(() =>
      Promise.reject(
        new Error(
          "Call to function 'ExponentImagePicker.launchCameraAsync' has been rejected.\n→ Caused by: Failed to resolve activity to handle the intent of type 'null'",
        ),
      ),
    );
    try {
      // No host is mounted here, so the in-app camera closes without a photo.
      expect(await defaultReceiptPicker.takePhoto()).toEqual({ _tag: "Cancelled" });
    } finally {
      launchSpy.mockRestore();
    }
  });
});

describe("defaultReceiptPicker.pickDocument", () => {
  test("infers only supported receipt types before reading untyped documents", async () => {
    Platform.OS = "web";
    const picker = await import("expo-document-picker");
    const receipts = await import("./receipt-file");
    const { validateAttachmentFile } = await import("./model");
    const names = [
      "scan.PNG",
      "scan.jpeg",
      "scan.jpg",
      "scan.heic",
      "scan.pdf",
      "scan.unknown",
      "scan.heif",
      "scan",
    ];
    const pick = spyOn(picker, "getDocumentAsync").mockResolvedValue({
      canceled: false,
      assets: Arr.map(names, (name) => ({
        name,
        uri: name,
        mimeType: "",
        size: 1,
        lastModified: 0,
      })),
    });
    const read = spyOn(receipts, "readReceipt").mockImplementation(async (file) => ({
      file: { ...file, sha256: "hash" },
      bytes: new Uint8Array([1]),
    }));
    try {
      const result = await defaultReceiptPicker.pickDocument();
      if (result._tag !== "Picked") throw new Error("Expected picked documents");
      expect(
        Arr.map(result.files, (file) => validateAttachmentFile(file) ?? file.contentType),
      ).toEqual([
        "image/png",
        "image/jpeg",
        "image/jpeg",
        "image/heic",
        "application/pdf",
        "unsupported_type",
        "unsupported_type",
        "unsupported_type",
      ]);
      expect(read).toHaveBeenCalledTimes(5);
    } finally {
      read.mockRestore();
      pick.mockRestore();
    }
  });
});
