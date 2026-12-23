import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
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

// Strip untrusted client correlation and trace context before forwarding to Cloud Run.
const untrustedCorrelationHeaders = [
  "X-Request-Id",
  "X-Correlation-Id",
  "X-Cloud-Trace-Context",
  "traceparent",
  "tracestate",
  "baggage",
  "b3",
  "X-B3-TraceId",
  "X-B3-SpanId",
  "X-B3-ParentSpanId",
  "X-B3-Sampled",
  "X-B3-Flags",
] as const;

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

const withTrustedRequestId = (response: Response, requestId: string): Response => {
  if (response.headers.get("X-Request-Id") === requestId) return response;
  const headers = new Headers(response.headers);
  headers.set("X-Request-Id", requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const forward = (
  request: Request,
  publicUrl: URL,
  origin: URL,
  secret: string,
  clientIp: string,
  requestId: string,
) => {
  origin.pathname = publicUrl.pathname;
  origin.search = publicUrl.search;
  const headers = new Headers(request.headers);
  headers.delete("Host");
  headers.delete("Forwarded");
  for (const name of untrustedCorrelationHeaders) {
    headers.delete(name);
  }
  headers.set("X-Origin-Secret", secret);
  headers.set("X-Request-Id", requestId);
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
    const requestId = SecureRandom.uuidV4Unsafe();
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return new Response(null, {
        status: 308,
        headers: {
          Location: url.href,
          "X-Request-Id": requestId,
          "Cache-Control": "no-store",
        },
      });
    }

    const clientIp = request.headers.get("CF-Connecting-IP");
    if (clientIp === null || clientIp === "" || env.KVITBIT_EDGE_ORIGIN_SECRET === "") {
      return new Response(null, {
        status: 503,
        headers: {
          "X-Request-Id": requestId,
          "Cache-Control": "no-store",
        },
      });
    }

    const origin = new URL(env.ORIGIN);
    const fetchOrigin = () =>
      forward(request, url, origin, env.KVITBIT_EDGE_ORIGIN_SECRET, clientIp, requestId);
    if (
      env.STATIC_CACHE_ENABLED !== "true" ||
      request.method !== "GET" ||
      request.headers.has("Range") ||
      !Arr.some(staticPaths, (prefix) => Str.startsWith(prefix)(url.pathname))
    ) {
      return withTrustedRequestId(await fetchOrigin(), requestId);
    }

    const cache = await caches.open("kvitbit-static");
    const cached = await cache.match(url.href);
    if (cached !== undefined) return withTrustedRequestId(cached, requestId);
    const response = await fetchOrigin();
    if (isSharedStaticResponse(response)) {
      ctx.waitUntil(cache.put(url.href, response.clone()));
    }
    return withTrustedRequestId(response, requestId);
  },
};
