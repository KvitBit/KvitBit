import { describe, expect, test } from "bun:test";
import { BankAccountId, BankMailFeedId, type BankMailFeedView } from "@kvitbit/domain/contract";
import {
  areAllowedSendersValid,
  canAutosaveFeedDraft,
  diffFeedPatch,
  dirtyFieldsFromDiff,
  feedDraftFromView,
  isOlderFeedRevision,
  mergeFeedWithDraft,
  parseAllowedSenders,
  rebaseUntouchedDraft,
} from "../../src/view-models";

const SERVER_FEED: BankMailFeedView = {
  id: BankMailFeedId.make("0193a1a2-b3c4-7d5e-8f90-1234567890f1"),
  bankAccountId: BankAccountId.make("0193a1a2-b3c4-7d5e-8f90-1234567890d1"),
  configured: true,
  enabled: true,
  address: "bank.token12345678901234567890abcd@kvitbit.com",
  tokenEpoch: 1,
  allowForwarded: false,
  allowedSenders: ["faktury@firma.cz"],
  lastReceivedAt: null,
  lastOutcome: null,
  revision: 2,
};

const UNPROVISIONED_FEED: BankMailFeedView = {
  id: null,
  bankAccountId: SERVER_FEED.bankAccountId,
  configured: true,
  enabled: false,
  address: null,
  tokenEpoch: 0,
  allowForwarded: false,
  allowedSenders: [],
  lastReceivedAt: null,
  lastOutcome: null,
  revision: 0,
};

describe("bank-mail-feed view-model helpers", () => {
  test("parseAllowedSenders splits lines, commas, and semicolons, lowercases, and dedupes", () => {
    expect(parseAllowedSenders(" Faktury@Firma.cz,\n@gmail.com; faktury@firma.cz \n")).toEqual([
      "faktury@firma.cz",
      "@gmail.com",
    ]);
  });

  test("areAllowedSendersValid accepts emails and domains and rejects malformed entries", () => {
    expect(areAllowedSendersValid(["faktury@firma.cz", "@gmail.com", "firma.cz"])).toBe(true);
    expect(areAllowedSendersValid(["not-an-email"])).toBe(false);
    expect(areAllowedSendersValid(["faktury@firma.cz", "bad"])).toBe(false);
  });

  test("diffFeedPatch emits only changed fields and omits invalid senders on toggle", () => {
    const clean = feedDraftFromView(SERVER_FEED);
    expect(diffFeedPatch({ draft: clean, server: SERVER_FEED })).toBeNull();
    expect(diffFeedPatch({ draft: { ...clean, enabled: false }, server: SERVER_FEED })).toEqual({
      enabled: false,
    });
    expect(
      diffFeedPatch({
        draft: { ...clean, allowForwarded: true, sendersText: "half-typed" },
        server: SERVER_FEED,
      }),
    ).toEqual({ allowForwarded: true });
    expect(
      diffFeedPatch({
        draft: { ...clean, sendersText: "half-typed" },
        server: SERVER_FEED,
      }),
    ).toBeNull();
    expect(
      canAutosaveFeedDraft({ draft: { ...clean, sendersText: "half-typed" }, server: SERVER_FEED }),
    ).toBe(false);
    expect(
      canAutosaveFeedDraft({
        draft: { ...clean, enabled: false, sendersText: "half-typed" },
        server: SERVER_FEED,
      }),
    ).toBe(true);
  });

  test("isOlderFeedRevision rejects stale revisions for the same feed id", () => {
    expect(
      isOlderFeedRevision({
        incoming: { ...SERVER_FEED, revision: 1 },
        current: SERVER_FEED,
      }),
    ).toBe(true);
    expect(
      isOlderFeedRevision({
        incoming: { ...SERVER_FEED, revision: 2 },
        current: SERVER_FEED,
      }),
    ).toBe(false);
    expect(
      isOlderFeedRevision({
        incoming: UNPROVISIONED_FEED,
        current: SERVER_FEED,
      }),
    ).toBe(true);
  });

  test("rebaseUntouchedDraft adopts server updates for untouched fields while keeping dirty edits", () => {
    const nextServer: BankMailFeedView = {
      ...SERVER_FEED,
      enabled: true,
      allowForwarded: true,
      allowedSenders: ["new@firma.cz"],
      revision: 3,
    };
    const rebased = rebaseUntouchedDraft({
      draft: { enabled: false, allowForwarded: false, sendersText: "faktury@firma.cz" },
      server: nextServer,
      dirty: { enabled: true, allowForwarded: false, senders: false },
    });
    expect(rebased).toEqual({
      enabled: false,
      allowForwarded: true,
      sendersText: "new@firma.cz",
    });
    expect(dirtyFieldsFromDiff({ draft: rebased, server: nextServer })).toEqual({
      enabled: true,
      allowForwarded: false,
      senders: false,
    });
  });

  test("mergeFeedWithDraft overlays local flags onto server metadata", () => {
    const merged = mergeFeedWithDraft({
      server: SERVER_FEED,
      draft: { enabled: false, allowForwarded: true },
    });
    expect(merged.enabled).toBe(false);
    expect(merged.allowForwarded).toBe(true);
    expect(merged.address).toBe(SERVER_FEED.address);
    expect(merged.revision).toBe(SERVER_FEED.revision);
  });

  test("mergeFeedWithDraft keeps an unprovisioned feed disabled until its PATCH replies", () => {
    const merged = mergeFeedWithDraft({
      server: UNPROVISIONED_FEED,
      draft: { enabled: true, allowForwarded: true },
    });
    expect(merged).toEqual(UNPROVISIONED_FEED);
    expect(merged).not.toBe(UNPROVISIONED_FEED);
  });
});
