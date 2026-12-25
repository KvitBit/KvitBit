import { allowsFile } from "@kvitbit/ui-port/local";
import { allowsDownload } from "./port";
/**
 * Web/PWA Transfer (ui-port-contracts 5.3): XHR multipart upload (progress through
 * `xhr.upload`), fetch to a Blob for downloads, a new tab to open and Web Share with files, else
 * an `<a download>`, to share. The session cookie authenticates, so no header is added.
 */

import { UiError } from "@kvitbit/ui-port/api";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as EffectRecord from "effect/Record";
import { appVersionHeaders, mobileApiFetch, observeApiUpgrade } from "../../runtime/app-version";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { blobOf } from "../capture/blob-store";
import { tryPlatform } from "../platform-effect";
import {
  apiUrl,
  authHeaders,
  done,
  downloadedFile,
  errorFromResponse,
  failed,
  isSuccess,
  jsonBody,
  objectUrlRef,
  parseJson,
  type SavedFile,
  type TransferResult,
  type TransferTarget,
} from "./http";
import type { DownloadRequest, Transfer, UploadRequest } from "./port";

const downloadLink = (file: SavedFile, url: string): void => {
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
};

const upload = Effect.fn("WebTransfer.upload")(function* (
  target: TransferTarget,
  req: UploadRequest,
) {
  if (!allowsFile({ kind: "upload", method: "POST", path: `/api/v1${req.path}` }))
    return failed(UiError.unexpected());
  const blob = yield* fromMobilePromise(() => blobOf(req.file.ref));
  if (blob === null) return failed(UiError.unexpected());
  const result = yield* Deferred.make<TransferResult<unknown>>();
  const complete = (outcome: TransferResult<unknown>) => {
    Deferred.doneUnsafe(result, Effect.succeed(outcome));
  };
  yield* tryPlatform(() => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiUrl(target.origin, req.path));
    xhr.withCredentials = true;
    xhr.setRequestHeader("accept", "application/json");
    for (const [name, value] of EffectRecord.toEntries({
      ...authHeaders(target.credentials),
      ...req.headers,
      ...appVersionHeaders(),
    })) {
      xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) req.onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      const body = parseJson(xhr.responseText);
      observeApiUpgrade({ status: xhr.status, body });
      complete(
        isSuccess(xhr.status)
          ? done(body)
          : failed(
              errorFromResponse({
                status: xhr.status,
                body,
                requestId: xhr.getResponseHeader("x-request-id"),
              }),
            ),
      );
    };
    xhr.onerror = () => complete(failed(UiError.offline));
    xhr.ontimeout = () => complete(failed(UiError.timeout));
    xhr.onabort = () => complete(failed(UiError.cancelled));
    const form = new FormData();
    const typed =
      req.file.contentType !== "" && blob.type !== req.file.contentType
        ? new File([blob], req.file.name, { type: req.file.contentType })
        : blob;
    form.append("file", typed, req.file.name);
    xhr.send(form);
  });
  return yield* Deferred.await(result);
});

const download = Effect.fn("WebTransfer.download")(function* (
  target: TransferTarget,
  req: DownloadRequest,
) {
  if (!allowsDownload(req)) return failed(UiError.unexpected());
  const fetch = yield* mobileApiFetch;
  const body = req.json === undefined ? undefined : yield* jsonBody(req.json);
  const response = yield* fromMobilePromise(() =>
    fetch(apiUrl(target.origin, req.path, req.query), {
      credentials: "include",
      ...(body === undefined
        ? { headers: authHeaders(target.credentials) }
        : {
            method: "POST",
            headers: { ...authHeaders(target.credentials), "content-type": "application/json" },
            body,
          }),
    }),
  );
  if (!isSuccess(response.status)) {
    const text = yield* fromMobilePromise(() => response.text()).pipe(
      Effect.orElseSucceed(() => ""),
    );
    return failed(
      errorFromResponse({
        status: response.status,
        body: parseJson(text),
        requestId: response.headers.get("x-request-id"),
      }),
    );
  }
  const blob = yield* fromMobilePromise(() => response.blob());
  const url = yield* tryPlatform(() => URL.createObjectURL(blob));
  return done(
    downloadedFile({
      ref: objectUrlRef(url),
      size: blob.size,
      request: req,
      disposition: response.headers.get("content-disposition"),
      contentType: blob.type,
    }),
  );
});

export const makeTransfer = (target: TransferTarget): Transfer => ({
  upload: (req) =>
    runMobileEffect(upload(target, req).pipe(Effect.orElseSucceed(() => failed(UiError.offline)))),
  download: (req) =>
    runMobileEffect(
      download(target, req).pipe(Effect.orElseSucceed(() => failed(UiError.offline))),
    ),
  open: (file) =>
    runMobileEffect(open(file).pipe(Effect.orElseSucceed(() => failed(UiError.unexpected())))),
  share: (file) =>
    runMobileEffect(share(file).pipe(Effect.orElseSucceed(() => failed(UiError.unexpected())))),
});

const open = Effect.fn("WebTransfer.open")(function* (file: SavedFile) {
  let url: string;
  switch (file.ref._tag) {
    case "ObjectUrl":
      url = file.ref.url;
      break;
    case "FileUri":
      url = file.ref.uri;
      break;
    case "IndexedDbBlob": {
      const blob = yield* fromMobilePromise(() => blobOf(file.ref));
      if (blob === null) return failed(UiError.unexpected());
      url = yield* tryPlatform(() => URL.createObjectURL(blob));
      break;
    }
    case "UnavailableReceipt":
      return failed(UiError.unexpected());
  }
  yield* tryPlatform(() => window.open(url, "_blank", "noopener"));
  return done(undefined);
});

const share = Effect.fn("WebTransfer.share")(function* (file: SavedFile) {
  const blob = yield* fromMobilePromise(() => blobOf(file.ref));
  if (blob === null) return failed(UiError.unexpected());
  const asFile = yield* tryPlatform(() => new File([blob], file.name, { type: file.contentType }));
  const files = [asFile];
  const shared = yield* tryPlatform(() => navigator.canShare?.({ files }) === true).pipe(
    Effect.flatMap((supported) =>
      supported
        ? fromMobilePromise(() => navigator.share({ files, title: file.name })).pipe(
            Effect.as(true),
          )
        : Effect.succeed(false),
    ),
    Effect.catch(({ cause }) =>
      Effect.succeed(cause instanceof DOMException && cause.name === "AbortError"),
    ),
  );
  if (shared) return done(undefined);
  const url = yield* tryPlatform(() => URL.createObjectURL(blob));
  yield* tryPlatform(() => downloadLink(file, url));
  yield* Effect.forkDetach(
    Effect.sleep("60 seconds").pipe(
      Effect.andThen(Effect.ignore(tryPlatform(() => URL.revokeObjectURL(url)))),
    ),
  );
  return done(undefined);
});
