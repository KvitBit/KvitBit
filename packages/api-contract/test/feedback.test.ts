import { expect, test } from "bun:test";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  decodeFeedbackScreenshotBytes,
  FEEDBACK_LIMITS,
  FeedbackSubmission,
  redactFeedbackUrls,
} from "../src/index";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

test("redacts absolute and root-relative document share URLs inside feedback", () => {
  expect(
    redactFeedbackUrls(
      'Open <https://kvitbit.test/i/v1.comment-secret?download=private#preview> or "/s/v1.relative-secret/pdf"',
    ),
  ).toBe('Open <[redacted]> or "[redacted]"');
  expect(redactFeedbackUrls("Download /api/v1/share/v1.api-secret/pdf")).toBe(
    "Download [redacted]",
  );
});

test("redacts share paths with encoded separators, nested escapes and dot segments", () => {
  const share = "https://kvitbit.test/i/v1.share-secret?copy=private";
  for (const url of [
    "https://kvitbit.test/app/%69%2Fv1.share-secret",
    "https://kvitbit.test/x/%252e%252e/app/%2569%252Fv1.share-secret",
    "/app/%73/v1.share-secret%zz",
    "%2Fi%2Fv1.share-secret",
    encodeURIComponent(share),
    encodeURIComponent(encodeURIComponent(share)),
    "https:%2F%2Fkvitbit.test/i/v1.share-secret",
  ]) {
    expect(redactFeedbackUrls(`Open (${url})`)).toBe("Open ([redacted])");
  }
});

test("redacts embedded invite, password reset and authentication URLs", () => {
  for (const url of [
    "https://kvitbit.test/invite/private-invite",
    "http://[::1]/reset-password?token=private-reset",
    "/api/auth/magic-link/verify?token=private-magic",
    "/app/%61pi/auth/callback/provider?code=private-code",
  ]) {
    expect(redactFeedbackUrls(`Open (${url})`)).toBe("Open ([redacted])");
  }
});

test("preserves ordinary links and page URL placeholders", () => {
  const workspace = "https://kvitbit.test/w/alfa";
  const text = `See ${workspace}, ${encodeURIComponent(workspace)}, /docs/i/example and https://kvitbit.test/[redacted]`;
  expect(redactFeedbackUrls(text)).toBe(text);
});

test("decodes valid PNG and WebP screenshots and rejects mismatched or oversized bytes", () => {
  const png = decodeFeedbackScreenshotBytes({
    mimeType: "image/png",
    dataBase64: toBase64(PNG_BYTES),
  });
  expect(png).toEqual(PNG_BYTES);

  const webp = decodeFeedbackScreenshotBytes({
    mimeType: "image/webp",
    dataBase64: toBase64(WEBP_BYTES),
  });
  expect(webp).toEqual(WEBP_BYTES);

  expect(
    decodeFeedbackScreenshotBytes({
      mimeType: "image/png",
      dataBase64: toBase64(WEBP_BYTES),
    }),
  ).toBeUndefined();
  expect(
    decodeFeedbackScreenshotBytes({
      mimeType: "image/webp",
      dataBase64: toBase64(PNG_BYTES),
    }),
  ).toBeUndefined();
  expect(
    decodeFeedbackScreenshotBytes({
      mimeType: "image/png",
      dataBase64: "not-valid-base64!",
    }),
  ).toBeUndefined();
  expect(
    decodeFeedbackScreenshotBytes({
      mimeType: "image/png",
      dataBase64: toBase64(new Uint8Array(FEEDBACK_LIMITS.screenshotMaxBytes + 1)),
    }),
  ).toBeUndefined();
});

test("requires at least one screenshot attachment and accepts any number of them", () => {
  const decode = Schema.decodeUnknownResult(FeedbackSubmission);
  const screenshot = {
    mimeType: "image/png",
    dataBase64: toBase64(PNG_BYTES),
    width: 320,
    height: 180,
    rect: { x: 40, y: 80, width: 160, height: 90 },
  };
  const base = {
    comment: "Misaligned spacing",
    page: {
      url: "https://kvitbit.test/w/alfa",
      locale: "en",
      theme: "light",
      viewport: { width: 1280, height: 800 },
      dpr: 2,
    },
    diagnostics: [],
  };
  expect(decode({ ...base, attachments: [] }).pipe(Result.isFailure)).toBe(true);
  expect(decode({ ...base, attachments: [{ screenshot }] }).pipe(Result.isSuccess)).toBe(true);
  expect(
    decode({
      ...base,
      attachments: Array.from({ length: 20 }, () => ({ screenshot })),
    }).pipe(Result.isSuccess),
  ).toBe(true);
});
