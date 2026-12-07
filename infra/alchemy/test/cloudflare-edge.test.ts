import { afterEach, expect, spyOn, test } from "bun:test";
import * as Str from "effect/String";
import worker from "../src/cloudflare/worker";
import { cloudflareWorkerDomain } from "../src/resources/cloudflare";

const env = {
  ORIGIN: "https://kvitbit-test.run.app",
  KVITBIT_EDGE_ORIGIN_SECRET: "test-origin-secret",
  STATIC_CACHE_ENABLED: "true",
};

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
