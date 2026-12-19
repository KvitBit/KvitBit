/**
 * Permanent regression test for connect-time IP pinning (design §8, spike §11b): the
 * vetted IP is the one connected to, SNI and `Host` carry the original name, and a
 * hostname that resolves to a denied address (DNS rebinding) is refused.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { defaultPolicy, type EgressPolicy, makeEgress } from "../../src/carddav/egress";
import { outcome, startServer, startSniServer, testPolicy } from "./harness";

const redirect = (to: string, status = 302) =>
  Effect.succeed(new Response(null, { status, headers: { location: to } }));

const { server, seen, port } = startServer((entry) => {
  if (entry.path === "/hop") return redirect(`https://other.test:${port}/end`);
  if (entry.path === "/rebind") return redirect(`https://evil.test:${port}/end`);
  if (entry.path === "/loop") return redirect(`https://carddav.test:${port}/loop`, 307);
  return Effect.succeed(new Response("ok"));
});
afterAll(() => server.stop(true));

const table = {
  "carddav.test": ["127.0.0.1"],
  "other.test": ["127.0.0.1"],
  "wrong.test": ["127.0.0.1"],
  "evil.test": ["10.0.0.7"],
};

const get = (policy: Partial<EgressPolicy>, url: string, authorization: string | null = null) =>
  outcome(
    makeEgress({ ...defaultPolicy("https://app.kvitbit.test"), ...policy }).request({
      method: "GET",
      url,
      headers: {},
      authorization,
    }),
  );

describe("connect-time pinning", () => {
  test("connects to the pinned IP with SNI and Host of the original name", async () => {
    const { policy } = testPolicy({ port, table });
    expect(await get(policy, `https://carddav.test:${port}/plain`)).toBe("success");
    expect(seen.at(-1)?.host).toBe(`carddav.test:${port}`);
  });

  test("a certificate that does not match the SNI name fails as tls", async () => {
    const { policy } = testPolicy({ port, table });
    expect(await get(policy, `https://wrong.test:${port}/plain`)).toStartWith(
      "CarddavUnavailable tls",
    );
  });

  test("a hostname resolving to a denied address (rebinding) is refused before connecting", async () => {
    const before = seen.length;
    const { policy } = testPolicy({ port, table, allowLoopback: false });
    expect(await get(policy, `https://carddav.test:${port}/plain`)).toStartWith("CarddavRefused");
    expect(seen).toHaveLength(before);
  });

  test("a mixed answer with one denied address is refused", async () => {
    const mixed = { "carddav.test": ["127.0.0.1", "169.254.169.254"] };
    const { policy } = testPolicy({ port, table: mixed });
    expect(await get(policy, `https://carddav.test:${port}/plain`)).toStartWith("CarddavRefused");
  });

  test("each redirect hop is re-resolved and a hop to a denied address is refused", async () => {
    const { policy, lookups } = testPolicy({ port, table });
    expect(await get(policy, `https://carddav.test:${port}/rebind`)).toStartWith("CarddavRefused");
    expect(lookups).toEqual(["carddav.test", "evil.test"]);
  });

  test("Authorization is dropped on a cross-origin hop", async () => {
    const { policy } = testPolicy({ port, table });
    expect(await get(policy, `https://carddav.test:${port}/hop`, "Basic dTpw")).toBe("success");
    const [first, second] = seen.slice(-2);
    expect(first?.authorization).toBe("Basic dTpw");
    expect(second?.host).toBe(`other.test:${port}`);
    expect(second?.authorization).toBeNull();
  });

  test("more than three redirects are refused", async () => {
    const { policy } = testPolicy({ port, table });
    expect(await get(policy, `https://carddav.test:${port}/loop`)).toContain("too many redirects");
  });
});

describe("URL guard with the production address policy", () => {
  const { policy } = testPolicy({ port: 443, table: { "carddav.test": ["93.184.216.34"] } });
  const production = { ...policy, isAllowedAddress: defaultPolicy("x").isAllowedAddress };
  test.each([
    ["http://carddav.test/", "only https"],
    ["https://carddav.test:8080/", "port 8080"],
    ["https://u:p@carddav.test/", "credentials"],
    ["https://app.kvitbit.test/", "not allowed"],
    ["https://APP.kvitbit.test./x", "not allowed"],
    ["https://svc-abc.a.run.app/", "not allowed"],
    ["https://127.0.0.1/", "denied address"],
    ["https://[::ffff:169.254.169.254]/", "denied address"],
    ["https://[::1]/", "denied address"],
    ["not a url", "not a URL"],
  ])("%s is refused", async (url, reason) => {
    expect(await get(production, url)).toContain(reason);
  });
});

describe("SNI", () => {
  const sni = startSniServer(["carddav.test"]);
  afterAll(() => sni.server.stop(true));

  test("the pinned connect sends the original name as SNI", async () => {
    const { policy } = testPolicy({ port: sni.port, table });
    expect(await get(policy, `https://carddav.test:${sni.port}/plain`)).toBe("success");
  });
});
