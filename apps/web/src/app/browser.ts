import { dispositionFileName } from "@kvitbit/ui-port";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Predicate from "effect/Predicate";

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

export const fetchBrowser = ({
  request,
  options,
}: {
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly options?: Pick<RequestInit, "redirect">;
}) =>
  HttpClient.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { credentials: "same-origin", ...options }),
    Effect.provideServiceEffect(
      FetchHttpClient.Fetch,
      Effect.sync(() => globalThis.fetch),
    ),
  );

export const fetchBrowserOk = (request: HttpClientRequest.HttpClientRequest) =>
  fetchBrowser({ request }).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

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

export const readSessionStorage = (key: string) =>
  Effect.try({
    try: () => globalThis.sessionStorage.getItem(key),
    catch: () => "storage-unavailable" as const,
  });

export const writeSessionStorage = ({
  key,
  value,
}: {
  readonly key: string;
  readonly value: string | null;
}) =>
  Effect.try({
    try: () => {
      if (value === null) globalThis.sessionStorage.removeItem(key);
      else globalThis.sessionStorage.setItem(key, value);
    },
    catch: () => "storage-unavailable" as const,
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

/** GETs `path` and saves the response; with `body`, POSTs it as JSON instead. */
export const downloadFile = Effect.fn("downloadFile")(function* ({
  path,
  filename,
  body,
}: {
  readonly path: string;
  readonly filename?: string | undefined;
  readonly body?: unknown;
}) {
  const url = `${browserOrigin()}${path}`;
  const request =
    body === undefined
      ? HttpClientRequest.get(url)
      : yield* HttpClientRequest.bodyJson(HttpClientRequest.post(url), body);
  const response = yield* fetchBrowserOk(request);
  const suggestedName =
    filename ??
    dispositionFileName({
      header: response.headers["content-disposition"] ?? null,
      fallback: "kvitbit-export.zip",
    });
  const bytes = yield* response.arrayBuffer;
  const document = globalThis.document;
  if (document === undefined || !Predicate.isFunction(URL.createObjectURL)) return;
  const blob = new Blob([bytes], { type: response.headers["content-type"] ?? "" });
  yield* saveBlob(document, blob, suggestedName);
});
