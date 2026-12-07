import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { FeedbackSubmission } from "@kvitbit/api-contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { makeFeedbackConfig } from "../../src/http/feedback/access";
import { createFeedbackIssue } from "../../src/http/feedback/issue";
import { captureAnalytics } from "../analytics-fixture";
import { json, makeHarness, ORIGIN } from "./harness";

const decodeResponse = Schema.decodeUnknownResult(
  Schema.Struct({ user: Schema.Struct({ id: Schema.String }) }),
);

const ownerEmail = "owner@example.cz";
const secondOwnerEmail = "second-owner@example.cz";
const token = `ghs_12345_${EffectString.repeat(36)("a")}.${EffectString.repeat(200)("b-")}.${EffectString.repeat(43)("c_")}`;
const configured = makeFeedbackConfig(
  Redacted.make(token),
  "example/kvitbit",
  `${ownerEmail},${secondOwnerEmail}`,
);
const uploadedUrl =
  "https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555";
const requestOf = (...[input, init]: Parameters<typeof fetch>) =>
  input instanceof Request ? new Request(input, init) : new Request(String(input), init);
// Answers the repository lookup and screenshot uploads, and delegates issue creation.
const routeGitHub =
  (issue: () => Response | Promise<Response>) =>
  async (...args: Parameters<typeof fetch>) => {
    const request = requestOf(...args);
    if (request.url === "https://api.github.com/repos/example/kvitbit") {
      return Response.json({ id: 987654 }, { status: 200 });
    }
    if (EffectString.startsWith("https://uploads.github.com/")(request.url)) {
      return Response.json({ url: uploadedUrl }, { status: 201 });
    }
    return await issue();
  };
const issueResponse = routeGitHub(() => Response.json({ number: 42 }, { status: 201 }));
const upstream = mock(issueResponse);
const analytics = captureAnalytics();
const app = makeHarness({
  analytics: analytics.layer,
  config: { feedback: configured },
  feedbackFetch: Object.assign(upstream, { preconnect: () => undefined }),
});
const password = "A test password for Better Auth";

const authPost = (path: string, fields: { name?: string; email: string; password: string }) =>
  app.fetch(`/api/auth/${path}`, {
    ...json(fields),
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
  });

const setVerified = (email: string, verified: boolean) =>
  app.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`update auth."user" set email_verified = ${verified} where email = ${email}`;
    }),
  );

const sessionFor = async (email: string) => {
  const signup = await authPost("sign-up/email", { name: email, email, password });
  if (signup.status !== 200) throw new Error(`Better Auth signup returned ${signup.status}`);
  const { user } = decodeResponse(await signup.json()).pipe(Result.getOrThrow);
  await setVerified(email, true);
  const signin = await authPost("sign-in/email", { email, password });
  if (signin.status !== 200) throw new Error(`Better Auth signin returned ${signin.status}`);
  const [cookie] = EffectString.split(
    Option.getOrElse(
      EffectArray.findFirst(
        signin.headers.getSetCookie(),
        EffectString.startsWith("__Secure-kvitbit.session_token="),
      ),
      () => "",
    ),
    ";",
  );
  const bearer = signin.headers.get("set-auth-token");
  if (cookie === "" || bearer === null || bearer === "") {
    throw new Error("Better Auth did not return session credentials");
  }
  return { cookie, authorization: `Bearer ${bearer}`, userId: user.id };
};

const element = {
  tag: "button",
  accessibleName: "Send",
  role: "button",
  rect: { x: 3.5, y: 4, width: 119, height: 24 },
  text: "Send",
  styles: {
    display: "block",
    position: "static",
    color: "rgb(0, 0, 0)",
    backgroundColor: "rgb(255, 255, 255)",
    fontSize: "14px",
    fontWeight: "400",
  },
};

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]);
const webpBytes = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const pngScreenshot = {
  mimeType: "image/png" as const,
  dataBase64: Buffer.from(pngBytes).toString("base64"),
  width: 320,
  height: 180,
  rect: { x: 24, y: 48, width: 160, height: 90 },
};
const webpScreenshot = {
  mimeType: "image/webp" as const,
  dataBase64: Buffer.from(webpBytes).toString("base64"),
  width: 240,
  height: 120,
  rect: { x: 10, y: 20, width: 120, height: 60 },
};

