import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { prefersMarkdown } from "./accept";
import { injectHead } from "./head";
import { type PublicPage, pageMarkdown } from "./pages";
import {
  contentSignal,
  htmlLinks,
  markdownHeaders,
  markdownType,
  pageLinks,
  textResponse,
} from "./response";

export const publicPageResponse = Effect.fn("servePublicPage")(function* (
  fs: FileSystem.FileSystem,
  filePath: string,
  page: PublicPage,
  origin: string,
  trial: string,
  accept: string | undefined,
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
  const pageHtml = yield* injectHead(html, page, origin);
  const htmlHeaders = {
    ...headers,
    "content-signal": contentSignal,
    link: htmlLinks(origin)(page),
  };
  const response = textResponse("text/html; charset=utf-8")(htmlHeaders)(pageHtml);
  return trial === "" ? response : HttpServerResponse.setHeader(response, "origin-trial", trial);
});
