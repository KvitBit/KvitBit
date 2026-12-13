import { Api } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { policyFor } from "./policy";
import type { SiteRequest } from "./ports";

const routes: Array<{ method: string; kind: "upload" | "download"; parts: ReadonlyArray<string> }> =
  [];
for (const [group, definition] of Rec.toEntries(Api.groups)) {
  for (const [endpoint, operation] of Rec.toEntries<string, { method: string; path: string }>(
    definition.endpoints,
  )) {
    const kind = policyFor({ group, endpoint })?.kind;
    if (kind === "download" || kind === "upload")
      routes.push({ kind, method: operation.method, parts: Str.split("/")(operation.path) });
  }
}

// Accept canonical route segments only. An encoded separator must never change the matched operation.
const segment = /^[a-zA-Z0-9_-]+$/;
export const allowsFile = (file: {
  kind: "download" | "upload";
  method: string;
  path: string;
}): boolean => {
  const parts = Str.split("/")(file.path);
  return Arr.some(
    routes,
    (route) =>
      route.method === file.method &&
      route.kind === file.kind &&
      route.parts.length === parts.length &&
      Arr.every(route.parts, (part, index) =>
        Str.startsWith(":")(part) ? segment.test(parts[index] ?? "") : part === parts[index],
      ),
  );
};

const parseUrl = Option.liftThrowable((path: string, base: string) => new URL(path, base));
const decodePath = Option.liftThrowable(decodeURIComponent);

/**
 * A path as the server's router matches it: case-insensitive, repeated slashes collapsed, `;`
 * ending the path, dot segments resolved. `None` when it does not parse.
 */
const routed = (path: string): Option.Option<string> => {
  const [beforeParams = ""] = Str.split(";")(Str.toLowerCase(path));
  return Option.map(parseUrl(Str.replaceAll(/\/+/g, "/")(beforeParams), "http://site"), (url) =>
    Str.replaceAll(/\/+/g, "/")(url.pathname),
  );
};

const isContractPathname = (pathname: string): boolean =>
  pathname === "/api/v1" || Str.startsWith("/api/v1/")(pathname);

/** Neither encoding, case nor slashes can hide a contract path; an unparsable one counts as one. */
const isContractPath = (url: URL): boolean =>
  Arr.some([Option.some(url.pathname), decodePath(url.pathname)], (candidate) =>
    candidate.pipe(
      Option.flatMap(routed),
      Option.match({
        onNone: () => true,
        onSome: isContractPathname,
      }),
    ),
  );

export const allowsSite = (request: SiteRequest): boolean =>
  Option.exists(
    parseUrl(request.path, "https://site.invalid"),
    (url) =>
      url.origin === "https://site.invalid" &&
      (!isContractPath(url) ||
        (request.method === "GET" &&
          allowsFile({ kind: "download", method: "GET", path: url.pathname }))),
  );
