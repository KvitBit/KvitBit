import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ImagePickerOptions } from "expo-image-picker";
import { Platform } from "react-native";

const launchCameraMock = mock(async (_options?: ImagePickerOptions) => ({
  canceled: true as const,
  assets: null,
}));
const requestCameraPermissionsMock = mock(async () => ({ granted: true }));

mock.module("expo-image-picker", () => ({
  CameraType: { back: "back", front: "front" },
  requestCameraPermissionsAsync: requestCameraPermissionsMock,
  launchCameraAsync: launchCameraMock,
  launchImageLibraryAsync: mock(async () => ({ canceled: true as const, assets: null })),
}));

mock.module("expo-document-picker", () => ({
  getDocumentAsync: mock(async () => ({ canceled: true as const, assets: null })),
}));

const { defaultReceiptPicker } = await import("./capture-picker");

const originalPlatformOS = Platform.OS;

beforeAll(() => {
  GlobalRegistrator.register();
});

afterEach(() => {
  Platform.OS = originalPlatformOS;
  launchCameraMock.mockClear();
  requestCameraPermissionsMock.mockClear();
  for (const input of document.querySelectorAll('input[type="file"]')) {
    input.remove();
  }
});

afterAll(async () => {
  Platform.OS = originalPlatformOS;
  await GlobalRegistrator.unregister();
});

describe("defaultReceiptPicker.takePhoto", () => {
  test("on web, synchronously clicks a rear-camera file input with capture=environment", async () => {
    Platform.OS = "web";
    let clicked = false;
    const origClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = () => {
      clicked = true;
    };
    try {
      const pending = defaultReceiptPicker.takePhoto();
      // Must click synchronously inside the user gesture before any async hop.
      expect(clicked).toBe(true);
      expect(requestCameraPermissionsMock).not.toHaveBeenCalled();
      expect(launchCameraMock).not.toHaveBeenCalled();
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
    }
  });

  test("on native, requests camera permission and launches the rear camera", async () => {
    Platform.OS = "android";
    const outcome = await defaultReceiptPicker.takePhoto();
    expect(outcome).toEqual({ _tag: "Cancelled" });
    expect(requestCameraPermissionsMock).toHaveBeenCalledTimes(1);
    expect(launchCameraMock).toHaveBeenCalledWith({
      mediaTypes: ["images"],
      cameraType: "back",
      quality: 0.85,
    });
  });
});
