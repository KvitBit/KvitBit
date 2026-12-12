/**
 * Pure formatting for DKIM-verified alert emails handed to the alert triage workflow.
 *
 * Security invariants:
 * - Uses ONLY cryptographically verified DKIM header values (`fromHeader`, `signedSubject`,
 *   `signedDate`, `signedMessageId`, `signedContentType`, `signedContentDisposition`,
 *   `signedContentTransferEncoding`) and the verified body bytes, falling back to safe defaults
 *   when headers are unsigned (neutral title `"Monitoring notification"`, `text/plain; charset="utf-8"`,
 *   inline disposition, identity transfer encoding).
 * - Redacts secret/token patterns, withholds account/security email bodies, and truncates long
 *   bodies, pointing at the raw archive object instead.
 */

import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { parseEmail } from "../../infra/alchemy/src/mail-forwarder/mime";
import type { DkimVerified } from "./dkim";

const MAX_BODY_CHARS = 12_000;

const WHOLE_SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:re|ghp|gho|ghu|ghs|ghr|phc|phx|sk|pk)_[A-Za-z0-9_-]{12,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
];
const KEY_VALUE_SECRET_PATTERN = /\b(token|secret|apikey|api_key|password|passwd|auth)=([^&\s]+)/gi;

export const SENSITIVE_ACCOUNT_SUBJECT_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:invited to join|invitation to join|you['’]?ve been invited|you are invited|accept(?:ing)? your invite|team invite|organization invite)\b/i,
  /\b(?:verify your email|confirm your email|email verification|verify your address|confirm your account|activate your account)\b/i,
  /\b(?:reset your password|password reset|forgot your password|recover your password|change your password)\b/i,
  /\b(?:sign[- ]?in code|log[- ]?in code|verification code|one[- ]?time (?:code|passcode|password)|security code|magic link|sign[- ]?in link|log[- ]?in link|(?:verify|confirm)\s+your\s+(?:[\w.-]+\s+){0,2}(?:log[- ]?in|sign[- ]?in)|(?:log[- ]?in|sign[- ]?in)\s+verification)\b/i,
];

export const isSensitiveAccountEmail = (verified: DkimVerified): boolean => {
  const subject = verified.signedSubject;
  if (subject === undefined || subject.length === 0) {
    return false;
  }
  return Arr.some(SENSITIVE_ACCOUNT_SUBJECT_PATTERNS, (pattern) => pattern.test(subject));
};

export const redactAlertText = (value: string): string => {
  let out = Str.replaceAll(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, "")(Str.replaceAll(/\r\n?/g, "\n")(value));
  for (const pattern of WHOLE_SECRET_PATTERNS) {
    out = Str.replace(pattern, "[REDACTED]")(out);
  }
  return Str.replace(KEY_VALUE_SECRET_PATTERN, "$1=[REDACTED]")(out);
};

const sanitizeHeaderLineValue = (value: string): string =>
  Str.trim(Str.replace(/[\r\n]+/g, " ")(value));

/**
 * Renders the alert body using ONLY DKIM-verified top-level MIME headers and the verified body
 * bytes. Unsigned top-level Content-Type, Content-Disposition, or Content-Transfer-Encoding
 * headers are ignored in favor of safe defaults (`text/plain; charset="utf-8"`, inline, identity).
 */
export const renderVerifiedAlertBodyText = (verified: DkimVerified): string => {
  const headers: Array<string> = [
    `Content-Type: ${
      verified.signedContentType !== undefined && verified.signedContentType !== ""
        ? sanitizeHeaderLineValue(verified.signedContentType)
        : 'text/plain; charset="utf-8"'
    }`,
  ];
  if (verified.signedContentDisposition !== undefined && verified.signedContentDisposition !== "") {
    headers.push(
      `Content-Disposition: ${sanitizeHeaderLineValue(verified.signedContentDisposition)}`,
    );
  }
  if (
    verified.signedContentTransferEncoding !== undefined &&
    verified.signedContentTransferEncoding !== ""
  ) {
    headers.push(
      `Content-Transfer-Encoding: ${sanitizeHeaderLineValue(verified.signedContentTransferEncoding)}`,
    );
  }
  const syntheticRaw = Buffer.concat([
    Buffer.from(`${Arr.join(headers, "\r\n")}\r\n\r\n`, "utf8"),
    Buffer.from(verified.verifiedBodyBytes),
  ]);
  const parsed = parseEmail(syntheticRaw);
  const trimmed = Str.trim(parsed.text ?? "");
  return trimmed === "" ? "(empty body)" : trimmed;
};

export interface VerifiedAlert {
  readonly dedupKey: string;
  readonly deliveryHash: string;
  readonly objectKey: string;
  readonly archiveUri: string;
  readonly title: string;
  readonly sourceDomain: string;
  readonly signingDomain: string;
  readonly selector: string;
  readonly algorithm: DkimVerified["algorithm"];
  readonly fromHeader: string;
  readonly fromAddress: string;
  readonly signedSubject: string | null;
  readonly signedDate: string | null;
  readonly signedMessageId: string | null;
  readonly sensitive: boolean;
  readonly body: string;
}

const redactOptional = (value: string | undefined): string | null =>
  value === undefined || value === "" ? null : redactAlertText(value);

const alertTitle = (verified: DkimVerified): string => {
  // Never derive the title from an unsigned Subject.
  const verifiedSubject =
    verified.signedSubject !== undefined
      ? Str.trim(Str.replaceAll(/\s+/g, " ")(redactAlertText(verified.signedSubject)))
      : "";
  const excerpt = Str.trimEnd(Arr.join(Array.from(verifiedSubject).slice(0, 96), ""));
  return excerpt || "Monitoring notification";
};

const alertBody = (verified: DkimVerified, sensitive: boolean, archiveUri: string): string => {
  if (sensitive) {
    return `[Redacted: account/security email body withheld — inspect full raw message at ${archiveUri}]`;
  }
  const rawBody = redactAlertText(renderVerifiedAlertBodyText(verified));
  return rawBody.length > MAX_BODY_CHARS
    ? `${Str.slice(0, MAX_BODY_CHARS)(rawBody)}\n\n[Truncated — inspect full raw message at ${archiveUri}]`
    : rawBody;
};

export const formatVerifiedAlert = (params: {
  readonly verified: DkimVerified;
  readonly objectKey: string;
  readonly archiveUri: string;
  readonly deliveryHash: string;
  readonly dedupKey: string;
}): VerifiedAlert => {
  const { verified, objectKey, archiveUri, deliveryHash, dedupKey } = params;
  const sensitive = isSensitiveAccountEmail(verified);
  return {
    dedupKey,
    deliveryHash,
    objectKey,
    archiveUri,
    title: alertTitle(verified),
    sourceDomain: verified.matchedAllowedDomain,
    signingDomain: verified.signingDomain,
    selector: verified.selector,
    algorithm: verified.algorithm,
    fromHeader: redactAlertText(verified.fromHeader || verified.fromAddress),
    fromAddress: redactAlertText(verified.fromAddress),
    signedSubject: redactOptional(verified.signedSubject),
    signedDate: redactOptional(verified.signedDate),
    signedMessageId: redactOptional(verified.signedMessageId),
    sensitive,
    body: alertBody(verified, sensitive, archiveUri),
  };
};
