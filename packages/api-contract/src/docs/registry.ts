import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { DocPage, DocPageId } from "./model";
import { apiDoc } from "./pages/api";
import { authDoc } from "./pages/auth";
import { carddavDoc } from "./pages/carddav";
import { cliDoc } from "./pages/cli";
import { developersDoc } from "./pages/developers";
import { mcpDoc } from "./pages/mcp";
import { webhooksDoc } from "./pages/webhooks";
import { webmcpDoc } from "./pages/webmcp";

/** Interactive Scalar reference, linked from every page's sidebar. */
export const API_REFERENCE_PATH = "/api/v1/docs";

const hub = developersDoc([apiDoc, authDoc, mcpDoc, webhooksDoc, cliDoc, carddavDoc, webmcpDoc]);

export const DOC_PAGES: Readonly<Record<DocPageId, DocPage>> = {
  developers: hub,
  api: apiDoc,
  auth: authDoc,
  mcp: mcpDoc,
  webhooks: webhooksDoc,
  cli: cliDoc,
  carddav: carddavDoc,
  webmcp: webmcpDoc,
};

/**
 * Every developer doc page in sidebar order, the portal hub first. Routes, the sitemap,
 * `llms.txt`, the API catalog and WebMCP navigation all derive from this list.
 */
export const DEVELOPER_DOCS: ReadonlyArray<DocPage> = [
  hub,
  apiDoc,
  authDoc,
  mcpDoc,
  webhooksDoc,
  cliDoc,
  carddavDoc,
  webmcpDoc,
];

export const docPageByPath = (path: string): Option.Option<DocPage> =>
  Arr.findFirst(DEVELOPER_DOCS, (page) => page.path === path || page.mirror === path);

/** The `.md` mirror of a doc page path, or undefined for other paths. */
export const docMirrorOf = (path: string): string | undefined =>
  Option.getOrUndefined(
    Option.map(
      Arr.findFirst(DEVELOPER_DOCS, (page) => page.path === path),
      (page) => page.mirror,
    ),
  );
