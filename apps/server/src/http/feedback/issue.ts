import {
  Credentials,
  DEFAULT_API_BASE_URL,
  DEFAULT_USER_AGENT,
} from "@distilled.cloud/github/Credentials";
import * as Issues from "@distilled.cloud/github/issues";
import * as Retry from "@distilled.cloud/github/Retry";
import * as Repos from "@distilled.cloud/github/repos";
import {
  type FeedbackAttachment,
  type FeedbackElement,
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
import * as Scope from "effect/Scope";
import * as Str from "effect/String";
import type { FeedbackConfig } from "./access";

export interface FeedbackScreenshotUpload {
  readonly mimeType: FeedbackScreenshot["mimeType"];
  readonly bytes: Uint8Array;
}

interface UploadedScreenshot {
  readonly url: string;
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

const quote = Schema.encodeOption(Schema.fromJsonString(Schema.String));
const field = (label: string, value: string) =>
  `${label}: ${Option.getOrElse(quote(plainText(value)), () => '""')}`;

const renderElement = (element: FeedbackElement, sensitive: boolean) => {
  const { tag, role, accessibleName, text, rect, styles } = element;
  return codeBlock(
    Arr.join(
      [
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
};

const renderAttachment = (
  { screenshot, element }: FeedbackAttachment,
  uploaded: UploadedScreenshot,
  index: number,
  sensitive: boolean,
) => {
  const { rect, width, height } = screenshot;
  const kind = element === undefined ? "Area" : "Element";
  return Arr.join(
    [
      `### ${index + 1}. ${kind}`,
      `![${kind} ${index + 1} screenshot](${uploaded.url})`,
      codeBlock(
        Arr.join(
          [
            `Area: x=${rect.x}, y=${rect.y}, width=${rect.width}, height=${rect.height}`,
            `Image: ${width} × ${height} px`,
          ],
          "\n",
        ),
      ),
      ...(element === undefined ? [] : [renderElement(element, sensitive)]),
    ],
    "\n\n",
  );
};

const issueContent = (
  submission: FeedbackSubmission,
  page: { readonly url: string; readonly sensitive: boolean },
  uploads: ReadonlyArray<UploadedScreenshot>,
) => {
  const comment = plainText(submission.comment);
  const summary = Str.split(Str.trim(comment), "\n")[0];
  const words = Str.trim(
    Str.replaceAll(/ {2,}/g, " ")(Str.replaceAll(/[^\p{L}\p{M}\p{N} ]+/gu, " ")(summary)),
  );
  const excerpt = Str.trimEnd(Arr.join(Array.from(words).slice(0, 96), ""));
  const title = excerpt.length > 0 ? `Feedback: ${excerpt}` : "Feedback";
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

  const attachments = Arr.map(
    Arr.zip(submission.attachments, uploads),
    ([attachment, uploaded], index) =>
      renderAttachment(attachment, uploaded, index, page.sensitive),
  );

  const diagnostics = Arr.map(
    submission.diagnostics,
    ({ kind, timestamp }) => `- ${kind} at ${DateTime.formatIso(DateTime.makeUnsafe(timestamp))}`,
  );

  const body = Arr.join(
    [
      "## Feedback",
      codeBlock(comment),
      "## Attachments",
      ...attachments,
      "## Page",
      context,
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
const GitHubRepository = Schema.Struct({ id: PositiveInt });
const GitHubIssueNumber = Schema.Struct({ number: PositiveInt });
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

const githubHeaders = HttpClientRequest.setHeaders({
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
});

const repositoryParams = (config: FeedbackConfig) => {
  const [owner, repo] = Str.split(config.repository, "/");
  return { owner, repo: repo ?? "" };
};

const lookupRepositoryId = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  config: FeedbackConfig,
) {
  const repositoryClient = client.pipe(
    HttpClient.tap((response) =>
      response.status === 200
        ? Effect.void
        : Effect.logWarning("Feedback screenshot repository lookup failed", {
            status: response.status,
          }),
    ),
    HttpClient.filterStatus((status) => status === 200),
  );
  const repository = yield* Repos.get(repositoryParams(config)).pipe(
    Effect.provideService(HttpClient.HttpClient, repositoryClient),
    Retry.none,
  );
  const { id } = yield* Schema.decodeEffect(GitHubRepository)(repository);
  return id;
});

const uploadFeedbackScreenshot = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  config: FeedbackConfig,
  repositoryId: number,
  screenshot: FeedbackScreenshotUpload,
) {
  const extension = screenshot.mimeType === "image/webp" ? "webp" : "png";
  const uploadUrl = new URL("https://uploads.github.com/user-attachments/assets");
  uploadUrl.searchParams.set("name", `feedback-screenshot.${extension}`);
  uploadUrl.searchParams.set("content_type", screenshot.mimeType);
  uploadUrl.searchParams.set("repository_id", String(repositoryId));

  const uploadResponse = yield* client.execute(
    HttpClientRequest.post(uploadUrl.href).pipe(
      githubHeaders,
      HttpClientRequest.bearerToken(Redacted.value(config.token)),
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
  return { url: safeUrl } satisfies UploadedScreenshot;
});

const uploadFeedbackScreenshots = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  config: FeedbackConfig,
  screenshots: ReadonlyArray<FeedbackScreenshotUpload>,
) {
  const repositoryId = yield* lookupRepositoryId(client, config);
  if (repositoryId === undefined) return;
  const uploads: UploadedScreenshot[] = [];
  for (const screenshot of screenshots) {
    const uploaded = yield* uploadFeedbackScreenshot(client, config, repositoryId, screenshot);
    if (uploaded === undefined) return;
    uploads.push(uploaded);
  }
  return uploads;
});

export const createFeedbackIssue = Effect.fnUntraced(
  function* (
    client: HttpClient.HttpClient,
    config: FeedbackConfig,
    submission: FeedbackSubmission,
    page: Parameters<typeof issueContent>[1],
    screenshots: ReadonlyArray<FeedbackScreenshotUpload>,
  ) {
    const scope = yield* Effect.scope;
    const scopedClient = HttpClient.withScope(client).pipe(
      HttpClient.transformResponse(Effect.provideService(Scope.Scope, scope)),
    );
    const uploads = yield* uploadFeedbackScreenshots(scopedClient, config, screenshots);
    if (uploads === undefined) return;

    const issue = issueContent(submission, page, uploads);
    const response = yield* Issues.create({ ...repositoryParams(config), ...issue }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.filterStatus(scopedClient, (status) => status === 201),
      ),
      Retry.none,
    );
    const { number } = yield* Schema.decodeEffect(GitHubIssueNumber)(response);
    return {
      issueNumber: number,
      issueUrl: `https://github.com/${config.repository}/issues/${number}`,
      title: issue.title,
    } satisfies FeedbackIssue;
  },
  (effect, _client, config) =>
    Effect.provideService(
      effect,
      Credentials,
      Effect.succeed({
        token: config.token,
        apiBaseUrl: DEFAULT_API_BASE_URL,
        userAgent: DEFAULT_USER_AGENT,
      }),
    ),
  Effect.scoped,
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  Effect.timeout("60 seconds"),
  Effect.orElseSucceed(() => undefined),
);
