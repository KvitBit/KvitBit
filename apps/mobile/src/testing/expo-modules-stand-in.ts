/**
 * Centralized Bun `mock.module(...)` installers for Expo, native, and internal mobile modules.
 * Test files import these helpers instead of calling `mock.module` directly.
 */
import { mock } from "bun:test";
import type * as Effect from "effect/Effect";
import type { PickedImportFile } from "../features/imports/import-files";
import type { Transfer } from "../platform/transfer/port";

const defaultImagePicker = {
  CameraType: { back: "back", front: "front" },
  requestCameraPermissionsAsync: () => Promise.resolve({ granted: true }),
  launchCameraAsync: () => Promise.resolve({ canceled: true as const, assets: null }),
  launchImageLibraryAsync: () => Promise.resolve({ canceled: true as const, assets: null }),
};

const defaultDocumentPicker = {
  getDocumentAsync: () => Promise.resolve({ canceled: true as const, assets: null }),
};

export const installExpoClipboardStandIn = (exports: {
  readonly setStringAsync: (value: string) => Promise<boolean>;
}): void => {
  mock.module("expo-clipboard", () => exports);
};

export const installExpoImagePickerStandIn = <Overrides>(overrides?: Overrides): void => {
  mock.module("expo-image-picker", () => ({ ...defaultImagePicker, ...overrides }));
};

export const installExpoDocumentPickerStandIn = <Overrides>(overrides?: Overrides): void => {
  mock.module("expo-document-picker", () => ({ ...defaultDocumentPicker, ...overrides }));
};

export const installExpoWebBrowserStandIn = <Exports>(exports: Exports): void => {
  mock.module("expo-web-browser", () => exports);
};

export const installExpoFileSystemStandIn = <Exports>(exports: Exports): void => {
  mock.module("expo-file-system", () => exports);
};

export const installExpoLegacyFileSystemStandIn = <Exports>(exports: Exports): void => {
  mock.module("expo-file-system/legacy", () => exports);
};

export const installExpoSharingStandIn = (exports: {
  readonly shareAsync: (uri: string, options?: { readonly mimeType?: string }) => Promise<void>;
}): void => {
  mock.module("expo-sharing", () => exports);
};

export const installExpoTaskManagerStandIn = (exports: {
  readonly isTaskDefined: (name: string) => boolean;
  readonly defineTask: (name: string, work: () => Promise<number>) => void;
}): void => {
  mock.module("expo-task-manager", () => exports);
};

export const installExpoBackgroundTaskStandIn = (exports: {
  readonly BackgroundTaskResult: { readonly Success: number; readonly Failed: number };
}): void => {
  mock.module("expo-background-task", () => exports);
};

export const installPasskeysStandIn = <Exports>(exports: Exports): void => {
  mock.module("react-native-passkeys", () => exports);
};

export const installBlobStoreStandIn = (exports: {
  readonly blobOf: (uri: string, contentType?: string) => Promise<Blob>;
}): void => {
  mock.module(
    new URL("../platform/capture/blob-store.ts", import.meta.url).pathname,
    () => exports,
  );
};

export const installTransferStandIn = (makeTransfer: () => Transfer): void => {
  mock.module(new URL("../platform/transfer/transfer.ts", import.meta.url).pathname, () => ({
    makeTransfer,
  }));
};

export const installImportFilesStandIn = (exports: {
  readonly pickImportFiles: () => Effect.Effect<ReadonlyArray<PickedImportFile>, unknown>;
  readonly pickReplacementFile: () => Effect.Effect<PickedImportFile | null, unknown>;
}): void => {
  mock.module(
    new URL("../features/imports/import-files.ts", import.meta.url).pathname,
    () => exports,
  );
};
