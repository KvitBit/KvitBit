import {
  decodeFeedbackScreenshotBytes,
  FeedbackSubmission,
  RATE_LIMITS,
  STRICT_REQUEST,
  sanitizeFeedbackPageUrl,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { PrincipalResolver } from "../../auth/PrincipalResolver";
import { Analytics } from "../../runtime/analytics";
import { feedbackRoute } from "../apiPaths";
import { HttpConfig } from "../config";
import { registerMethodNotAllowed } from "../edge/apiErrors";
import { RateLimiter } from "../edge/RateLimiter";
import { isRequestBodyTooLarge } from "../edge/request";
import { canSubmitFeedback, feedbackSessionCookie } from "./access";
import { createFeedbackIssue, type FeedbackScreenshotUpload } from "./issue";

// No per-request image count; total body size bounds memory and GitHub upload time.
const BODY_MAX_BYTES = 32 * 1024 * 1024;
const forbidden = HttpServerResponse.empty({ status: 403 });
const malformed = HttpServerResponse.empty({ status: 400 });
const oversized = HttpServerResponse.empty({ status: 413 });
const decode = Schema.decodeUnknownEffect(FeedbackSubmission, STRICT_REQUEST);

const parseScreenshotUploads = (
  submission: FeedbackSubmission,
): ReadonlyArray<FeedbackScreenshotUpload> | undefined => {
  const uploads: FeedbackScreenshotUpload[] = [];
  for (const { screenshot } of submission.attachments) {
    const bytes = decodeFeedbackScreenshotBytes(screenshot);
    if (bytes === undefined) return undefined;
    uploads.push({ mimeType: screenshot.mimeType, bytes });
  }
  return uploads;
};

const parseFeedbackRequest = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  origin: string,
) {
  const mediaType = Str.split(request.headers["content-type"] ?? "", ";")[0];
  if (Str.toLowerCase(Str.trim(mediaType)) !== "application/json") {
    return { _tag: "Error" as const, response: malformed };
  }
  if (Number(request.headers["content-length"]) > BODY_MAX_BYTES) {
    return { _tag: "Error" as const, response: oversized };
  }
  const json = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(BODY_MAX_BYTES)),
    Effect.result,
  );
  if (json._tag === "Failure") {
    return {
      _tag: "Error" as const,
      response: isRequestBodyTooLarge(json.failure) ? oversized : malformed,
    };
  }
  const submission = yield* decode(json.success).pipe(Effect.result);
  if (submission._tag === "Failure") {
    return { _tag: "Error" as const, response: malformed };
  }
  const page = sanitizeFeedbackPageUrl(submission.success.page.url);
  if (page === undefined || new URL(page.url).origin !== origin) {
    return { _tag: "Error" as const, response: malformed };
  }
  const screenshotUploads = parseScreenshotUploads(submission.success);
  if (screenshotUploads === undefined) {
    return { _tag: "Error" as const, response: malformed };
  }
  return {
    _tag: "Ok" as const,
    submission: submission.success,
    page,
    screenshotUploads,
  };
});

export const FeedbackRoutesLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const config = yield* HttpConfig;
    const resolver = yield* PrincipalResolver;
    const analytics = yield* Analytics;
    const sql = yield* SqlClient.SqlClient;
    const client = yield* HttpClient.HttpClient;
    const fetch = yield* FetchHttpClient.Fetch;
    const limiter = yield* RateLimiter;
    const clock = yield* Clock.Clock;

    yield* router.add(
      ...feedbackRoute,
      Effect.gen(function* () {
        if (config.feedback === undefined) return HttpServerResponse.empty({ status: 404 });

        const request = yield* HttpServerRequest.HttpServerRequest;
        const origin = request.headers["origin"];
        const cookie = feedbackSessionCookie(request);
        // Require an exact trusted Origin for this browser-only write.
        if (origin === undefined || !config.trustedOrigins.has(origin) || cookie === undefined) {
          return forbidden;
        }

        const identity = yield* resolver
          .fromSessionCookie(cookie, { disableCookieCache: true, disableRefresh: true })
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(identity)) return forbidden;
        const user = {
          id: identity.value.userId,
          email: identity.value.email,
          emailVerified: identity.value.emailVerified,
        };
        if (!(yield* canSubmitFeedback(sql, config.feedback, user))) return forbidden;

        const parsed = yield* parseFeedbackRequest(request, origin);
        if (parsed._tag === "Error") return parsed.response;

        const decision = yield* limiter
          .consume(`feedback:${user.id}`, RATE_LIMITS.feedback)
          .pipe(Effect.provideService(Clock.Clock, clock));
        if (!decision.allowed) {
          return HttpServerResponse.empty({
            status: 429,
            headers: { "retry-after": String(decision.retryAfterSeconds) },
          });
        }

        const issue = yield* createFeedbackIssue(
          client,
          config.feedback,
          parsed.submission,
          parsed.page,
          parsed.screenshotUploads,
        ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
        if (issue === undefined) return HttpServerResponse.empty({ status: 502 });
        yield* analytics.capture({
          event: "feedback_submitted",
          userId: user.id,
          hasPin: Arr.some(parsed.submission.attachments, ({ element }) => element !== undefined),
          hasScreenshot: Arr.some(
            parsed.submission.attachments,
            ({ element }) => element === undefined,
          ),
        });
        return HttpServerResponse.jsonUnsafe(issue, {
          status: 201,
          headers: { "cache-control": "no-store" },
        });
      }),
    );
    yield* registerMethodNotAllowed(router, [feedbackRoute]);
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
