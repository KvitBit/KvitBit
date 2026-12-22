/** Camera, gallery and document picker ports for expense receipt capture. */
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { fileUriRef, type LocalFile, objectUrlRef } from "../../platform/transfer";
import { fromMobilePromise } from "../../runtime/request-intent";
import { runFeatureEffect } from "../shared/ui-effect";
import { takeInAppPhoto } from "./in-app-camera";
import { ALLOWED_ATTACHMENT_TYPES, ATTACHMENT_MAX_BYTES, validateAttachmentFile } from "./model";
import { InvalidReceipt, readReceipt } from "./receipt-file";

export type PickerOutcome =
  | { readonly _tag: "Picked"; readonly files: ReadonlyArray<LocalFile> }
  | { readonly _tag: "Cancelled" }
  | { readonly _tag: "PermissionDenied" }
  | { readonly _tag: "Error"; readonly message: string };

export interface ReceiptPicker {
  readonly takePhoto: () => Promise<PickerOutcome>;
  readonly pickFromGallery: () => Promise<PickerOutcome>;
  readonly pickDocument: () => Promise<PickerOutcome>;
}

const mimeFromName = (name: string, fallback: string): string => {
  const lower = Str.toLowerCase(name);
  if (Str.endsWith(".pdf")(lower)) return "application/pdf";
  if (Str.endsWith(".png")(lower)) return "image/png";
  if (Str.endsWith(".heic")(lower)) return "image/heic";
  if (Str.endsWith(".heif")(lower)) return "image/heif";
  if (Str.endsWith(".jpg")(lower) || Str.endsWith(".jpeg")(lower)) return "image/jpeg";
  return fallback;
};

interface PickerAsset {
  readonly uri: string;
  readonly fileName?: string | null | undefined;
  readonly name?: string | undefined;
  readonly mimeType?: string | null | undefined;
  readonly fileSize?: number | null | undefined;
  readonly size?: number | null | undefined;
}

const assetMimeType = (asset: PickerAsset, name: string, fallbackMime: string): string =>
  asset.mimeType !== undefined && asset.mimeType !== null && asset.mimeType !== ""
    ? asset.mimeType
    : mimeFromName(name, fallbackMime);

const assetToLocalFile = Effect.fn("CapturePicker.readAsset")(
  (asset: PickerAsset, fallbackName: string, fallbackMime: string) => {
    const name = asset.fileName ?? asset.name ?? fallbackName;
    const contentType = assetMimeType(asset, name, fallbackMime);
    const size = asset.fileSize ?? asset.size ?? 0;
    const ref = Platform.OS === "web" ? objectUrlRef(asset.uri) : fileUriRef(asset.uri);
    const source = { ref, name, contentType, size };
    // Leave rejected metadata for the caller to present alongside any accepted files.
    if (validateAttachmentFile(source) !== null) {
      return Effect.succeed({ ...source, sha256: "" });
    }
    return fromMobilePromise(() => readReceipt(source)).pipe(
      Effect.map(({ file }) => file),
      Effect.catchIf(
        (error) => Schema.is(InvalidReceipt)(error.cause) && error.cause.issue === "too_large",
        (error) =>
          Effect.logDebug("Receipt exceeds the attachment size limit", error).pipe(
            Effect.as({ ...source, size: ATTACHMENT_MAX_BYTES + 1, sha256: "" }),
          ),
      ),
    );
  },
);

const readAssets = Effect.fn("CapturePicker.readAssets")(function* (
  result: ImagePicker.ImagePickerResult | DocumentPicker.DocumentPickerResult,
  fileName: (index: number) => string,
  fallbackMime: string,
) {
  if (result.canceled || result.assets.length === 0) return { _tag: "Cancelled" } as const;
  const files = yield* Effect.forEach(
    result.assets,
    (asset, index) => assetToLocalFile(asset, fileName(index), fallbackMime),
    { concurrency: "unbounded" },
  );
  return { _tag: "Picked", files } as const;
});

type PickerError = Effect.Error<ReturnType<typeof fromMobilePromise>>;

