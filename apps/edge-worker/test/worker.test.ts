import { describe, expect, test } from "bun:test";
import worker from "../src/worker";

const env = {
  ORIGIN: "https://kvitbit-test.run.app",
  KVITBIT_EDGE_ORIGIN_SECRET: "test-origin-secret",
  STATIC_CACHE_ENABLED: "false",
};

const events = { waitUntil: (_: Promise<unknown>) => undefined };

describe("@kvitbit/edge-worker", () => {
  test("redirects HTTP requests to HTTPS with 308 and preserves path/query", async () => {
    const response = await worker.fetch(
      new Request("http://kvitbit.com/invoices?p=2"),
      env,
      events,
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://kvitbit.com/invoices?p=2");
  });

  test("rejects requests missing CF-Connecting-IP or origin secret with 503", async () => {
    const missingIp = await worker.fetch(new Request("https://kvitbit.com/health"), env, events);
    expect(missingIp.status).toBe(503);

    const missingSecret = await worker.fetch(
      new Request("https://kvitbit.com/health", {
        headers: { "CF-Connecting-IP": "198.51.100.1" },
      }),
      { ...env, KVITBIT_EDGE_ORIGIN_SECRET: "" },
      events,
    );
    expect(missingSecret.status).toBe(503);
  });
});
