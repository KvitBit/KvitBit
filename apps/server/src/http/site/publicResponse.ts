import type { ReleaseInfo } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Option from "effect/Option";
import { prefersMarkdown } from "./accept";
import { injectAndroidApkLink, injectHead } from "./head";
import { type PublicPage, pageMarkdown } from "./pages";
import {
  contentSignal,
  htmlLinks,
  markdownHeaders,
  markdownType,
  pageLinks,
  textResponse,
} from "./response";
import { renderSsrIntoTemplate, type SsrRenderer, type SsrSessionDeps } from "./ssr";

export type AndroidReleaseLink = ReleaseInfo;

export interface PublicSsrContext {
  readonly renderer: Option.Option<SsrRenderer>;
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly deps: SsrSessionDeps;
  readonly androidRelease?: ReleaseInfo | null | undefined;
}

export const publicPageResponse = Effect.fn("servePublicPage")(function* (
  fs: FileSystem.FileSystem,
  filePath: string,
  page: PublicPage,
  origin: string,
  trial: string,
  accept: string | undefined,
  androidRelease?: AndroidReleaseLink | undefined,
  ssr?: PublicSsrContext | undefined,
) {
  const headers = {
    vary: "Accept",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
  };
  if (prefersMarkdown(accept)) {
    return textResponse(markdownType)({
      ...headers,
      ...markdownHeaders,
      link: Arr.join(pageLinks(origin)(page), ", "),
    })(pageMarkdown(origin)(page));
  }
  const html = yield* Effect.orDie(fs.readFileString(filePath));
  const withHead = yield* injectHead(html, page, origin);
  const withSsr =
    ssr === undefined
      ? { html: withHead, personalized: false }
      : yield* renderSsrIntoTemplate(
          ssr.renderer,
          withHead,
          ssr.request,
          ssr.deps,
          ssr.androidRelease,
        );
  const pageHtml =
    androidRelease === undefined
      ? withSsr.html
      : injectAndroidApkLink(withSsr.html, androidRelease);
  const baseHeaders = withSsr.personalized
    ? { ...headers, vary: "Accept, Cookie", "cache-control": "private, no-cache" }
    : headers;
  const htmlHeaders = {
    ...baseHeaders,
    "content-signal": contentSignal,
    link: htmlLinks(origin)(page),
  };
  const response = textResponse("text/html; charset=utf-8")(htmlHeaders)(pageHtml);
  return trial === "" ? response : HttpServerResponse.setHeader(response, "origin-trial", trial);
});
