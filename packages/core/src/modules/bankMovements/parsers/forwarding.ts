import * as Str from "effect/String";
import type { EmailParseOutcome, InboundEmailInput } from "./types";
import { decodeHtmlEntities, extractSenderAddress, foldDiacritics, normalizeSpaces } from "./util";

const GMAIL_FORWARDING_SENDER = "forwarding-noreply@google.com";
const SUBJECT_CODE_RE = /\(#(\d{6,12})\)/;
const BODY_CODE_RE = /(?:confirmation code|potvrzovaci kod)\s*:\s*(\d{6,12})/i;
const SUBJECT_EN_EMAIL_RE =
  /receive\s+(?:mail|emails?)\s+from\s+([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i;
const SUBJECT_CZ_EMAIL_RE = /od\s+odesilatele\s+([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i;
const BODY_REQUESTER_EN_RE =
  /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s+has requested to automatically forward/i;
const BODY_REQUESTER_CZ_RE =
  /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s+(?:pozadal|zada|si vyzadal)/i;
const APPROVE_URL_RE =
  /https:\/\/(?:mail-settings|mail|isolated\.mail)\.google\.com\/mail\/vf-[A-Za-z0-9_%-]+(?:\?[^\s"'<>)]*)?/i;
const TRAILING_PUNCT_RE = /[.,;)\]>]+$/;

export const parseForwardingConfirmation = (input: InboundEmailInput): EmailParseOutcome | null => {
  if (extractSenderAddress(input.fromAddress) !== GMAIL_FORWARDING_SENDER) return null;
  const textBody = input.textBody ?? "";
  const htmlBody = input.htmlBody ?? "";
  const combinedBody = `${textBody}\n${decodeHtmlEntities(htmlBody)}`;
  return {
    _tag: "ForwardingConfirmation",
    confirmation: {
      provider: "gmail",
      requesterEmail: extractRequesterEmail(input.subject, combinedBody),
      confirmationCode: extractConfirmationCode(input.subject, combinedBody),
      approveUrl: extractApproveUrl(textBody, htmlBody),
    },
  };
};

const extractRequesterEmail = (subject: string, body: string): string | null => {
  const foldedSubj = foldDiacritics(subject);
  const enSubj = SUBJECT_EN_EMAIL_RE.exec(foldedSubj);
  if (enSubj !== null) return Str.toLowerCase(enSubj[1] ?? "");
  const czSubj = SUBJECT_CZ_EMAIL_RE.exec(foldedSubj);
  if (czSubj !== null) return Str.toLowerCase(czSubj[1] ?? "");
  const foldedBody = foldDiacritics(normalizeSpaces(body));
  const enBody = BODY_REQUESTER_EN_RE.exec(foldedBody);
  if (enBody !== null) return Str.toLowerCase(enBody[1] ?? "");
  const czBody = BODY_REQUESTER_CZ_RE.exec(foldedBody);
  if (czBody !== null) return Str.toLowerCase(czBody[1] ?? "");
  return null;
};

const extractConfirmationCode = (subject: string, body: string): string | null => {
  const subjMatch = SUBJECT_CODE_RE.exec(subject);
  if (subjMatch !== null) return subjMatch[1] ?? null;
  const bodyMatch = BODY_CODE_RE.exec(foldDiacritics(body));
  if (bodyMatch !== null) return bodyMatch[1] ?? null;
  return null;
};

const cleanUrl = (raw: string): string => Str.replace(TRAILING_PUNCT_RE, "")(raw);

const extractApproveUrl = (textBody: string, htmlBody: string): string | null => {
  const fromText = APPROVE_URL_RE.exec(textBody);
  if (fromText !== null) return cleanUrl(fromText[0]);
  const decodedHtml = decodeHtmlEntities(htmlBody);
  const fromHtml = APPROVE_URL_RE.exec(decodedHtml);
  if (fromHtml !== null) return cleanUrl(fromHtml[0]);
  return null;
};
