import { dispositionFileName } from "@kvitbit/ui-port";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { siteOk } from "./api";

export const browserOrigin = () => {
  const location = globalThis.location;
  return location === undefined || location.origin === "null"
    ? "http://localhost"
    : location.origin;
};

export const leaveApp = (url: string) =>
  Effect.try({
    try: () => globalThis.location.assign(url),
    catch: () => "navigation-failed" as const,
  });

export const currentSearch = () => globalThis.location?.search ?? "";

export const writeClipboard = Effect.fn("writeClipboard")(function* (text: string) {
  const clipboard = globalThis.navigator?.clipboard;
  if (clipboard === undefined) return false;
  return yield* Effect.tryPromise({
    try: () => clipboard.writeText(text),
    catch: () => "clipboard-unavailable" as const,
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
});

const tryDownload = <A>(operation: () => A) =>
  Effect.try({ try: operation, catch: () => "download-unavailable" as const });

const releaseDownloadUrl = (objectUrl: string) =>
  Effect.sleep("1 second").pipe(
    Effect.andThen(tryDownload(() => URL.revokeObjectURL(objectUrl))),
    Effect.forkDetach,
    Effect.asVoid,
  );

const saveBlob = (document: Document, blob: Blob, filename: string) =>
  Effect.acquireUseRelease(
    tryDownload(() => URL.createObjectURL(blob)),
    (objectUrl) =>
      Effect.acquireUseRelease(
        tryDownload(() => document.createElement("a")),
        (anchor) =>
          tryDownload(() => {
            anchor.href = objectUrl;
            anchor.download = filename;
            document.body.append(anchor);
            anchor.click();
          }),
        (anchor) => tryDownload(() => anchor.remove()),
      ),
    releaseDownloadUrl,
  );

/** Saves bytes the page already holds (a typed client download) as a file. */
export const saveBytes = Effect.fn("saveBytes")(function* ({
  bytes,
  filename,
  contentType,
}: {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
}) {
  const document = globalThis.document;
  if (document === undefined || !Predicate.isFunction(URL.createObjectURL)) return;
  yield* saveBlob(document, new Blob([Uint8Array.from(bytes)], { type: contentType }), filename);
});

export const downloadFile = Effect.fn("downloadFile")(function* ({
  path,
  filename,
}: {
  readonly path: `/${string}`;
  readonly filename?: string | undefined;
}) {
  const response = yield* siteOk({ method: "GET", path });
  yield* saveBytes({
    bytes: response.body,
    filename:
      filename ??
      dispositionFileName({
        header: response.headers["content-disposition"] ?? null,
        fallback: "kvitbit-export.zip",
      }),
    contentType: response.headers["content-type"] ?? "",
  });
});