const runPicker = (fallback: string) => (effect: Effect.Effect<PickerOutcome, PickerError>) =>
  effect.pipe(
    Effect.orElseSucceed(
      (error): PickerOutcome => ({
        _tag: "Error",
        message: error.cause instanceof Error ? error.cause.message : fallback,
      }),
    ),
    runFeatureEffect,
  );

const fileToPickerAsset = (file: File): PickerAsset => ({
  uri: URL.createObjectURL(file),
  fileName: file.name,
  mimeType: file.type === "" ? undefined : file.type,
  fileSize: file.size,
});

// Bypass expo-image-picker's web shim: it emits capture="camera" and accept=",image/*",
// and awaiting camera permissions before clicking breaks mobile browser gesture activation.
const openWebCamera = Effect.fn("CapturePicker.openWebCamera")(function* () {
  if (globalThis.document === undefined) return { _tag: "Cancelled" } as const;
  const result = yield* Deferred.make<PickerAsset | null>();
  yield* Effect.sync(() => {
    const input = document.createElement("input");
    input.style.display = "none";
    input.type = "file";
    input.accept = "image/*";
    input.setAttribute("capture", "environment");
    let settled = false;
    const finish = (picked: PickerAsset | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      Deferred.doneUnsafe(result, Effect.succeed(picked));
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      finish(file === undefined ? null : fileToPickerAsset(file));
    });
    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
  const asset = yield* Deferred.await(result);
  if (asset === null) return { _tag: "Cancelled" } as const;
  const file = yield* assetToLocalFile(asset, "receipt-1.jpg", "image/jpeg");
  return { _tag: "Picked", files: [file] } as const;
});

// Android 11+ resolves IMAGE_CAPTURE only to preinstalled cameras; with none enabled,
// expo-image-picker rejects before launching, so capture inside the app instead.
const isMissingCameraApp = (error: PickerError): boolean =>
  error.cause instanceof Error && Str.includes("Failed to resolve activity")(error.cause.message);

const takeWithInAppCamera = Effect.fn("CapturePicker.inAppCamera")(function* () {
  const uri = yield* takeInAppPhoto();
  if (uri === null) return { _tag: "Cancelled" } as const;
  const file = yield* assetToLocalFile({ uri }, "receipt-1.jpg", "image/jpeg");
  return { _tag: "Picked", files: [file] } as const;
});

export const defaultReceiptPicker: ReceiptPicker = {
  takePhoto: Effect.fn("CapturePicker.takePhoto")(function* () {
    if (Platform.OS === "web") return yield* openWebCamera();
    const permission = yield* fromMobilePromise(ImagePicker.requestCameraPermissionsAsync);
    if (!permission.granted) return { _tag: "PermissionDenied" } as const;
    const result = yield* fromMobilePromise(() =>
      ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        cameraType: ImagePicker.CameraType.back,
        quality: 0.85,
      }),
    ).pipe(
      Effect.catchIf(isMissingCameraApp, (error) =>
        Effect.logDebug("No camera app; using the in-app camera", error).pipe(Effect.as(null)),
      ),
    );
    if (result === null) return yield* takeWithInAppCamera();
    return yield* readAssets(result, (index) => `receipt-${index + 1}.jpg`, "image/jpeg");
  }, runPicker("Camera unavailable")),
  pickFromGallery: Effect.fn("CapturePicker.gallery")(function* () {
    const result = yield* fromMobilePromise(() =>
      ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        quality: 0.9,
      }),
    );
    return yield* readAssets(result, (index) => `photo-${index + 1}.jpg`, "image/jpeg");
  }, runPicker("Gallery unavailable")),
  pickDocument: Effect.fn("CapturePicker.document")(function* () {
    const result = yield* fromMobilePromise(() =>
      DocumentPicker.getDocumentAsync({
        type: [...ALLOWED_ATTACHMENT_TYPES],
        multiple: true,
        copyToCacheDirectory: true,
      }),
    );
    return yield* readAssets(
      result,
      (index) => `document-${index + 1}`,
      "application/octet-stream",
    );
  }, runPicker("Document picker unavailable")),
};
