/**
 * Pure Bank Mail Feed draft, validation, diffing, and revision-ordering helpers shared by Web
 * and Mobile (ADR-0015, ui-port-contracts Decision 5).
 */
import type { BankMailFeedView, UpdateBankMailFeedInput } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";

const SENDER_SEPARATORS = /[\n,;]+/;
/** Matches `ALLOWED_SENDER_PATTERN` in `@kvitbit/core` (`bankMovements/feeds.ts`). */
export const ALLOWED_BANK_MAIL_SENDER_PATTERN =
  /^(?:@?[a-z0-9.-]+\.[a-z]{2,}|[^@\s]+@[a-z0-9.-]+\.[a-z]{2,})$/i;

export interface BankMailFeedDraft {
  readonly enabled: boolean;
  readonly allowForwarded: boolean;
  readonly sendersText: string;
}

/** Parses newline-, comma-, or semicolon-separated allowed forwarding senders (lowercased, deduped). */
export const parseAllowedSenders = (raw: string): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const part of Str.split(SENDER_SEPARATORS)(raw)) {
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

export const isValidAllowedSender = (entry: string): boolean =>
  ALLOWED_BANK_MAIL_SENDER_PATTERN.test(entry);

export const areAllowedSendersValid = (senders: ReadonlyArray<string>): boolean =>
  Arr.every(senders, isValidAllowedSender);

const sameStringList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a.length === b.length && Arr.every(a, (value, index) => value === b[index]);

export const feedDraftFromView = (feed: BankMailFeedView): BankMailFeedDraft => ({
  enabled: feed.enabled,
  allowForwarded: feed.allowForwarded,
  sendersText: formatAllowedSenders(feed.allowedSenders),
});

export interface BankMailFeedDirtyFields {
  readonly enabled: boolean;
  readonly allowForwarded: boolean;
  readonly senders: boolean;
}

export const CLEAN_FEED_DIRTY_FIELDS: BankMailFeedDirtyFields = {
  enabled: false,
  allowForwarded: false,
  senders: false,
};

export const sameFeedDraft = ({
  left,
  right,
}: {
  readonly left: BankMailFeedDraft;
  readonly right: BankMailFeedDraft;
}): boolean =>
  left.enabled === right.enabled &&
  left.allowForwarded === right.allowForwarded &&
  left.sendersText === right.sendersText;

export const isOlderFeedRevision = ({
  incoming,
  current,
}: {
  readonly incoming: BankMailFeedView;
  readonly current: BankMailFeedView;
}): boolean =>
  current.id !== null &&
  (incoming.id === null || (incoming.id === current.id && incoming.revision < current.revision));

export const dirtyFieldsFromDiff = ({
  draft,
  server,
}: {
  readonly draft: BankMailFeedDraft;
  readonly server: BankMailFeedView;
}): BankMailFeedDirtyFields => ({
  enabled: draft.enabled !== server.enabled,
  allowForwarded: draft.allowForwarded !== server.allowForwarded,
  senders: !sameStringList(parseAllowedSenders(draft.sendersText), server.allowedSenders),
});

export const rebaseUntouchedDraft = ({
  draft,
  server,
  dirty,
}: {
  readonly draft: BankMailFeedDraft;
  readonly server: BankMailFeedView;
  readonly dirty: BankMailFeedDirtyFields;
}): BankMailFeedDraft => ({
  enabled: dirty.enabled ? draft.enabled : server.enabled,
  allowForwarded: dirty.allowForwarded ? draft.allowForwarded : server.allowForwarded,
  sendersText: dirty.senders ? draft.sendersText : formatAllowedSenders(server.allowedSenders),
});

/**
 * Overlays the local flags on a provisioned feed. An unprovisioned feed (`id: null`) is always
 * `enabled: false` (`UnprovisionedBankMailFeedView`), so it stays as the server sent it until the
 * PATCH that provisions it replies.
 */
export const mergeFeedWithDraft = ({
  server,
  draft,
}: {
  readonly server: BankMailFeedView;
  readonly draft: Pick<BankMailFeedDraft, "enabled" | "allowForwarded">;
}): BankMailFeedView =>
  server.id === null
    ? { ...server }
    : { ...server, enabled: draft.enabled, allowForwarded: draft.allowForwarded };

/** Allows toggle PATCHes even while allowedSenders is half-typed; blocks only invalid sender-only saves. */
export const canAutosaveFeedDraft = ({
  draft,
  server,
}: {
  readonly draft: BankMailFeedDraft;
  readonly server: BankMailFeedView | undefined;
}): boolean => {
  if (server === undefined) return areAllowedSendersValid(parseAllowedSenders(draft.sendersText));
  if (draft.enabled !== server.enabled || draft.allowForwarded !== server.allowForwarded) {
    return true;
  }
  const parsedSenders = parseAllowedSenders(draft.sendersText);
  return (
    sameStringList(parsedSenders, server.allowedSenders) || areAllowedSendersValid(parsedSenders)
  );
};

interface MutableFeedPatch {
  enabled?: boolean;
  allowForwarded?: boolean;
  allowedSenders?: ReadonlyArray<string>;
}

const emptyFeedPatch = (): MutableFeedPatch => ({});

/** Emits only changed feed fields; omits invalid allowedSenders so toggles are never blocked. */
export const diffFeedPatch = ({
  draft,
  server,
}: {
  readonly draft: BankMailFeedDraft;
  readonly server: BankMailFeedView | undefined;
}): UpdateBankMailFeedInput | null => {
  const parsedSenders = parseAllowedSenders(draft.sendersText);
  const sendersValid = areAllowedSendersValid(parsedSenders);
  if (server === undefined) {
    return sendersValid
      ? {
          enabled: draft.enabled,
          allowForwarded: draft.allowForwarded,
          allowedSenders: parsedSenders,
        }
      : { enabled: draft.enabled, allowForwarded: draft.allowForwarded };
  }
  const enabledChanged = draft.enabled !== server.enabled;
  const allowForwardedChanged = draft.allowForwarded !== server.allowForwarded;
  const sendersChanged = !sameStringList(parsedSenders, server.allowedSenders) && sendersValid;
  if (!(enabledChanged || allowForwardedChanged || sendersChanged)) return null;
  const patch = emptyFeedPatch();
  if (enabledChanged) patch.enabled = draft.enabled;
  if (allowForwardedChanged) patch.allowForwarded = draft.allowForwarded;
  if (sendersChanged) patch.allowedSenders = parsedSenders;
  return patch;
};
