import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { FeedbackSubmission } from "@kvitbit/api-contract";
import type { SiteRequest, SiteResponse } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { sendFeedback } from "../../src/runtime/feedback/feedback-overlay";
import { fetchSameOriginDataUrl } from "../../src/runtime/feedback/screenshot";
import { testLocalStore } from "../support/local-store";

const encoder = new TextEncoder();

const siteDouble = (reply: (request: SiteRequest) => SiteResponse) => {
  const requests: Array<SiteRequest> = [];
  const layer = testLocalStore({
    site: (request) =>
      Effect.sync(() => {
        requests.push(request);
        return reply(request);
      }),
  });
  return { requests, layer };
};

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const json = (status: number, value: Schema.Json): SiteResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: encoder.encode(Effect.runSync(encodeJson(value))),
});

const submission: FeedbackSubmission = {
  comment: "The total is wrong",
  attachments: [
    {
      screenshot: {
        mimeType: "image/png",
        dataBase64: "iVBORw0KGgo=",
        width: 10,
        height: 10,
        rect: { x: 0, y: 0, width: 10, height: 10 },
      },
    },
  ],
  page: {
    url: "/w/acme/documents",
    locale: "cs",
    theme: "light",
    viewport: { width: 1280, height: 720 },
    dpr: 2,
  },
  diagnostics: [],
};

describe("feedback submission over LocalStore.site", () => {
  test("posts the encoded report as JSON and returns the checked issue", async () => {
    const issue = {
      issueNumber: 7,
      issueUrl: "https://github.com/kvitbit/feedback/issues/7",
      title: "Feedback",
    };
    const { requests, layer } = siteDouble(() => json(201, issue));
    const result = await sendFeedback(submission).pipe(Effect.provide(layer), Effect.runPromise);
    expect(result).toEqual({ number: 7, url: issue.issueUrl, title: "Feedback" });
    expect(requests).toEqual([
      { method: "POST", path: "/api/feedback", body: { _tag: "Json", value: submission } },
    ]);
  });

  test("a non-2xx reply or an issue URL off GitHub fails", async () => {
    const refused = siteDouble(() => json(503, { code: "unavailable" }));
    const refusedExit = await sendFeedback(submission).pipe(
      Effect.provide(refused.layer),
      Effect.runPromiseExit,
    );
    expect(refusedExit._tag).toBe("Failure");

    const spoofed = siteDouble(() =>
      json(201, { issueNumber: 7, issueUrl: "https://example.com/a/b/issues/7", title: "x" }),
    );
    const spoofedExit = await sendFeedback(submission).pipe(
      Effect.provide(spoofed.layer),
      Effect.runPromiseExit,
    );
    expect(spoofedExit._tag).toBe("Failure");
  });
});

describe("screenshot asset inlining over LocalStore.site", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  beforeEach(() => {
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: new URL("https://app.kvitbit.test/w/acme"),
    });
  });
  afterEach(() => {
    if (previous === undefined) Reflect.deleteProperty(globalThis, "location");
    else Object.defineProperty(globalThis, "location", previous);
  });

  const base = "https://app.kvitbit.test/w/acme";

  test("fetches a same-origin asset by path and inlines it as a data URL", async () => {
    const { requests, layer } = siteDouble(() => ({
      status: 200,
      headers: { "content-type": "image/svg+xml; charset=utf-8" },
      body: encoder.encode("<svg/>"),
    }));
    const dataUrl = await fetchSameOriginDataUrl("/assets/logo-1.svg?v=2", base).pipe(
      Effect.provide(layer),
      Effect.runPromise,
    );
    expect(dataUrl).toBe(`data:image/svg+xml;base64,${btoa("<svg/>")}`);
    expect(requests).toEqual([{ method: "GET", path: "/assets/logo-1.svg?v=2" }]);
  });

  test("never requests cross-origin or data URLs, and skips failed or empty replies", async () => {
    const failing = siteDouble(() => ({ status: 404, headers: {}, body: new Uint8Array() }));
    const run = (raw: string) =>
      fetchSameOriginDataUrl(raw, base).pipe(Effect.provide(failing.layer), Effect.runPromise);
    expect(await run("https://cdn.example.com/logo.svg")).toBeUndefined();
    expect(await run("data:image/png;base64,AAAA")).toBeUndefined();
    expect(failing.requests).toEqual([]);
    expect(await run("/assets/missing-3.svg")).toBeUndefined();
    expect(failing.requests).toEqual([{ method: "GET", path: "/assets/missing-3.svg" }]);

    const empty = siteDouble(() => ({ status: 200, headers: {}, body: new Uint8Array() }));
    const emptyUrl = await fetchSameOriginDataUrl("/assets/empty-4.svg", base).pipe(
      Effect.provide(empty.layer),
      Effect.runPromise,
    );
    expect(emptyUrl).toBeUndefined();
  });
});
