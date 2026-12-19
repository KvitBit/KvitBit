import type {
  BankAccountId,
  BankMailFeedView,
  BankMailInboundOutcome,
} from "@kvitbit/domain/contract";
import { isOlderFeedRevision } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import type { BadgeTone } from "../../ui";

export {
  areAllowedSendersValid,
  type BankMailFeedDirtyFields,
  type BankMailFeedDraft,
  CLEAN_FEED_DIRTY_FIELDS,
  canAutosaveFeedDraft,
  diffFeedPatch,
  dirtyFieldsFromDiff,
  feedDraftFromView,
  formatAllowedSenders,
  isOlderFeedRevision,
  mergeFeedWithDraft,
  parseAllowedSenders,
  rebaseUntouchedDraft,
  sameFeedDraft,
} from "@kvitbit/ui-port/view-models";

const ALLOWED_GMAIL_HOSTS: ReadonlySet<string> = new Set([
  "mail-settings.google.com",
  "mail.google.com",
  "isolated.mail.google.com",
]);

const GMAIL_APPROVE_PATH = /^\/mail\/vf-[A-Za-z0-9_%-]+$/;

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

export const selectNewerFeed = ({
  remote,
  fallback,
}: {
  readonly remote: BankMailFeedView | undefined;
  readonly fallback: BankMailFeedView | undefined;
}): BankMailFeedView | undefined => {
  if (remote === undefined) return fallback;
  if (fallback === undefined) return remote;
  return isOlderFeedRevision({ incoming: remote, current: fallback }) ? fallback : remote;
};

export const upsertFeed = ({
  feeds,
  updated,
}: {
  readonly feeds: ReadonlyArray<BankMailFeedView>;
  readonly updated: BankMailFeedView;
}): ReadonlyArray<BankMailFeedView> => {
  let matched = false;
  let changed = false;
  const next = Arr.map(feeds, (feed) => {
    if (feed.bankAccountId !== updated.bankAccountId) return feed;
    matched = true;
    if (isOlderFeedRevision({ incoming: updated, current: feed })) return feed;
    changed = true;
    return updated;
  });
  if (!matched) return [...feeds, updated];
  return changed ? next : feeds;
};

export const shortTimestamp = (iso: string): string => Str.replace("T", " ")(Str.slice(0, 16)(iso));
