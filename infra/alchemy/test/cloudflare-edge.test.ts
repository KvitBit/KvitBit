import { afterEach, expect, spyOn, test } from "bun:test";
import * as Str from "effect/String";
import worker from "../src/cloudflare/worker";
import { cloudflareWorkerDomain } from "../src/resources/cloudflare";

const env = {
  ORIGIN: "https://kvitbit-test.run.app",
  KVITBIT_EDGE_ORIGIN_SECRET: "test-origin-secret",
  STATIC_CACHE_ENABLED: "true",
};

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const events = { waitUntil: (_: Promise<unknown>) => undefined };

const incoming = (path: string, init?: RequestInit) =>
  new Request(`https://kvitbit.com${path}`, {
    ...init,
    headers: {
      "CF-Connecting-IP": "198.51.100.20",
      "X-Forwarded-For": "203.0.113.15",
      "X-Forwarded-Host": "invalid.test",
      "X-Origin-Secret": "spoofed",
    },
  });

afterEach(() => {
  Reflect.deleteProperty(globalThis, "caches");
});

test("uses Cloudflare custom domains for apex and www with free canonical redirects", () => {
  expect(
    cloudflareWorkerDomain({
      canonicalHost: "kvitbit.com",
      domains: ["kvitbit.com", "www.kvitbit.com", "kvitbit.cz", "www.kvitbit.cz"],
    }),
  ).toEqual({
    name: "kvitbit.com",
    redirects: ["www.kvitbit.com", "kvitbit.cz", "www.kvitbit.cz"],
  });
});

test("streams a WebDAV request with authoritative headers and preserves origin redirects", async () => {
  const fakeFetch = Object.assign(
    async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      expect(url).toBe("https://kvitbit-test.run.app/dav/document?view=1");
      expect(init?.method).toBe("PROPFIND");
      expect(init?.redirect).toBe("manual");
      expect(await new Response(init?.body).text()).toBe("<propfind />");
      const headers = new Headers(init?.headers);
      expect(headers.get("CF-Connecting-IP")).toBe("198.51.100.20");
      expect(headers.get("X-Forwarded-For")).toBe("198.51.100.20");
      expect(headers.get("X-Origin-Secret")).toBe("test-origin-secret");
      expect(headers.get("X-Forwarded-Host")).toBe("kvitbit.com");
      expect(headers.get("X-Forwarded-Proto")).toBe("https");
      return Response.redirect("https://elsewhere.test", 307);
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const mock = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
  try {
    const response = await worker.fetch(
      incoming("/dav/document?view=1", {
        method: "PROPFIND",
        body: "<propfind />",
      }),
      env,
      events,
    );
    expect(response.status).toBe(307);
    expect(response.headers.get("Location")).toBe("https://elsewhere.test/");
    expect(mock).toHaveBeenCalledTimes(1);
  } finally {
    mock.mockRestore();
  }
});

test("redirects HTTP to HTTPS while preserving path and query", async () => {
  const response = await worker.fetch(new Request("http://kvitbit.com/example?a=1"), env, events);
  expect(response.status).toBe(308);
  expect(response.headers.get("location")).toBe("https://kvitbit.com/example?a=1");
});

test("caches public static responses with origin freshness and bypasses no-store", async () => {
  const cached = new Map<string, Response>();
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: {
      open: () =>
        Promise.resolve({
          match: (key: string) => Promise.resolve(cached.get(key)?.clone()),
          put: (key: string, response: Response) => {
            cached.set(key, response);
            return Promise.resolve();
          },
        }),
    },
  });
  const fakeFetch = Object.assign(
    (url: Parameters<typeof fetch>[0]) =>
      Promise.resolve(
        Str.endsWith("private.js")(String(url))
          ? new Response("private", { headers: { "Cache-Control": "private, no-store" } })
          : new Response("public", {
              headers: { "Cache-Control": "public, max-age=300" },
            }),
      ),
    { preconnect: globalThis.fetch.preconnect },
  );
  const mock = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
  try {
    const request = incoming("/assets/chunk.js");
    expect(await (await worker.fetch(request, env, events)).text()).toBe("public");
    expect(await (await worker.fetch(request, env, events)).text()).toBe("public");
    expect(mock).toHaveBeenCalledTimes(1);
    const privateRequest = incoming("/assets/private.js");
    await worker.fetch(privateRequest, env, events);
    await worker.fetch(privateRequest, env, events);
    expect(mock).toHaveBeenCalledTimes(3);
  } finally {
    mock.mockRestore();
  }
});

