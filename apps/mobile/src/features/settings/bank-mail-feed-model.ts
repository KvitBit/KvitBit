import type {
  BankAccountId,
  BankMailFeedView,
  BankMailInboundOutcome,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import type { BadgeTone } from "../../ui";

const ALLOWED_GMAIL_HOSTS: ReadonlySet<string> = new Set([
  "mail-settings.google.com",
  "mail.google.com",
  "isolated.mail.google.com",
]);

const GMAIL_APPROVE_PATH = /^\/mail\/vf-[A-Za-z0-9_%-]+$/;
const SENDER_SPLIT = /[\n,;]+/;

/** Strictly permits Gmail forwarding approval links (`/mail/vf-...`) and rejects cancel/other URLs. */
export const isSafeGmailApproveUrl = (raw: string | null | undefined): raw is string => {
  if (raw === null || raw === undefined) return false;
  const trimmed = Str.trim(raw);
  if (trimmed === "") return false;
  const parsed = Result.try(() => new URL(trimmed));
  if (Result.isFailure(parsed)) return false;
  const url = parsed.success;
  if (url.protocol !== "https:") return false;
  if (!ALLOWED_GMAIL_HOSTS.has(Str.toLowerCase(url.hostname))) return false;
  return GMAIL_APPROVE_PATH.test(url.pathname);
};

/** Parses newline- or comma-separated allowed forwarding senders (emails or domains). */
export const parseAllowedSenders = (raw: string): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const part of Str.split(SENDER_SPLIT)(raw)) {
    const clean = Str.toLowerCase(Str.trim(part));
    if (clean !== "" && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
};

export const formatAllowedSenders = (senders: ReadonlyArray<string>): string =>
  Arr.join(senders, "\n");

export const inboundOutcomeTone = (outcome: BankMailInboundOutcome): BadgeTone => {
  switch (outcome) {
    case "matched":
      return "success";
    case "unmatched":
    case "unparseable":
      return "warning";
    case "auth_rejected":
      return "danger";
    case "forwarding_confirmation":
      return "info";
    case "duplicate":
    case "ignored_non_payment":
    case "feed_disabled":
      return "neutral";
  }
};

export const indexFeedsByAccount = (
  feeds: ReadonlyArray<BankMailFeedView>,
): ReadonlyMap<BankAccountId, BankMailFeedView> =>
  new Map(Arr.map(feeds, (feed) => [feed.bankAccountId, feed] as const));

export const upsertFeed = ({
  feeds,
  updated,
}: {
  readonly feeds: ReadonlyArray<BankMailFeedView>;
  readonly updated: BankMailFeedView;
}): ReadonlyArray<BankMailFeedView> => {
  const hasMatch = Arr.some(feeds, (feed) => feed.bankAccountId === updated.bankAccountId);
  return hasMatch
    ? Arr.map(feeds, (feed) => (feed.bankAccountId === updated.bankAccountId ? updated : feed))
    : [...feeds, updated];
};

export const shortTimestamp = (iso: string): string => Str.replace("T", " ")(Str.slice(0, 16)(iso));
