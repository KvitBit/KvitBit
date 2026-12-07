import { expect, test } from "bun:test";
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import { DeprecationHeaders, deprecateEndpoint, EndpointDeprecation } from "@kvitbit/api-contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Layer from "effect/Layer";
import { addDeprecationHeaders, DeprecationHeadersLive } from "../../src/http/edge/deprecation";

const deprecatedAt = "2027-01-01T00:00:00Z";
const sunsetAt = "2027-04-01T00:00:00Z";
const notice = "https://example.test/migrate";
const priorLink = '</current>; rel="successor-version"';
const sunsetLink = `<${notice}>; rel="sunset"`;
const retirement = deprecateEndpoint({ deprecatedAt, sunset: { at: sunsetAt, notice } });

test("formats a deprecation date without inventing a sunset", () => {
  const annotations = deprecateEndpoint({ deprecatedAt });
  const response = HttpServerResponse.empty({ headers: { link: priorLink } }).pipe(
    addDeprecationHeaders(Context.get(annotations, EndpointDeprecation)),
  );
  expect(response.headers["deprecation"]).toBe("@1798761600");
  expect(response.headers["sunset"]).toBeUndefined();
  expect(response.headers["link"]).toBe(priorLink);
});

test("rejects malformed retirement schedules at definition time", () => {
  expect(() => deprecateEndpoint({ deprecatedAt: "invalid" })).toThrow();
  expect(() =>
    deprecateEndpoint({ deprecatedAt, sunset: { at: "2026-01-01T00:00:00Z", notice } }),
  ).toThrow();
  expect(() =>
    deprecateEndpoint({ deprecatedAt, sunset: { at: sunsetAt, notice: "file:///guide" } }),
  ).toThrow();
});

test("validates the calendar day in both timestamps", () => {
  const impossible = "2027-02-29T00:00:00Z";
  const leapDay = "2028-02-29T00:00:00Z";
  expect(() => deprecateEndpoint({ deprecatedAt: impossible })).toThrow();
  expect(() => deprecateEndpoint({ deprecatedAt, sunset: { at: impossible, notice } })).toThrow();
  expect(() =>
    deprecateEndpoint({ deprecatedAt: leapDay, sunset: { at: leapDay, notice } }),
  ).not.toThrow();
});

test("enforces the HTTP-date minimum year for sunset", () => {
  const before = "1899-12-31T23:59:59Z";
  const first = "1900-01-01T00:00:00Z";
  expect(() =>
    deprecateEndpoint({ deprecatedAt: before, sunset: { at: before, notice } }),
  ).toThrow();
  const annotations = deprecateEndpoint({ deprecatedAt: before, sunset: { at: first, notice } });
  const response = HttpServerResponse.empty().pipe(
    addDeprecationHeaders(Context.get(annotations, EndpointDeprecation)),
  );
  expect(response.headers["sunset"]).toBe("Mon, 01 Jan 1900 00:00:00 GMT");
});

class RejectAuthentication extends HttpApiMiddleware.Service<RejectAuthentication>()(
  "test/RejectAuthentication",
  { error: HttpApiError.Unauthorized },
) {}

const group = HttpApiGroup.make("fixture").add(
  HttpApiEndpoint.get("retiring", "/retiring").annotateMerge(retirement),
  HttpApiEndpoint.get("unavailable", "/unavailable", {
    error: HttpApiError.NotFound,
  }).annotateMerge(retirement),
  HttpApiEndpoint.get("protected", "/protected")
    .middleware(RejectAuthentication)
    .annotateMerge(retirement),
  HttpApiEndpoint.get("current", "/current"),
);
const api = HttpApi.make("fixture").add(group).middleware(DeprecationHeaders);
const handlers = HttpApiBuilder.group(api, "fixture", (builder) =>
  builder
    .handleRaw("retiring", () =>
      Effect.succeed(HttpServerResponse.empty({ headers: { link: priorLink } })),
    )
    .handle("unavailable", () => Effect.fail(HttpApiError.NotFound.make()))
    .handle("protected", () => Effect.die("authentication should reject before the handler"))
    .handle("current", () => Effect.void),
);

test("annotated HttpApi operations advertise sunset on successful and error responses", async () => {
  const app = HttpRouter.toWebHandler(
    HttpApiBuilder.layer(api).pipe(
      Layer.provide(handlers),
      Layer.provide([
        DeprecationHeadersLive,
        BunHttpServer.layerHttpServices,
        Layer.succeed(RejectAuthentication, () => Effect.fail(HttpApiError.Unauthorized.make())),
      ]),
    ),
    { disableLogger: true },
  );
  const request = (path: string) => app.handler(new Request(`https://example.test${path}`));
  try {
    const success = await request("/retiring");
    const unavailable = await request("/unavailable");
    const unauthorized = await request("/protected");
    expect(success.status).toBe(204);
    expect(unavailable.status).toBe(404);
    expect(unauthorized.status).toBe(401);
    for (const response of [success, unavailable, unauthorized]) {
      expect(response.headers.get("Deprecation")).toBe("@1798761600");
      expect(response.headers.get("Sunset")).toBe("Thu, 01 Apr 2027 00:00:00 GMT");
    }
    expect(success.headers.get("Link")).toBe(`${priorLink}, ${sunsetLink}`);
    expect(unavailable.headers.get("Link")).toBe(sunsetLink);
    expect(unauthorized.headers.get("Link")).toBe(sunsetLink);
    const current = await request("/current");
    expect(current.status).toBe(204);
    for (const name of ["Deprecation", "Sunset", "Link"]) {
      expect(current.headers.has(name)).toBe(false);
    }
    expect(OpenApi.fromApi(api).paths).toMatchObject({
      "/retiring": { get: { deprecated: true } },
    });
  } finally {
    await app.dispose();
  }
});