const diagnostic = { kind: "warn", timestamp: 1_700_000_000_000 };

const feedbackUrl = new URL("/w/alfa", ORIGIN);
feedbackUrl.username = "account";
feedbackUrl.password = "url-password";
feedbackUrl.searchParams.set("token", "query-token");
feedbackUrl.hash = "secret-fragment";

const feedback = {
  comment: "The button wraps\n```\n[@someone](https://untrusted.test)",
  attachments: [{ screenshot: pngScreenshot, element }],
  page: {
    url: feedbackUrl.href,
    locale: "en",
    theme: "dark",
    viewport: { width: 1024, height: 768 },
    dpr: 1.25,
  },
  diagnostics: [diagnostic],
};

const getSession = (headers?: RequestInit["headers"]) =>
  app.fetch("/api/auth/get-session", headers === undefined ? {} : { headers });

const submit = (headers?: RequestInit["headers"], body: Schema.Json = feedback) => {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  return app.fetch("/api/feedback", {
    ...json(body),
    method: "POST",
    headers: requestHeaders,
  });
};

let owner: Awaited<ReturnType<typeof sessionFor>>;
let other: typeof owner;

beforeAll(async () => {
  owner = await sessionFor(ownerEmail);
  other = await sessionFor("other@example.cz");
}, 20_000);

beforeEach(async () => {
  await app.run(TestClock.adjust("1 minute"));
  upstream.mockReset().mockImplementation(issueResponse);
  analytics.capture.mockClear();
});

afterAll(async () => app.dispose());

const ownerHeaders = () => ({ origin: ORIGIN, cookie: owner.cookie });

test("only a cookie session for a verified owner advertises and can submit feedback", async () => {
  expect(await (await getSession()).json()).toBeNull();
  const ownerSession = await getSession({ cookie: owner.cookie });
  expect(ownerSession.headers.get("cache-control")).toBe("no-store");
  expect(await ownerSession.json()).toMatchObject({
    feedbackEnabled: true,
    user: { email: ownerEmail },
  });
  expect(await (await getSession({ authorization: owner.authorization })).json()).toMatchObject({
    feedbackEnabled: false,
    user: { email: ownerEmail },
  });
  expect(await (await getSession({ cookie: other.cookie })).json()).toMatchObject({
    feedbackEnabled: false,
  });
  expect((await submit({ origin: ORIGIN })).status).toBe(403);
  expect((await submit({ origin: ORIGIN, cookie: other.cookie })).status).toBe(403);
  expect((await submit({ origin: ORIGIN, authorization: owner.authorization })).status).toBe(403);

  await setVerified(ownerEmail, false);
  try {
    expect(await (await getSession({ cookie: owner.cookie })).json()).toMatchObject({
      feedbackEnabled: false,
    });
    expect((await submit({ origin: ORIGIN, cookie: owner.cookie })).status).toBe(403);
  } finally {
    await setVerified(ownerEmail, true);
  }
  expect(upstream).not.toHaveBeenCalled();
});

