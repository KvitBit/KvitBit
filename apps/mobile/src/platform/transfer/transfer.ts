import { allowsFile } from "@kvitbit/ui-port/local";
import { allowsDownload } from "./port";
/**
 * Android Transfer (ui-port-contracts 5.3): `expo-file-system` multipart upload task with field
 * `file` and the bearer header, `downloadAsync` into the cache directory, `expo-sharing` for the
 * system viewer and share-to-save. Web lives in `transfer.web.ts`.
 */

import { UiError } from "@kvitbit/ui-port/api";
import * as EffectArray from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import type * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import {
  cacheDirectory,
  createUploadTask,
  deleteAsync,
  downloadAsync,
  EncodingType,
  type FileSystemDownloadResult,
  FileSystemUploadType,
  getInfoAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { shareAsync } from "expo-sharing";
import { appVersionHeaders, mobileApiFetch, observeApiUpgrade } from "../../runtime/app-version";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { tryPlatform } from "../platform-effect";
import {
  apiUrl,
  authHeaders,
  done,
  downloadedFile,
  errorFromResponse,
  failed,
  fileUriRef,
  isSuccess,
  jsonBody,
  parseJson,
  type SavedFile,
  safeFileName,
  type TransferTarget,
} from "./http";
import type { DownloadRequest, Transfer, UploadRequest } from "./port";

const header = (headers: Record<string, string>, name: string): string | null => {
  const key = Option.getOrUndefined(
    EffectArray.findFirst(EffectRecord.keys(headers), (k) => EffectString.toLowerCase(k) === name),
  );
  return key === undefined ? null : (headers[key] ?? null);
};

const upload = Effect.fn("NativeTransfer.upload")(function* (
  target: TransferTarget,
  req: UploadRequest,
) {
  if (!allowsFile({ kind: "upload", method: "POST", path: `/api/v1${req.path}` }))
    return failed(UiError.unexpected());
  if (req.file.ref._tag !== "FileUri") return failed(UiError.unexpected());
  const fileUri = req.file.ref.uri;
  const task = yield* tryPlatform(() =>
    createUploadTask(
      apiUrl(target.origin, req.path),
      fileUri,
      {
        httpMethod: "POST",
        uploadType: FileSystemUploadType.MULTIPART,
        fieldName: "file",
        mimeType: req.file.contentType,
        headers: {
          accept: "application/json",
          ...authHeaders(target.credentials),
          ...req.headers,
          ...appVersionHeaders(),
        },
      },
      (progress) => {
        if (progress.totalBytesExpectedToSend > 0)
          req.onProgress?.(progress.totalBytesSent / progress.totalBytesExpectedToSend);
      },
    ),
  );
  const response = yield* fromMobilePromise(() => task.uploadAsync());
  if (response === undefined || response === null) return failed(UiError.cancelled);
  const body = parseJson(response.body);
  observeApiUpgrade({ status: response.status, body });
  if (isSuccess(response.status)) return done(body);
  return failed(
    errorFromResponse({
      status: response.status,
      body,
      requestId: header(response.headers, "x-request-id"),
    }),
  );
});

/** `downloadAsync` only GETs, so a JSON POST is fetched and written to the cache as base64. */
const postDownload = Effect.fn("NativeTransfer.postDownload")(function* (
  target: TransferTarget,
  req: DownloadRequest,
  json: Schema.Json,
  uri: string,
) {
  const fetch = yield* mobileApiFetch;
  const body = yield* jsonBody(json);
  const response = yield* fromMobilePromise(() =>
    fetch(apiUrl(target.origin, req.path, req.query), {
      method: "POST",
      headers: { ...authHeaders(target.credentials), "content-type": "application/json" },
      body,
    }),
  );
  const requestId = response.headers.get("x-request-id");
  if (!isSuccess(response.status)) {
    const text = yield* fromMobilePromise(() => response.text()).pipe(
      Effect.orElseSucceed(() => ""),
    );
    return failed(errorFromResponse({ status: response.status, body: parseJson(text), requestId }));
  }
  const buffer = yield* fromMobilePromise(() => response.arrayBuffer());
  const bytes = new Uint8Array(buffer);
  yield* fromMobilePromise(() =>
    writeAsStringAsync(uri, Base64.encode(bytes), { encoding: EncodingType.Base64 }),
  );
  return done(
    downloadedFile({
      ref: fileUriRef(uri),
      size: bytes.byteLength,
      request: req,
      disposition: response.headers.get("content-disposition"),
      contentType: response.headers.get("content-type"),
    }),
  );
});

const download = Effect.fn("NativeTransfer.download")(function* (
  target: TransferTarget,
  req: DownloadRequest,
) {
  if (!allowsDownload(req)) return failed(UiError.unexpected());
  const now = yield* Clock.currentTimeMillis;
  const uri = `${cacheDirectory ?? ""}${now}-${safeFileName(req.filename)}`;
  if (req.json !== undefined) return yield* postDownload(target, req, req.json, uri);
  const response = yield* fromMobilePromise(() =>
    downloadAsync(apiUrl(target.origin, req.path, req.query), uri, {
      headers: { ...authHeaders(target.credentials), ...appVersionHeaders() },
    }),
  );
  if (!isSuccess(response.status)) return yield* discardFailedDownload(response);
  const info = yield* fromMobilePromise(() => getInfoAsync(response.uri));
  return done(
    downloadedFile({
      ref: fileUriRef(response.uri),
      size: info.exists ? info.size : 0,
      request: req,
      disposition: header(response.headers, "content-disposition"),
      contentType: header(response.headers, "content-type"),
    }),
  );
});

const discardFailedDownload = Effect.fn("NativeTransfer.discardFailedDownload")(function* (
  response: FileSystemDownloadResult,
) {
  const text = yield* fromMobilePromise(() => readAsStringAsync(response.uri)).pipe(
    Effect.orElseSucceed(() => ""),
  );
  yield* Effect.ignore(fromMobilePromise(() => deleteAsync(response.uri, { idempotent: true })));
  const body = parseJson(text);
  observeApiUpgrade({ status: response.status, body });
  return failed(
    errorFromResponse({
      status: response.status,
      body,
      requestId: header(response.headers, "x-request-id"),
    }),
  );
});

export const makeTransfer = (target: TransferTarget): Transfer => {
  const share = (file: SavedFile) => {
    if (file.ref._tag !== "FileUri")
      return runMobileEffect(Effect.succeed(failed(UiError.unexpected())));
    const uri = file.ref.uri;
    return runMobileEffect(
      fromMobilePromise(() =>
        shareAsync(uri, { mimeType: file.contentType, dialogTitle: file.name }),
      ).pipe(
        Effect.map(done),
        Effect.orElseSucceed(() => failed(UiError.unexpected())),
      ),
    );
  };
  return {
    upload: (req) =>
      runMobileEffect(
        upload(target, req).pipe(Effect.orElseSucceed(() => failed(UiError.offline))),
      ),
    download: (req) =>
      runMobileEffect(
        download(target, req).pipe(Effect.orElseSucceed(() => failed(UiError.offline))),
      ),
    open: share,
    share,
  };
};
