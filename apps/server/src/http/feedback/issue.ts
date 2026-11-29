import {
  type FeedbackIssue,
  type FeedbackScreenshot,
  type FeedbackSubmission,
  redactFeedbackApiKeys,
  redactFeedbackUrls,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { FeedbackConfig } from "./access";

export interface FeedbackScreenshotUpload {
  readonly mimeType: FeedbackScreenshot["mimeType"];
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly rect: FeedbackScreenshot["rect"];
}

const plainText = (value: string) =>
  redactFeedbackApiKeys(
    redactFeedbackUrls(
      Str.replaceAll(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, "")(Str.replaceAll(/\r\n?/g, "\n")(value)),
    ),
  );

const fenceLength = (value: string, runs: RegExp) =>
  Arr.reduce(
    Array.from(Str.matchAll(runs)(value), ([run]) => run.length + 1),
    3,
    (longest, length) => Math.max(longest, length),
  );

const codeBlock = (value: string) => {
  const backticks = fenceLength(value, /`+/g);
  const tildes = fenceLength(value, /~+/g);
  const fence = backticks <= tildes ? Str.repeat(backticks)("`") : Str.repeat(tildes)("~");
  return `${fence}text\n${value}\n${fence}`;
};

const structuralSelector =
  /^(?:[a-z][a-z\d-]*(?::nth-of-type\([1-9]\d*\))?)(?: > [a-z][a-z\d-]*(?::nth-of-type\([1-9]\d*\))?)*$/;

const quote = Schema.encodeOption(Schema.fromJsonString(Schema.String));
const field = (label: string, value: string) =>
  `${label}: ${Option.getOrElse(quote(plainText(value)), () => '""')}`;

const renderPin = (pin: FeedbackSubmission["pins"][number], index: number, sensitive: boolean) => {
  const { selector, domPath, tag, role, accessibleName, text, rect, styles } = pin;
  const fields = codeBlock(
    Arr.join(
      [
        field("Selector", !sensitive || structuralSelector.test(selector) ? selector : ""),
        field("DOM path", !sensitive || structuralSelector.test(domPath) ? domPath : ""),
        field("Tag", tag),
        field("Accessible name", sensitive ? "" : accessibleName),
        field("Role", role),
        `Rect: x=${rect.x}, y=${rect.y}, width=${rect.width}, height=${rect.height}`,
        field("Text", sensitive ? "" : text),
        field("Display", styles.display),
        field("Position", styles.position),
        field("Color", styles.color),
        field("Background color", styles.backgroundColor),
        field("Font size", styles.fontSize),
        field("Font weight", styles.fontWeight),
      ],
      "\n",
    ),
  );
  return `### ${index + 1}. Element\n\n${fields}`;
};

const issueContent = (
  submission: FeedbackSubmission,
  page: { readonly url: string; readonly sensitive: boolean },
  screenshot?: {
    readonly url: string;
    readonly width: number;
    readonly height: number;
    readonly rect: FeedbackScreenshot["rect"];
  },
) => {
  const comment = plainText(submission.comment);
  const summary = Str.split(Str.trim(comment), "\n")[0];
  const words = Str.trim(
    Str.replaceAll(/ {2,}/g, " ")(Str.replaceAll(/[^\p{L}\p{M}\p{N} ]+/gu, " ")(summary)),
  );
  const excerpt = Str.trimEnd(Arr.join(Array.from(words).slice(0, 96), ""));
  const title = excerpt.length > 0 ? `Visual feedback: ${excerpt}` : "Visual feedback";
  const { locale, theme, viewport, dpr } = submission.page;
  const context = codeBlock(
    Arr.join(
      [
        field("URL", page.url),
        field("Locale", locale),
        field("Theme", theme),
        `Viewport: ${viewport.width} × ${viewport.height}`,
        `Device pixel ratio: ${dpr}`,
      ],
      "\n",
    ),
  );

  const pins = Arr.map(submission.pins, (pin, index) => renderPin(pin, index, page.sensitive));

  const diagnostics = Arr.map(
    submission.diagnostics,
    ({ kind, timestamp }) => `- ${kind} at ${DateTime.formatIso(DateTime.makeUnsafe(timestamp))}`,
  );

  const screenshotSection =
    screenshot === undefined
      ? []
      : [
          "## Screenshot",
          `![Selected area screenshot](${screenshot.url})`,
          codeBlock(
            Arr.join(
              [
                `Area: x=${screenshot.rect.x}, y=${screenshot.rect.y}, width=${screenshot.rect.width}, height=${screenshot.rect.height}`,
                `Image: ${screenshot.width} × ${screenshot.height} px`,
              ],
              "\n",
            ),
          ),
        ];

  const body = Arr.join(
    [
      "## Feedback",
      codeBlock(comment),
      ...screenshotSection,
      "## Page",
      context,
      "## Pins",
      ...(pins.length === 0 ? ["None."] : pins),
      "## Diagnostics",
      diagnostics.length === 0 ? "None recorded." : Arr.join(diagnostics, "\n"),
    ],
    "\n\n",
  );
  return { title, body, labels: ["visual-feedback"] };
};

const PositiveInt = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
const GitHubIssueNumber = Schema.Struct({ number: PositiveInt });
const GitHubRepository = Schema.Struct({ id: PositiveInt });
const GitHubAttachment = Schema.Struct({ url: Schema.String });
const attachmentPath = /^\/user-attachments\/assets\/[a-zA-Z0-9_-]+$/;

const validatedAttachmentUrl = (rawUrl: string): string | undefined => {
  const parsed = Result.try(() => new URL(rawUrl));
  if (Result.isFailure(parsed)) return undefined;
  const url = parsed.success;
  if (
    url.origin !== "https://github.com" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    !attachmentPath.test(url.pathname)
  ) {
    return undefined;
  }
  return url.href;
};

const uploadFeedbackScreenshot = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  config: FeedbackConfig,
  screenshot: FeedbackScreenshotUpload,
) {
  const scopedClient = HttpClient.withScope(client);
  const token = Redacted.value(config.token);
  const repoResponse = yield* scopedClient.execute(
    HttpClientRequest.get(`https://api.github.com/repos/${config.repository}`).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      }),
      HttpClientRequest.bearerToken(token),
    ),
  );
  if (repoResponse.status !== 200) {
    yield* Effect.logWarning("Feedback screenshot repository lookup failed", {
      status: repoResponse.status,
    });
    return;
  }
  const rawRepo = yield* repoResponse.json;
  const { id: repositoryId } = yield* Schema.decodeUnknownEffect(GitHubRepository)(rawRepo);

  const extension = screenshot.mimeType === "image/webp" ? "webp" : "png";
  const uploadUrl = new URL("https://uploads.github.com/user-attachments/assets");
  uploadUrl.searchParams.set("name", `feedback-screenshot.${extension}`);
  uploadUrl.searchParams.set("content_type", screenshot.mimeType);
  uploadUrl.searchParams.set("repository_id", String(repositoryId));

  const uploadResponse = yield* scopedClient.execute(
    HttpClientRequest.post(uploadUrl.href).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      }),
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyUint8Array(screenshot.bytes, "application/octet-stream"),
    ),
  );
  if (uploadResponse.status !== 200 && uploadResponse.status !== 201) {
    yield* Effect.logWarning("Feedback screenshot upload failed", {
      status: uploadResponse.status,
    });
    return;
  }
  const rawAttachment = yield* uploadResponse.json;
  const { url } = yield* Schema.decodeUnknownEffect(GitHubAttachment)(rawAttachment);
  const safeUrl = validatedAttachmentUrl(url);
  if (safeUrl === undefined) {
    yield* Effect.logWarning("Feedback screenshot upload returned an unexpected URL");
    return;
  }
  return safeUrl;
});