test("trusted Origin and strict bounded JSON are required before contacting GitHub", async () => {
  const rejectedOrigins = await Array.fromAsync(
    ["https://other.test", `${ORIGIN}/path`, "null", `${ORIGIN}, ${ORIGIN}`],
    async (origin) => (await submit({ ...ownerHeaders(), origin })).status,
  );
  expect(rejectedOrigins).toEqual([403, 403, 403, 403]);
  expect((await submit({ cookie: owner.cookie, referer: `${ORIGIN}/app/` })).status).toBe(403);

  const invalidBodies = [
    { ...feedback, comment: " " },
    { ...feedback, attachments: [] },
    { ...feedback, attachments: [{ element }] },
    {
      ...feedback,
      attachments: [{ screenshot: pngScreenshot, element: { ...element, selector: "main" } }],
    },
    { ...feedback, comment: EffectString.repeat(2_001)("a") },
    {
      ...feedback,
      attachments: [
        {
          screenshot: pngScreenshot,
          element: {
            ...element,
            styles: { ...element.styles, fontSize: EffectString.repeat(101)("a") },
          },
        },
      ],
    },
    { ...feedback, diagnostics: [{ ...diagnostic, message: "private console text" }] },
    { ...feedback, diagnostics: Array.from({ length: 21 }, () => diagnostic) },
    { ...feedback, page: { ...feedback.page, dpr: -1 } },
    { ...feedback, page: { ...feedback.page, url: "javascript:alert(1)" } },
    { ...feedback, page: { ...feedback.page, url: "https://other.test/w/alfa" } },
    {
      ...feedback,
      attachments: [
        { screenshot: pngScreenshot },
        {
          screenshot: { ...pngScreenshot, dataBase64: Buffer.from("not a png").toString("base64") },
        },
      ],
    },
    {
      ...feedback,
      attachments: [{ screenshot: { ...pngScreenshot, dataBase64: "%%%invalid%%%" } }],
    },
    {
      ...feedback,
      attachments: [{ screenshot: { ...pngScreenshot, width: 0 } }],
    },
  ];
  const invalidStatuses = await Array.fromAsync(
    invalidBodies,
    async (invalid) => (await submit(ownerHeaders(), invalid)).status,
  );
  expect(invalidStatuses).toEqual(EffectArray.map(invalidBodies, () => 400));

  const raw = (body: RequestInit["body"], headers: Record<string, string> = {}) =>
    app.fetch("/api/feedback", {
      method: "POST",
      headers: { ...ownerHeaders(), "content-type": "application/json", ...headers },
      body,
    });
  expect((await raw("{bad json")).status).toBe(400);
  expect((await raw(json(feedback).body, { "content-type": "text/plain" })).status).toBe(400);
  expect((await raw("{}", { "content-length": String(32 * 1024 * 1024 + 1) })).status).toBe(413);
  expect((await raw(`"${EffectString.repeat(32 * 1024 * 1024)("a")}"`)).status).toBe(413);
  expect(upstream).not.toHaveBeenCalled();
});

const IssuePayload = Schema.Struct({
  title: Schema.String,
  labels: Schema.Array(Schema.String),
  body: Schema.String,
});
const issueFields = Schema.decodeUnknownEffect(IssuePayload);
const issueFieldsFromJson = Schema.decodeEffect(Schema.fromJsonString(IssuePayload));
const leakedUrlParts = /url-password|query-token|secret-fragment/;
const leakedPageParts = /private-(url|query|id|name|text)/;
const leakedLinks = /v1\.|private-query|private-invite/;

const upstreamRequest = () => {
  const call = upstream.mock.calls.at(-1);
  if (call === undefined) throw new Error("GitHub transport was not called");
  return requestOf(...call);
};

test("submits one labeled issue with structured Markdown and no active user-supplied markup", async () => {
  const response = await submit(ownerHeaders());
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    issueNumber: 42,
    issueUrl: "https://github.com/example/kvitbit/issues/42",
    title: "Feedback: The button wraps",
  });
  expect(upstream).toHaveBeenCalledTimes(3);
  expect(analytics.capture.mock.calls).toEqual([
    [
      {
        event: "feedback_submitted",
        distinctId: owner.userId,
        properties: { hasPin: true, hasScreenshot: false },
      },
    ],
  ]);
  const outbound = upstreamRequest();
  expect(outbound.url).toBe("https://api.github.com/repos/example/kvitbit/issues");
  expect(outbound.method).toBe("POST");
  expect(outbound.redirect).toBe("error");
  expect(outbound.headers.get("authorization")).toBe(`Bearer ${token}`);
  expect(outbound.headers.get("accept")).toBe("application/vnd.github+json");
  expect(outbound.headers.get("x-github-api-version")).toBe("2022-11-28");
  const issue = issueFields(await outbound.json()).pipe(Effect.runSync);
  expect(issue.labels).toEqual(["visual-feedback"]);
  expect(issue.body).toContain(
    "~~~text\nThe button wraps\n```\n[@someone](https://untrusted.test)\n~~~",
  );
  expect(issue.body).toContain(`URL: "${ORIGIN}/w/alfa"`);
  expect(issue.body).not.toContain("Selector");
  expect(issue.body).not.toContain("DOM path");
  expect(issue.body).toContain("### 1. Element");
  expect(issue.body).toContain(`![Element 1 screenshot](${uploadedUrl})`);
  expect(issue.body).toContain('Accessible name: "Send"');
  expect(issue.body).toContain("Rect: x=3.5, y=4, width=119, height=24");
  expect(issue.body).toContain('Font size: "14px"');
  expect(issue.body).toContain("- warn at 2023-11-14T22:13:20.000Z");
  expect(issue.body).not.toMatch(leakedUrlParts);
});

