import * as Arr from "effect/Array";
import * as Str from "effect/String";

interface StaticCache {
  readonly match: (url: string) => Promise<Response | undefined>;
  readonly put: (url: string, response: ReturnType<Response["clone"]>) => Promise<void>;
}

// Cloudflare provides the Cache API in the Worker isolate.
declare const caches: { open: (name: string) => Promise<StaticCache> };

interface EdgeEnv {
  readonly ORIGIN: string;
  readonly KVITBIT_EDGE_ORIGIN_SECRET: string;
  readonly STATIC_CACHE_ENABLED: string;
}

interface EdgeContext {
  readonly waitUntil: (work: Promise<unknown>) => void;
}

const staticPaths = ["/assets/", "/fonts/", "/app/_expo/static/"];
const publicCacheControl = /(?:^|,)\s*public\s*(?:,|$)/i;
const freshnessDirective = /(?:^|,)\s*(?:s-maxage|max-age)\s*=\s*[1-9]\d*\s*(?:,|$)/i;
const blockedCacheControl = /(?:^|,)\s*(?:private|no-store|no-cache)(?:\s*[,=]|\s*$)/i;

const isSharedStaticResponse = (response: Response) => {
  const cacheControl = response.headers.get("Cache-Control") ?? "";
  const vary = Str.toLowerCase(response.headers.get("Vary") ?? "");
  return (
    response.status === 200 &&
    publicCacheControl.test(cacheControl) &&
    freshnessDirective.test(cacheControl) &&
    !blockedCacheControl.test(cacheControl) &&
    !response.headers.has("Set-Cookie") &&
    (vary === "" || vary === "accept-encoding")
  );
};

const forward = (
  request: Request,
  publicUrl: URL,
  origin: URL,
  secret: string,
  clientIp: string,
) => {
  origin.pathname = publicUrl.pathname;
  origin.search = publicUrl.search;
  const headers = new Headers(request.headers);
  headers.delete("Host");
  headers.delete("Forwarded");
  headers.set("X-Origin-Secret", secret);
  headers.set("X-Forwarded-Host", publicUrl.host);
  headers.set("X-Forwarded-Proto", "https");
  headers.set("X-Forwarded-For", clientIp);
  headers.set("CF-Connecting-IP", clientIp);
  // @effect-diagnostics-next-line globalFetch:off -- Cloudflare native streamed subrequest.
  return fetch(origin.href, {
    method: request.method,
    body: request.body,
    headers,
    redirect: "manual",
    cache: "no-store",
  });
};

export default {
  // @effect-diagnostics-next-line asyncFunction:off -- Cloudflare Worker fetch entry point.
  async fetch(request: Request, env: EdgeEnv, ctx: EdgeContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }

    const clientIp = request.headers.get("CF-Connecting-IP");
    if (clientIp === null || clientIp === "" || env.KVITBIT_EDGE_ORIGIN_SECRET === "") {
      return new Response(null, { status: 503 });
    }

    const origin = new URL(env.ORIGIN);
    const fetchOrigin = () =>
      forward(request, url, origin, env.KVITBIT_EDGE_ORIGIN_SECRET, clientIp);
    if (
      env.STATIC_CACHE_ENABLED !== "true" ||
      request.method !== "GET" ||
      request.headers.has("Range") ||
      !Arr.some(staticPaths, (prefix) => Str.startsWith(prefix)(url.pathname))
    ) {
      return await fetchOrigin();
    }

    const cache = await caches.open("kvitbit-static");
    const cached = await cache.match(url.href);
    if (cached !== undefined) return cached;
    const response = await fetchOrigin();
    if (isSharedStaticResponse(response)) {
      ctx.waitUntil(cache.put(url.href, response.clone()));
    }
    return response;
  },
};