test("strips untrusted client correlation and trace headers and mints distinct trusted request IDs", async () => {
  const isdocUuid = "0195a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  const isdocCompact = "0195a1b2c3d47e5f8a9b0c1d2e3f4a5b";
  const forwardedHeaders: Array<Headers> = [];
  const fakeFetch = Object.assign(
    (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const headers = new Headers(init?.headers);
      forwardedHeaders.push(headers);
      return Promise.resolve(
        new Response("ok", {
          status: 200,
          headers: { "X-Request-Id": headers.get("X-Request-Id") ?? "" },
        }),
      );
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const mock = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
  try {
    const poisonedInit = () =>
      new Request("https://kvitbit.com/api/v1/workspaces/ws/imports/execute", {
        method: "POST",
        headers: {
          "CF-Connecting-IP": "198.51.100.20",
          "X-Request-Id": isdocUuid,
          "X-Correlation-Id": isdocUuid,
          "X-Cloud-Trace-Context": `${isdocCompact}/74;o=1`,
          traceparent: `00-${isdocCompact}-000000000000004a-01`,
          tracestate: `kv=${isdocUuid}`,
          baggage: `import=${isdocUuid}`,
          b3: `${isdocCompact}-000000000000004a-1`,
          "X-B3-TraceId": isdocCompact,
          "X-B3-SpanId": "000000000000004a",
          "X-B3-ParentSpanId": "000000000000004a",
          "X-B3-Sampled": "1",
          "X-B3-Flags": "1",
        },
      });

    const first = await worker.fetch(poisonedInit(), env, events);
    const second = await worker.fetch(poisonedInit(), env, events);

    const firstId = first.headers.get("X-Request-Id");
    const secondId = second.headers.get("X-Request-Id");
    expect(firstId).toMatch(uuidV4);
    expect(secondId).toMatch(uuidV4);
    expect(firstId).not.toBe(isdocUuid);
    expect(secondId).not.toBe(isdocUuid);
    expect(firstId).not.toBe(secondId);

    expect(forwardedHeaders).toHaveLength(2);
    for (const headers of forwardedHeaders) {
      for (const stripped of [
        "x-correlation-id",
        "x-cloud-trace-context",
        "traceparent",
        "tracestate",
        "baggage",
        "b3",
        "x-b3-traceid",
        "x-b3-spanid",
        "x-b3-parentspanid",
        "x-b3-sampled",
        "x-b3-flags",
      ]) {
        expect(headers.get(stripped)).toBeNull();
      }
      expect(headers.get("x-request-id")).not.toBe(isdocUuid);
      expect(headers.get("x-request-id")).toMatch(uuidV4);
    }

    // Pre-admission rejections at the Worker also return a fresh trusted X-Request-Id.
    const rejected = await worker.fetch(
      new Request("https://kvitbit.com/api/v1/workspaces", {
        headers: { "X-Request-Id": isdocUuid },
      }),
      env,
      events,
    );
    expect(rejected.status).toBe(503);
    expect(rejected.headers.get("x-request-id")).toMatch(uuidV4);
    expect(rejected.headers.get("x-request-id")).not.toBe(isdocUuid);

    const redirected = await worker.fetch(
      new Request("http://kvitbit.com/example?a=1", {
        headers: { "X-Request-Id": isdocUuid },
      }),
      env,
      events,
    );
    expect(redirected.status).toBe(308);
    expect(redirected.headers.get("x-request-id")).toMatch(uuidV4);
    expect(redirected.headers.get("x-request-id")).not.toBe(isdocUuid);
  } finally {
    mock.mockRestore();
  }
});