test("uploads every attachment to GitHub and embeds each in the issue", async () => {
  const seenRequests: Array<{
    readonly method: string;
    readonly url: string;
    readonly contentType: string | null;
    readonly authorization: string | null;
    readonly body: Uint8Array;
  }> = [];
  const route = routeGitHub(() => Response.json({ number: 77 }, { status: 201 }));
  upstream.mockImplementation(async (...args) => {
    const request = requestOf(...args);
    seenRequests.push({
      method: request.method,
      url: request.url,
      contentType: request.headers.get("content-type"),
      authorization: request.headers.get("authorization"),
      body: new Uint8Array(await request.clone().arrayBuffer()),
    });
    return route(request);
  });

  const response = await submit(ownerHeaders(), {
    ...feedback,
    attachments: [{ screenshot: pngScreenshot }, { screenshot: webpScreenshot, element }],
  });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    issueNumber: 77,
    issueUrl: "https://github.com/example/kvitbit/issues/77",
    title: "Feedback: The button wraps",
  });
  expect(analytics.capture.mock.calls).toEqual([
    [
      {
        event: "feedback_submitted",
        distinctId: owner.userId,
        properties: { hasPin: true, hasScreenshot: true },
      },
    ],
  ]);

  expect(seenRequests).toHaveLength(4);
  const [repoReq, pngReq, webpReq, issueReq] = seenRequests;
  expect(repoReq?.method).toBe("GET");
  expect(repoReq?.authorization).toBe(`Bearer ${token}`);
  expect(repoReq?.url).toBe("https://api.github.com/repos/example/kvitbit");
  expect(pngReq?.method).toBe("POST");
  expect(pngReq?.url).toBe(
    "https://uploads.github.com/user-attachments/assets?name=feedback-screenshot.png&content_type=image%2Fpng&repository_id=987654",
  );
  expect(pngReq?.contentType).toBe("application/octet-stream");
  expect(pngReq?.authorization).toBe(`Bearer ${token}`);
  expect(pngReq?.body).toEqual(pngBytes);
  expect(webpReq?.url).toBe(
    "https://uploads.github.com/user-attachments/assets?name=feedback-screenshot.webp&content_type=image%2Fwebp&repository_id=987654",
  );
  expect(webpReq?.body).toEqual(webpBytes);

  const issue = issueFieldsFromJson(new TextDecoder().decode(issueReq?.body)).pipe(Effect.runSync);
  expect(issue.body).toContain("## Attachments");
  expect(issue.body).toContain(`### 1. Area\n\n![Area 1 screenshot](${uploadedUrl})`);
  expect(issue.body).toContain("Area: x=24, y=48, width=160, height=90");
  expect(issue.body).toContain("Image: 320 × 180 px");
  expect(issue.body).toContain(`### 2. Element\n\n![Element 2 screenshot](${uploadedUrl})`);
  expect(issue.body).toContain("Image: 240 × 120 px");
});

