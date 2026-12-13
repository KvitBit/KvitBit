import { expect, test } from "bun:test";
import { AUTH_CLIENT_IP_HEADER } from "@kvitbit/adapters/auth";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { clientIp } from "../../src/http/edge/request";
import { json, makeHarness } from "./harness";

const secret = "origin-secret-fixture";
const edge = { provider: "cloudflare", originSecret: Redacted.make(secret) } as const;

const fromHeaders = (headers: Record<string, string>) =>
  HttpServerRequest.fromWeb(new Request("https://kvitbit.test", { headers })).modify({
    peerAddress: Option.some("192.0.2.1"),
  });

test("GCP resolves only the configured forwarding position", () => {
  const config = { edge: { provider: "gcp" }, trustedProxyHops: 2 } as const;
  const resolve = (forwarded: string) =>
    clientIp(fromHeaders({ "x-forwarded-for": forwarded }), config);

  expect(resolve("192.0.2.250, 198.51.100.10, 203.0.113.1")).toBe("198.51.100.10");
  expect(resolve("192.0.2.250, 198.51.100.10, ")).toBe("198.51.100.10");
  expect(resolve("192.0.2.250, , 203.0.113.1")).toBe("192.0.2.1");
  expect(resolve("192.0.2.250")).toBe("192.0.2.1");
  expect(resolve("192.0.2.250, invalid, 203.0.113.1")).toBe("192.0.2.1");
});

test("Cloudflare ignores XFF and accepts a single valid IP only with the origin secret", () => {
  const resolve = (ip: string, originSecret: string) =>
    clientIp(
      fromHeaders({
        "cf-connecting-ip": ip,
        "x-forwarded-for": "192.0.2.250, 198.51.100.10, 203.0.113.1",
        "x-origin-secret": originSecret,
      }),
      { edge, trustedProxyHops: 2 },
    );

  expect(resolve("2001:db8::1", secret)).toBe("2001:db8::1");
  expect(resolve("198.51.100.10", "invalid")).toBe("192.0.2.1");
  expect(resolve("198.51.100.10", "")).toBe("192.0.2.1");
  expect(resolve("198.51.100.10, 203.0.113.1", secret)).toBe("192.0.2.1");
});

test("Cloudflare's global guard runs before the public routes and CORS", async () => {
  const harness = makeHarness({
    config: { edge, corsOrigins: ["https://app.example"] },
    withMcp: true,
  });
  const headers = { "x-origin-secret": secret, "cf-connecting-ip": "198.51.100.10" };
  try {
    expect((await harness.fetch("/healthz")).status).toBe(200);
    expect((await harness.fetch("/ops/liveness")).status).toBe(403);
    const live = await harness.fetch("/ops/liveness", { headers });
    expect(live.status).toBe(200);
    expect(live.headers.get("cache-control")).toBe("no-store");
    expect(await live.json()).toEqual({ status: "ok" });
    expect((await harness.fetch("/readyz")).status).toBe(403);
    expect((await harness.fetch("/api/v1/config", { headers })).status).toBe(200);
    expect((await harness.fetch("/readyz", { headers })).status).toBe(200);
    expect((await harness.fetch("/mcp")).status).toBe(403);
    expect(
      (
        await harness.fetch("/api/auth/get-session", {
          headers: { ...headers, "x-origin-secret": "wrong" },
        })
      ).status,
    ).toBe(403);
    const preflight = await harness.fetch("/api/v1/config", {
      method: "OPTIONS",
      headers: { origin: "https://app.example", "access-control-request-method": "GET" },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("cache-control")).toBe("no-store");
  } finally {
    await harness.dispose();
  }
}, 15_000);

test.each(["gcp", "cloudflare"] as const)(
  "Better Auth rate limits on the resolved %s client IP despite spoofed headers",
  async (provider) => {
    const harness = makeHarness({
      config: { edge: provider === "cloudflare" ? edge : { provider }, trustedProxyHops: 2 },
    });
    const signIn = (client: string, supplied: string) => {
      const body = json({});
      return harness.fetch("/api/auth/sign-in/email", {
        ...body,
        method: "POST",
        headers: {
          ...body.headers,
          "cf-connecting-ip": provider === "cloudflare" ? client : supplied,
          "x-origin-secret": secret,
          "x-forwarded-for": provider === "gcp" ? `${supplied}, ${client}, 203.0.113.1` : supplied,
          [AUTH_CLIENT_IP_HEADER]: supplied,
        },
      });
    };
    try {
      for (let index = 1; index <= 20; index += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: Each request commits its rate-limit unit.
        expect((await signIn("198.51.100.10", `192.0.2.${index}`)).status).toBe(400);
      }
      expect((await signIn("198.51.100.10", "192.0.2.21")).status).toBe(429);
      expect((await signIn("198.51.100.11", "192.0.2.21")).status).toBe(400);
    } finally {
      await harness.dispose();
    }
  },
  15_000,
);
