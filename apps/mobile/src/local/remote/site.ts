/**
 * Same-origin requests outside the typed contract (Better Auth, release manifest, uploads). Any
 * status is a response; only a request that got no response fails.
 */

import { toUiError, UiError } from "@kvitbit/ui-port/api";
import type { SiteRequest, SiteResponse } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpBody from "effect/http/HttpBody";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Str from "effect/String";

/** The origin `site` paths resolve against; the browser's own origin unless provided. */
export const SiteOrigin = Context.Reference<string>("@kvitbit/web/local/remote/SiteOrigin", {
  defaultValue: () => {
    const location = globalThis.location;
    return location === undefined || location.origin === "null"
      ? "http://localhost"
      : location.origin;
  },
});

type Body = NonNullable<SiteRequest["body"]>;
type Part = Extract<Body, { _tag: "Multipart" }>["parts"][number];

const appendPart = (form: FormData, part: Part): FormData => {
  if ("bytes" in part) {
    const blob = new Blob([new Uint8Array(part.bytes)], { type: part.contentType });
    form.append(part.name, blob, part.fileName);
  } else {
    form.append(part.name, part.value);
  }
  return form;
};

const withBody = (
  request: HttpClientRequest.HttpClientRequest,
  body: SiteRequest["body"],
): Effect.Effect<HttpClientRequest.HttpClientRequest, HttpBody.HttpBodyError> => {
  if (body === undefined) return Effect.succeed(request);
  if (body._tag === "Json") return HttpClientRequest.bodyJson(request, body.value);
  const form = Arr.reduce(body.parts, new FormData(), appendPart);
  return request.pipe(HttpClientRequest.bodyFormData(form), Effect.succeed);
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

/**
 * The request's URL once resolved and normalised (`//host`, dot segments), when it stays on
 * `origin` and is no contract write (those go through the typed client and the store's guard).
 */
const siteUrl = (request: SiteRequest, origin: string): Option.Option<URL> =>
  Option.filter(
    parseUrl(request.path, origin),
    (url) =>
      Option.exists(parseUrl("/", origin), (home) => url.origin === home.origin) &&
      (request.method === "GET" || !isContractPath(url)),
  );

/**
 * Sends the session cookie and refuses redirects on every same-origin request, keeping other fetch
 * options: a redirect must not land a POST on a login page or read a cross-origin target.
 */
const withCredentials = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  FetchHttpClient.RequestInit.pipe(
    Effect.serviceOption,
    Effect.flatMap((init) =>
      Effect.provideService(effect, FetchHttpClient.RequestInit, {
        ...Option.getOrElse(init, () => ({})),
        credentials: "include",
        redirect: "error",
      }),
    ),
  );

export const makeSite = ({ http, origin }: { http: HttpClient.HttpClient; origin: string }) =>
  Effect.fn("LocalRemote.site")(function* (request: SiteRequest) {
    const resolved = siteUrl(request, origin);
    if (Option.isNone(resolved)) return yield* Effect.fail(UiError.unexpected());
    const url = resolved.value;
    const base = HttpClientRequest.make(request.method)(url, {
      headers: request.headers ?? {},
    });
    return yield* withBody(base, request.body).pipe(
      Effect.flatMap((built) => http.execute(built)),
      Effect.flatMap((response) =>
        Effect.map(
          response.arrayBuffer,
          (buffer): SiteResponse => ({
            status: response.status,
            headers: { ...response.headers },
            body: new Uint8Array(buffer),
          }),
        ),
      ),
      withCredentials,
      Effect.mapError((failure): UiError => toUiError(failure)),
    );
  });