test("aborts issue creation when a screenshot upload fails or returns an unexpected URL", async () => {
  upstream
    .mockResolvedValueOnce(Response.json({ id: 555 }, { status: 200 }))
    .mockResolvedValueOnce(
      Response.json({ url: "https://untrusted.test/evil.png" }, { status: 201 }),
    );
  const badUrl = await submit(ownerHeaders());
  expect(badUrl.status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(2);

  upstream.mockReset();
  upstream
    .mockResolvedValueOnce(Response.json({ id: 555 }, { status: 200 }))
    .mockResolvedValueOnce(Response.json({ message: "Not Found" }, { status: 404 }));
  const uploadDenied = await submit(ownerHeaders());
  expect(uploadDenied.status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(2);
});

const encodedSlash = encodeURIComponent("/");
const twiceEncodedSlash = encodeURIComponent(encodedSlash);

test.each([
  "/i/private-url",
  "/s/private-url",
  "/invite/private-url",
  "/auth/verify/private-url",
  "/consent/private-url",
  "/oauth/consent/private-url",
  "/reset-password/private-url",
  "/api/v1/share/private-url",
  "/api/auth/magic-link/%76erify/private-url",
  `/app/%61uth${encodedSlash}callback${encodedSlash}private-url`,
  `/x/%252e%252e/app/%2569${twiceEncodedSlash}private-url`,
  "/app/w/alfa/settings/api%4Beys",
  "/w/alfa/settings/api-keys",
  "/[redacted]",
])("redacts the sensitive route %s and its automatic text", async (path) => {
  const response = await submit(ownerHeaders(), {
    ...feedback,
    page: { ...feedback.page, url: `${ORIGIN}${path}?token=private-query` },
    attachments: [
      {
        screenshot: pngScreenshot,
        element: { ...element, accessibleName: "private-name", text: "private-text" },
      },
    ],
  });
  expect(response.status).toBe(201);
  const issue = issueFields(await upstreamRequest().json()).pipe(Effect.runSync);
  expect(issue.body).toContain(`URL: "${ORIGIN}/[redacted]"`);
  expect(issue.body).toContain('Accessible name: ""');
  expect(issue.body).not.toMatch(leakedPageParts);
});

test("removes workspace API keys from titles, comments and fields outside sensitive pages", async () => {
  const fixtureId = "00000000-0000-0000-0000-000000000000";
  const keyPrefix = `kvb_${fixtureId}`;
  const fakeKeyMaterial = "fake_test_secret_that_must_never_be_sent_123";
  const key = `${keyPrefix}_${fakeKeyMaterial}`;
  const response = await submit(ownerHeaders(), {
    ...feedback,
    comment: `Please check ${key}`,
    attachments: [
      { screenshot: pngScreenshot, element: { ...element, text: `Displayed ${keyPrefix}` } },
    ],
  });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ title: "Feedback: Please check redacted" });
  const issue = issueFields(await upstreamRequest().json()).pipe(Effect.runSync);
  expect(issue.body).toContain("Please check [redacted]");
  expect(issue.body).toContain(`Text: "Displayed ${keyPrefix}"`);
  expect(issue.body).not.toContain(`${keyPrefix}_`);
});

test("removes embedded token-bearing links from the outgoing issue on an ordinary page", async () => {
  const shareUrl = `${ORIGIN}/i/v1.comment-secret?download=private-query`;
  const encoded = `${ORIGIN}/app/%2569%252Fv1.encoded-secret`;
  const encodedUrl = encodeURIComponent(`${ORIGIN}/i/v1.encoded-absolute-secret`);
  const relative = "/s/v1.relative-secret/pdf";
  const response = await submit(ownerHeaders(), {
    ...feedback,
    comment: `Check (${shareUrl})\nEncoded: ${encodedUrl}\nInvite: /invite/private-invite`,
    attachments: [
      {
        screenshot: pngScreenshot,
        element: { ...element, text: `Copied ${encoded}`, accessibleName: relative },
      },
    ],
    page: { ...feedback.page, theme: "/api/v1/share/v1.theme-secret/logo" },
  });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ title: "Feedback: Check redacted" });
  const issue = issueFields(await upstreamRequest().json()).pipe(Effect.runSync);
  expect(issue.title).toBe("Feedback: Check redacted");
  expect(issue.body).toContain("Check ([redacted])");
  expect(issue.body).toContain("Encoded: [redacted]");
  expect(issue.body).toContain("Invite: [redacted]");
  expect(issue.body).toContain('Text: "Copied [redacted]"');
  expect(issue.body).toContain('Accessible name: "[redacted]"');
  expect(issue.body).toContain('Theme: "[redacted]"');
  expect(issue.body).toContain(`URL: "${ORIGIN}/w/alfa"`);
  expect(issue.body).not.toMatch(leakedLinks);
});