export const createFeedbackIssue = Effect.fnUntraced(
  function* (
    client: HttpClient.HttpClient,
    config: FeedbackConfig,
    submission: FeedbackSubmission,
    page: Parameters<typeof issueContent>[1],
    screenshot?: FeedbackScreenshotUpload,
  ) {
    let uploadedScreenshot: Parameters<typeof issueContent>[2];
    if (screenshot !== undefined) {
      const screenshotUrl = yield* uploadFeedbackScreenshot(client, config, screenshot);
      if (screenshotUrl === undefined) return;
      uploadedScreenshot = {
        url: screenshotUrl,
        width: screenshot.width,
        height: screenshot.height,
        rect: screenshot.rect,
      };
    }

    const issue = issueContent(submission, page, uploadedScreenshot);
    const response = yield* HttpClient.withScope(client).execute(
      HttpClientRequest.post(`https://api.github.com/repos/${config.repository}/issues`).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        }),
        HttpClientRequest.bearerToken(Redacted.value(config.token)),
        HttpClientRequest.bodyJsonUnsafe(issue),
      ),
    );
    if (response.status !== 201) return;
    const rawIssue = yield* response.json;
    const { number } = yield* Schema.decodeUnknownEffect(GitHubIssueNumber)(rawIssue);
    return {
      issueNumber: number,
      issueUrl: `https://github.com/${config.repository}/issues/${number}`,
      title: issue.title,
    } satisfies FeedbackIssue;
  },
  Effect.scoped,
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  Effect.timeout("20 seconds"),
  Effect.orElseSucceed(() => undefined),
);