test("rate limits validated submissions per verified user before calling GitHub", async () => {
  const secondOwner = await sessionFor(secondOwnerEmail);
  expect((await submit(ownerHeaders(), { ...feedback, comment: " " })).status).toBe(400);
  const statuses = await Array.fromAsync(
    { length: 12 },
    async () => (await submit(ownerHeaders())).status,
  );
  expect(statuses).toEqual(Array.from({ length: 12 }, () => 201));
  const denied = await submit(ownerHeaders());
  expect(denied.status).toBe(429);
  expect(denied.headers.get("retry-after")).toBe("60");
  expect(upstream).toHaveBeenCalledTimes(36);
  expect((await submit({ origin: ORIGIN, cookie: secondOwner.cookie })).status).toBe(201);
  await app.run(TestClock.adjust("1 minute"));
  expect((await submit(ownerHeaders())).status).toBe(201);
  expect(upstream).toHaveBeenCalledTimes(42);
});

test.each([201, 503])("feedback stops after repository lookup returns %i", async (status) => {
  upstream.mockResolvedValue(Response.json({ id: 987654 }, { status }));

  const response = await submit(ownerHeaders());
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    _tag: "BadGateway",
    code: "BadGateway",
    message: expect.any(String),
  });
  expect(upstream).toHaveBeenCalledTimes(1);
  const lookup = upstreamRequest();
  expect(lookup.method).toBe("GET");
  expect(lookup.url).toBe("https://api.github.com/repos/example/kvitbit");
  expect(lookup.redirect).toBe("error");
});

test("feedback rejects issue creation with a valid issue number and status 200", async () => {
  upstream.mockImplementation(routeGitHub(() => Response.json({ number: 42 }, { status: 200 })));

  const response = await submit(ownerHeaders());
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    _tag: "BadGateway",
    code: "BadGateway",
    message: expect.any(String),
  });
  expect(upstream).toHaveBeenCalledTimes(3);
  expect(upstreamRequest().method).toBe("POST");
});

test("feedback aborts a stalled repository lookup at the deadline", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  upstream.mockImplementation((...args) => {
    const { signal } = requestOf(...args);
    started.resolve(signal);
    const pending = Promise.withResolvers<Response>();
    signal.addEventListener("abort", () => pending.reject(signal.reason), { once: true });
    return pending.promise;
  });

  if (configured === undefined) throw new Error("Feedback test config is invalid");
  const result = await Effect.gen(function* () {
    const submission = yield* Schema.decodeUnknownEffect(FeedbackSubmission)(feedback);
    const client = yield* HttpClient.HttpClient;
    const submitted = yield* createFeedbackIssue(
      client,
      configured,
      submission,
      { url: feedbackUrl.href, sensitive: false },
      [],
    ).pipe(Effect.forkChild);
    const signal = yield* Effect.promise(() => started.promise);
    yield* TestClock.adjust("60 seconds");
    const issue = yield* Fiber.join(submitted);
    return { issue, aborted: signal.aborted };
  }).pipe(
    Effect.provideService(
      FetchHttpClient.Fetch,
      Object.assign(upstream, { preconnect: () => undefined }),
    ),
    Effect.provide([FetchHttpClient.layer, TestClock.layer()]),
    Effect.runPromise,
  );

  expect(result).toEqual({ issue: undefined, aborted: true });
  expect(upstream).toHaveBeenCalledTimes(1);
});

test("feedback never retries a failed GitHub issue creation", async () => {
  upstream.mockImplementation(
    routeGitHub(() => Response.json({ message: "Unavailable" }, { status: 503 })),
  );

  expect((await submit(ownerHeaders())).status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(3);
  expect(upstreamRequest().method).toBe("POST");
});

test("GitHub errors and invented issue URLs do not reach the caller", async () => {
  const issues: Array<() => Response> = [
    () => Response.json({ message: `Do not return ${token}` }, { status: 403 }),
    () => {
      throw new Error(`Do not return ${token}`);
    },
    () => Response.json({ number: -3, html_url: "https://other.test" }, { status: 201 }),
    () => Response.json({ number: 22, html_url: "https://other.test" }, { status: 201 }),
  ];
  upstream.mockImplementation(routeGitHub(() => (issues.shift() ?? Response.error)()));
  const failures = await Array.fromAsync({ length: 3 }, async () => {
    const response = await submit(ownerHeaders());
    return { status: response.status, body: await response.json() };
  });
  for (const failure of failures) {
    expect(failure).toEqual({
      status: 502,
      body: { _tag: "BadGateway", code: "BadGateway", message: expect.any(String) },
    });
  }
  expect(await (await submit(ownerHeaders())).json()).toMatchObject({
    issueNumber: 22,
    issueUrl: "https://github.com/example/kvitbit/issues/22",
  });
});

test("absent or malformed configuration leaves feedback disabled", async () => {
  const redacted = Redacted.make(token);
  expect(makeFeedbackConfig(undefined, "example/kvitbit", ownerEmail)).toBeUndefined();
  expect(
    makeFeedbackConfig(Redacted.make("garbage"), "example/kvitbit", ownerEmail),
  ).toBeUndefined();
  expect(makeFeedbackConfig(redacted, "example/..", ownerEmail)).toBeUndefined();
  expect(
    makeFeedbackConfig(redacted, "https://github.com/example/kvitbit", ownerEmail),
  ).toBeUndefined();
  expect(makeFeedbackConfig(redacted, "example/kvitbit", "")).toBeUndefined();
  expect(makeFeedbackConfig(redacted, "example/kvitbit", `${ownerEmail},bad`)).toBeUndefined();
  expect(
    makeFeedbackConfig(
      redacted,
      "example/kvitbit",
      ` ${EffectString.toUpperCase(ownerEmail)} `,
    )?.ownerEmails.has(ownerEmail),
  ).toBe(true);

  const disabled = makeHarness();
  try {
    expect((await disabled.fetch("/api/feedback", { method: "POST" })).status).toBe(404);
  } finally {
    await disabled.dispose();
  }
});

test("accepts supported GitHub token formats and rejects incomplete configuration values", () => {
  const configFor = (value: string) =>
    makeFeedbackConfig(Redacted.make(value), "example/kvitbit", ownerEmail);
  const fineGrained = `github_pat_${EffectString.repeat(22)("x")}_${EffectString.repeat(59)("y")}`;
  for (const prefix of ["ghp", "gho", "ghu", "ghs"]) {
    expect(configFor(`${prefix}_${EffectString.repeat(36)("x")}`)).toBeDefined();
    expect(configFor(`${prefix}_${EffectString.repeat(35)("x")}`)).toBeUndefined();
  }
  expect(configFor(fineGrained)).toBeDefined();
  expect(configFor(EffectString.slice(0, -1)(fineGrained))).toBeUndefined();
  expect(configFor(token)).toBeDefined();
  expect(configFor(`ghs_12345_${EffectString.repeat(8192)("a")}.b.c`)).toBeUndefined();
  const lastSegment = EffectString.lastIndexOf(".")(token).pipe(Option.getOrThrow);
  expect(configFor(EffectString.slice(0, lastSegment)(token))).toBeUndefined();
  expect(configFor("ghp_X")).toBeUndefined();
  expect(configFor(`${token}\n`)).toBeUndefined();
});
