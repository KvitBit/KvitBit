import { describe, expect, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import {
  BankAccountId,
  BankMailFeedId,
  type BankMailFeedView,
  BankMailInboundLogId,
  type BankMailInboundLogView,
  BankMovementId,
  CurrencyCode,
} from "@kvitbit/domain/contract";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import type { Intent, IntentKind, LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type PageCommand, RunApi } from "../../src/app/commands";
import * as Remote from "../../src/app/remote";
import {
  bankMailFeedPatch,
  effectiveBankMailFeeds,
  findFeedForAccount,
  isSafeGmailApproveUrl,
  parseAllowedSenders,
} from "../../src/page/settings/bank-mail-feed";
import type { BankAccount } from "../../src/page/settings/models";
import * as Settings from "../../src/page/settings/settings";
import type { Markup } from "../../src/ui/html";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";
import { testRunApi } from "../support/local-store";

const DISABLED_TOGGLE_RE =
  /<button[^>]*data-testid="bank-mail-toggle-enabled"[^>]*\sdisabled(?=[\s=>])|<button[^>]*\sdisabled(?=[\s=>])[^>]*data-testid="bank-mail-toggle-enabled"/;

const renderText = async (view: (send: Send<Settings.Message>) => Markup): Promise<string> => {
  const fixture = Html.component({
    name: "BankMailFeedFixture",
    model: Schema.Null,
    message: Settings.Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, view(createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const isNamedOperation = Schema.is(Schema.Struct({ name: Schema.String }));
const operationName = (command: PageCommand<Settings.Message>) =>
  command._tag === "Effect" && command.name === RunApi.key && isNamedOperation(command.args)
    ? command.args.name
    : command.name;

const commandNamed = (
  commands: ReadonlyArray<PageCommand<Settings.Message>> | undefined,
  name: string,
) =>
  Option.getOrUndefined(
    Arr.findFirst(commands ?? [], (c) => operationName(c) === `Settings.${name}`),
  );

const route: Settings.Route = { _tag: "Settings", ws: WS, section: "bankAccounts" };
const ACCOUNT_CZK_ID = BankAccountId.make("0190a0a0-0000-7000-8000-000000000201");
const ACCOUNT_EUR_ID = BankAccountId.make("0190a0a0-0000-7000-8000-000000000202");

const ACCOUNTS: ReadonlyArray<BankAccount> = [
  {
    id: ACCOUNT_CZK_ID,
    name: "Fio CZK",
    iban: "CZ6520100000002401234567",
    bic: "FIOBCZPPXXX",
    currency: CurrencyCode.make("CZK"),
    isDefault: true,
    revision: 1,
  },
  {
    id: ACCOUNT_EUR_ID,
    name: "Fio EUR",
    iban: "CZ1220100000002909876543",
    bic: "FIOBCZPPXXX",
    currency: CurrencyCode.make("EUR"),
    isDefault: true,
    revision: 1,
  },
];

const ACTIVE_FEED: BankMailFeedView = {
  id: BankMailFeedId.make("0190a0a0-0000-7000-8000-000000000301"),
  bankAccountId: ACCOUNT_CZK_ID,
  configured: true,
  enabled: true,
  address: "bank.9f3a7c2e1b4d806f5a2c9e1d4b7a8c3e@kvitbit.com",
  tokenEpoch: 1,
  allowForwarded: true,
  allowedSenders: ["faktury@firma.cz"],
  lastReceivedAt: "2026-12-17T09:14:00Z",
  lastOutcome: "matched",
  revision: 2,
};

const UNCONFIGURED_FEED: BankMailFeedView = {
  id: null,
  bankAccountId: ACCOUNT_EUR_ID,
  configured: false,
  enabled: false,
  address: null,
  tokenEpoch: 0,
  allowForwarded: false,
  allowedSenders: [],
  lastReceivedAt: null,
  lastOutcome: null,
  revision: 0,
};

const GMAIL_VF_LOG: BankMailInboundLogView = {
  id: BankMailInboundLogId.make("0190a0a0-0000-7000-8000-000000000401"),
  bankAccountId: ACCOUNT_CZK_ID,
  receivedAt: "2026-12-17T09:14:00Z",
  fromAddress: "forwarding-noreply@google.com",
  subject: "Gmail Forwarding Confirmation",
  outcome: "forwarding_confirmation",
  bankProvider: null,
  authPassed: true,
  authDetail: "SPF pass · DKIM pass",
  errorCode: null,
  preview: null,
  forwardingConfirmation: {
    provider: "gmail",
    requesterEmail: "faktury@firma.cz",
    confirmationCode: "715115876",
    approveUrl: "https://mail-settings.google.com/mail/vf-AbC123456-xyz",
  },
  movementId: null,
};

const GMAIL_UF_LOG: BankMailInboundLogView = {
  ...GMAIL_VF_LOG,
  id: BankMailInboundLogId.make("0190a0a0-0000-7000-8000-000000000402"),
  forwardingConfirmation: {
    provider: "gmail",
    requesterEmail: "faktury@firma.cz",
    confirmationCode: "999999999",
    approveUrl: "https://mail-settings.google.com/mail/uf-CancelLink123",
  },
};

const AUTH_REJECTED_LOG: BankMailInboundLogView = {
  id: BankMailInboundLogId.make("0190a0a0-0000-7000-8000-000000000403"),
  bankAccountId: ACCOUNT_CZK_ID,
  receivedAt: "2026-12-16T16:42:00Z",
  fromAddress: "spoofed@example.invalid",
  subject: "FW: Fio banka",
  outcome: "auth_rejected",
  bankProvider: "fio",
  authPassed: false,
  authDetail: "SPF fail · DKIM fail",
  errorCode: "auth_failed",
  preview: null,
  forwardingConfirmation: null,
  movementId: BankMovementId.make("0190a0a0-0000-7000-8000-000000000501"),
};

const loadedSettings = (role: "owner" | "member" = "owner") => {
  const base = ctxFor({ route, locale: "en" });
  const ctx = { ...base, workspace: { ...DEMO_WORKSPACE, role } };
  const started = Settings.init(route, ctx);
  let model = Settings.update(
    started.model,
    Settings.Message.GotBankAccounts({
      seq: Remote.seqOf(started.model.bankAccounts),
      items: ACCOUNTS,
    }),
    ctx,
  ).model;
  model = Settings.update(
    model,
    Settings.Message.GotBankMailFeeds({
      seq: Remote.seqOf(started.model.bankMailFeeds),
      items: [ACTIVE_FEED, UNCONFIGURED_FEED],
    }),
    ctx,
  ).model;
  return { ctx, started, model };
};

describe("Bank Mail Feed settings UI (ADR-0015)", () => {
  test("strictly validates Gmail approve links (/mail/vf-... only, never /mail/uf-...)", () => {
    expect(isSafeGmailApproveUrl("https://mail-settings.google.com/mail/vf-AbC123")).toBe(true);
    expect(isSafeGmailApproveUrl("https://mail-settings.google.com/mail/uf-Cancel123")).toBe(false);
    expect(isSafeGmailApproveUrl("https://evil.example/mail/vf-AbC123")).toBe(false);
    expect(isSafeGmailApproveUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeGmailApproveUrl(null)).toBe(false);
    expect(parseAllowedSenders("a@b.cz,\n c@d.cz ; a@b.cz")).toEqual(["a@b.cz", "c@d.cz"]);
  });

  test("owner loads feeds and renders active address, copy/rotate, forwarding, and 14-day logs", async () => {
    const { ctx, started, model } = loadedSettings("owner");
    expect(Arr.map(started.commands ?? [], operationName)).toContain("Settings.LoadBankMailFeeds");

    const opened = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    );
    expect(Arr.map(opened.commands ?? [], operationName)).toContain("Settings.LoadBankMailLogs");

    const withLogs = Settings.update(
      opened.model,
      Settings.Message.GotBankMailLogs({
        seq: Remote.seqOf(opened.model.bankMailFeedPanel.logs),
        items: [GMAIL_VF_LOG, GMAIL_UF_LOG, AUTH_REJECTED_LOG],
      }),
      ctx,
    ).model;

    const html = await renderText((send) => Settings.view(withLogs, ctx, send));
    expect(html).toContain(ACTIVE_FEED.address ?? "");
    expect(html).toContain("faktury@firma.cz");
    expect(html).toContain("715115876");
    // Approve link rendered strictly for /mail/vf-... and never for /mail/uf-...
    expect(html).toContain("https://mail-settings.google.com/mail/vf-AbC123456-xyz");
    expect(html).not.toContain("/mail/uf-CancelLink123");
    expect(html).toContain("SPF/DKIM failed");
    expect(html).toContain("SPF/DKIM rejected");
  });

  test("disables enable button when feed.configured === false", async () => {
    const { ctx, model } = loadedSettings("owner");
    const opened = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_EUR_ID }),
      ctx,
    ).model;
    const html = await renderText((send) => Settings.view(opened, ctx, send));
    expect(html).toContain("Not configured on this server.");
    expect(html).toMatch(DISABLED_TOGGLE_RE);
  });

  test("member cannot load or manage Bank Mail Feeds", async () => {
    const { ctx, started, model } = loadedSettings("member");
    expect(Arr.map(started.commands ?? [], operationName)).not.toContain(
      "Settings.LoadBankMailFeeds",
    );
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).not.toContain("bank-mail-feed-panel");
  });

  test("optimistically toggles enabled without disabling button or showing a saved toast", async () => {
    const { ctx, model } = loadedSettings("owner");
    const opened = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;

    // Toggle off -> local state and table view flip immediately before PATCH runs,
    // while confirmed `model.bankMailFeeds` retains the server before-image.
    const toggled = Settings.update(
      opened,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    );
    expect(toggled.model.bankMailFeedPanel.enabled).toBe(false);
    expect(findFeedForAccount(effectiveBankMailFeeds(toggled.model), ACCOUNT_CZK_ID)?.enabled).toBe(
      false,
    );
    expect(
      findFeedForAccount(Remote.dataOf(toggled.model.bankMailFeeds) ?? [], ACCOUNT_CZK_ID)?.enabled,
    ).toBe(true);
    expect(toggled.model.bankMailFeedPanel.autosave.status._tag).toBe("Dirty");
    expect(commandNamed(toggled.commands, "BankMailFeedAutosave")).toBeDefined();

    const htmlBeforePatch = await renderText((send) => Settings.view(toggled.model, ctx, send));
    expect(htmlBeforePatch).not.toMatch(DISABLED_TOGGLE_RE);
    expect(htmlBeforePatch).not.toContain('data-testid="bank-mail-save"');

    // Debounce fires -> Saving; toggle button remains enabled and clickable
    const due = Settings.update(
      toggled.model,
      Settings.Message.BankMailFeedAutosaveDue({
        seq: toggled.model.bankMailFeedPanel.autosave.seq,
      }),
      ctx,
    );
    expect(due.model.bankMailFeedPanel.autosave.status._tag).toBe("Saving");
    const htmlWhileSaving = await renderText((send) => Settings.view(due.model, ctx, send));
    expect(htmlWhileSaving).not.toMatch(DISABLED_TOGGLE_RE);

    const requests: Array<{ readonly method: string; readonly body: unknown }> = [];
    const fetch = mockWire(async (req) => {
      const text = await req.text();
      requests.push({
        method: req.method,
        body: Option.getOrNull(Schema.decodeOption(Schema.fromJsonString(Schema.Unknown))(text)),
      });
      return Response.json({ ...ACTIVE_FEED, enabled: false, revision: 3 });
    });

    try {
      const reply = await run(commandNamed(due.commands, "UpdateBankMailFeed"));
      expect(reply._tag).toBe("SavedBankMailFeed");
      expect(requests[0]?.method).toBe("PATCH");
      expect(requests[0]?.body).toEqual({ enabled: false });

      const settled = Settings.update(due.model, reply, ctx);
      expect(settled.outMessage).toBeUndefined();
      expect(settled.model.bankMailFeedPanel.autosave.status._tag).toBe("Saved");
      expect(settled.model.bankMailFeedPanel.enabled).toBe(false);
      expect(
        findFeedForAccount(Remote.dataOf(settled.model.bankMailFeeds) ?? [], ACCOUNT_CZK_ID)
          ?.enabled,
      ).toBe(false);
    } finally {
      fetch.mockRestore();
    }
  });

  test("preserves latest local toggle during rapid consecutive toggles and sends trailing PATCH", async () => {
    const { ctx, model } = loadedSettings("owner");
    const opened = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;

    // 1. Toggle OFF and start PATCH #1
    const off = Settings.update(
      opened,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    );
    const seq1 = off.model.bankMailFeedPanel.autosave.seq;
    const inflight = Settings.update(
      off.model,
      Settings.Message.BankMailFeedAutosaveDue({ seq: seq1 }),
      ctx,
    );
    expect(inflight.model.bankMailFeedPanel.autosave.status._tag).toBe("Saving");

    // 2. While PATCH #1 is in flight, user toggles back ON
    const backOn = Settings.update(
      inflight.model,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: true }),
      ctx,
    );
    expect(backOn.model.bankMailFeedPanel.enabled).toBe(true);
    expect(findFeedForAccount(effectiveBankMailFeeds(backOn.model), ACCOUNT_CZK_ID)?.enabled).toBe(
      true,
    );

    // 3. PATCH #1 (enabled: false) returns -> local enabled stays true & trailing PATCH #2 is emitted
    const afterFirst = Settings.update(
      backOn.model,
      Settings.Message.SavedBankMailFeed({
        seq: seq1,
        feed: { ...ACTIVE_FEED, enabled: false, revision: 3 },
      }),
      ctx,
    );
    expect(afterFirst.outMessage).toBeUndefined();
    expect(afterFirst.model.bankMailFeedPanel.enabled).toBe(true);
    expect(
      findFeedForAccount(effectiveBankMailFeeds(afterFirst.model), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(true);
    expect(afterFirst.model.bankMailFeedPanel.autosave.status._tag).toBe("Saving");

    const requests: Array<{ readonly body: unknown }> = [];
    const fetch = mockWire(async (req) => {
      const text = await req.text();
      requests.push({
        body: Option.getOrNull(Schema.decodeOption(Schema.fromJsonString(Schema.Unknown))(text)),
      });
      return Response.json({ ...ACTIVE_FEED, enabled: true, revision: 4 });
    });

    try {
      const secondReply = await run(commandNamed(afterFirst.commands, "UpdateBankMailFeed"));
      expect(secondReply._tag).toBe("SavedBankMailFeed");
      expect(requests[0]?.body).toEqual({ enabled: true });
      const done = Settings.update(afterFirst.model, secondReply, ctx);
      expect(done.outMessage).toBeUndefined();
      expect(done.model.bankMailFeedPanel.autosave.status._tag).toBe("Saved");
      expect(done.model.bankMailFeedPanel.enabled).toBe(true);
    } finally {
      fetch.mockRestore();
    }
  });

  test("autosaves forwarding settings on toggle and blur without toast, and rotates address with confirmation", async () => {
    const { ctx, model } = loadedSettings("owner");
    let state = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;

    // Toggle allowForwarded -> optimistic update + discrete autosave schedule
    const forwardedOff = Settings.update(
      state,
      Settings.Message.ToggledBankMailForwarded({ checked: false }),
      ctx,
    );
    expect(forwardedOff.model.bankMailFeedPanel.allowForwarded).toBe(false);
    expect(
      findFeedForAccount(effectiveBankMailFeeds(forwardedOff.model), ACCOUNT_CZK_ID)
        ?.allowForwarded,
    ).toBe(false);
    state = Settings.update(
      forwardedOff.model,
      Settings.Message.ToggledBankMailForwarded({ checked: true }),
      ctx,
    ).model;

    // Edit senders and blur -> flushes autosave with only changed fields
    state = Settings.update(
      state,
      Settings.Message.ChangedBankMailSenders({ value: "faktury@firma.cz\nucetni@gmail.com" }),
      ctx,
    ).model;

    const requests: Array<{
      readonly url: string;
      readonly method: string;
      readonly body: unknown;
    }> = [];
    const rotatedFeed: BankMailFeedView = {
      ...ACTIVE_FEED,
      address: "bank.rotatedtoken1234567890abcdef@kvitbit.com",
      tokenEpoch: 2,
      revision: 4,
    };
    const fetch = mockWire(async (req) => {
      const text = await req.text();
      requests.push({
        url: req.url,
        method: req.method,
        body:
          text === ""
            ? null
            : Option.getOrNull(Schema.decodeOption(Schema.fromJsonString(Schema.Unknown))(text)),
      });
      if (Str.endsWith("/rotate")(req.url)) return Response.json(rotatedFeed);
      return Response.json({
        ...ACTIVE_FEED,
        allowedSenders: ["faktury@firma.cz", "ucetni@gmail.com"],
        revision: 3,
      });
    });

    try {
      const saveStep = Settings.update(state, Settings.Message.BlurredBankMailSenders(), ctx);
      const saveReply = await run(commandNamed(saveStep.commands, "UpdateBankMailFeed"));
      expect(saveReply._tag).toBe("SavedBankMailFeed");
      expect(requests[0]?.method).toBe("PATCH");
      expect(requests[0]?.body).toEqual({
        allowedSenders: ["faktury@firma.cz", "ucetni@gmail.com"],
      });
      const saved = Settings.update(saveStep.model, saveReply, ctx);
      expect(saved.outMessage).toBeUndefined();
      expect(saved.model.bankMailFeedPanel.autosave.status._tag).toBe("Saved");

      const askRotate = Settings.update(
        saved.model,
        Settings.Message.ClickedAskRotateBankMail(),
        ctx,
      );
      expect(askRotate.model.bankMailFeedPanel.rotateDialog).toEqual({ _tag: "Confirming" });
      const confirmRotate = Settings.update(
        askRotate.model,
        Settings.Message.ClickedConfirmRotateBankMail(),
        ctx,
      );
      const rotateReply = await run(commandNamed(confirmRotate.commands, "RotateBankMailFeed"));
      expect(rotateReply._tag).toBe("RotatedBankMailFeed");
      const finalRes = Settings.update(confirmRotate.model, rotateReply, ctx);
      expect(finalRes.outMessage?._tag).toBe("Toast");
      const html = await renderText((send) => Settings.view(finalRes.model, ctx, send));
      expect(html).toContain("bank.rotatedtoken1234567890abcdef@kvitbit.com");

      // A stale PATCH reply with an older revision must NOT overwrite the rotated address
      const afterStalePatch = Settings.update(
        finalRes.model,
        Settings.Message.SavedBankMailFeed({
          seq: 99,
          feed: { ...ACTIVE_FEED, revision: 3 },
        }),
        ctx,
      );
      expect(
        findFeedForAccount(Remote.dataOf(afterStalePatch.model.bankMailFeeds) ?? [], ACCOUNT_CZK_ID)
          ?.address,
      ).toBe("bank.rotatedtoken1234567890abcdef@kvitbit.com");
    } finally {
      fetch.mockRestore();
    }
  });

  test("omits invalid half-typed senders when toggling enabled, rolls back table on failure, and retries", async () => {
    const { ctx, model } = loadedSettings("owner");
    let state = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;

    // Half-typed sender alone produces null patch (ValidationError)
    state = Settings.update(
      state,
      Settings.Message.ChangedBankMailSenders({ value: "half-typed" }),
      ctx,
    ).model;
    expect(bankMailFeedPatch({ panel: state.bankMailFeedPanel, server: ACTIVE_FEED })).toBeNull();

    // Toggling enabled while sender is half-typed emits only enabled so toggle is never blocked
    const toggled = Settings.update(
      state,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    );
    expect(
      bankMailFeedPatch({ panel: toggled.model.bankMailFeedPanel, server: ACTIVE_FEED }),
    ).toEqual({
      enabled: false,
    });

    // Trigger write, fail it -> table rolls back to server before-image; closing and reopening shows true Clean
    const saving = Settings.update(
      toggled.model,
      Settings.Message.BankMailFeedAutosaveDue({
        seq: toggled.model.bankMailFeedPanel.autosave.seq,
      }),
      ctx,
    );
    const failFetch = mockWire(async () =>
      Response.json({ message: "Server error" }, { status: 500 }),
    );
    let failReply: Settings.Message;
    try {
      failReply = await run(commandNamed(saving.commands, "UpdateBankMailFeed"));
    } finally {
      failFetch.mockRestore();
    }
    expect(failReply._tag).toBe("FailedBankMailFeedSave");

    const failed = Settings.update(saving.model, failReply, ctx);
    expect(failed.model.bankMailFeedPanel.autosave.status._tag).toBe("Failed");
    expect(failed.model.actionFailure).not.toBeNull();
    expect(findFeedForAccount(effectiveBankMailFeeds(failed.model), ACCOUNT_CZK_ID)?.enabled).toBe(
      true,
    );
    const failedHtml = await renderText((send) => Settings.view(failed.model, ctx, send));
    expect(failedHtml).toContain('data-testid="autosave-retry"');

    // Closing and reopening after a failure restores server-confirmed state with no stale false
    const closedAfterFail = Settings.update(
      failed.model,
      Settings.Message.ClosedBankMailFeed(),
      ctx,
    );
    expect(
      findFeedForAccount(effectiveBankMailFeeds(closedAfterFail.model), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(true);
    const reopened = Settings.update(
      closedAfterFail.model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    );
    expect(reopened.model.bankMailFeedPanel.enabled).toBe(true);
    expect(reopened.model.bankMailFeedPanel.autosave.status._tag).toBe("Clean");

    const retried = Settings.update(failed.model, Settings.Message.ClickedRetryBankMailFeed(), ctx);
    expect(retried.model.bankMailFeedPanel.autosave.status._tag).toBe("Saving");
    expect(commandNamed(retried.commands, "UpdateBankMailFeed")).toBeDefined();
  });

  test("handles close/switch flush failure rollback, trailing toggle after close, same-account reselect, and GotBankMailFeeds during load", async () => {
    const { ctx, model } = loadedSettings("owner");
    const opened = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;

    // 1. Toggle while dirty, then reselect same account -> no-op, preserves pending edit
    const dirty = Settings.update(
      opened,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    );
    const reselected = Settings.update(
      dirty.model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    );
    expect(reselected.model).toBe(dirty.model);

    // 2. Close within 150ms -> flushes PATCH; if flush fails, rolls back table badge and sets actionFailure
    const closedDirty = Settings.update(dirty.model, Settings.Message.ClosedBankMailFeed(), ctx);
    expect(closedDirty.model.bankMailFeedPanel.selectedAccountId).toBeNull();
    expect(
      findFeedForAccount(effectiveBankMailFeeds(closedDirty.model), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(false);
    const flushCmd = commandNamed(closedDirty.commands, "UpdateBankMailFeed");
    expect(flushCmd).toBeDefined();

    const failFetch = mockWire(async () =>
      Response.json({ message: "Server error" }, { status: 500 }),
    );
    let flushFailReply: Settings.Message;
    try {
      flushFailReply = await run(flushCmd);
    } finally {
      failFetch.mockRestore();
    }
    const afterFlushFail = Settings.update(closedDirty.model, flushFailReply, ctx);
    expect(afterFlushFail.model.actionFailure).not.toBeNull();
    expect(
      findFeedForAccount(effectiveBankMailFeeds(afterFlushFail.model), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(true);

    // 3. Toggle -> PATCH #1 in flight -> toggle back (trailing) -> switch account -> first reply triggers trailing PATCH #2 with { enabled: true } AND preserves open EUR timer
    const step1 = Settings.update(
      opened,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    );
    const seq1 = step1.model.bankMailFeedPanel.autosave.seq;
    const inflight = Settings.update(
      step1.model,
      Settings.Message.BankMailFeedAutosaveDue({ seq: seq1 }),
      ctx,
    );
    const trailingOn = Settings.update(
      inflight.model,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: true }),
      ctx,
    );
    const switched = Settings.update(
      trailingOn.model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_EUR_ID }),
      ctx,
    );
    expect(switched.model.bankMailFeedPanel.selectedAccountId).toBe(ACCOUNT_EUR_ID);
    const eurToggled = Settings.update(
      switched.model,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_EUR_ID, enabled: true }),
      ctx,
    );
    const eurTimerSeq = eurToggled.model.bankMailFeedPanel.autosave.seq;
    const afterFirstReply = Settings.update(
      eurToggled.model,
      Settings.Message.SavedBankMailFeed({
        seq: seq1,
        feed: { ...ACTIVE_FEED, enabled: false, revision: 3 },
      }),
      ctx,
    );
    const trailingCmd = commandNamed(afterFirstReply.commands, "UpdateBankMailFeed");
    expect(trailingCmd).toBeDefined();
    expect(
      findFeedForAccount(effectiveBankMailFeeds(afterFirstReply.model), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(true);

    // Assert follow-up body is strictly { enabled: true }
    const followUpBodies: Array<unknown> = [];
    const followUpFetch = mockWire(async (req) => {
      const text = await req.text();
      followUpBodies.push(
        Option.getOrNull(Schema.decodeOption(Schema.fromJsonString(Schema.Unknown))(text)),
      );
      return Response.json({ ...ACTIVE_FEED, enabled: true, revision: 4 });
    });
    try {
      await run(trailingCmd);
    } finally {
      followUpFetch.mockRestore();
    }
    expect(followUpBodies).toEqual([{ enabled: true }]);

    // EUR's pending debounce timer must NOT be invalidated by CZK's follow-up save
    expect(afterFirstReply.model.bankMailFeedPanel.autosave.seq).toBe(eurTimerSeq);
    const eurDue = Settings.update(
      afterFirstReply.model,
      Settings.Message.BankMailFeedAutosaveDue({ seq: eurTimerSeq }),
      ctx,
    );
    expect(eurDue.model.bankMailFeedPanel.autosave.status._tag).toBe("Saving");
    expect(commandNamed(eurDue.commands, "UpdateBankMailFeed")).toBeDefined();

    // 4. Real GotBankMailFeeds arriving while a refresh load is pending preserves active local toggle
    const reloadingFeeds = Remote.load(dirty.model.bankMailFeeds);
    const whileReloading: Settings.Model = { ...dirty.model, bankMailFeeds: reloadingFeeds };
    const refreshed = Settings.update(
      whileReloading,
      Settings.Message.GotBankMailFeeds({
        seq: Remote.seqOf(reloadingFeeds),
        items: [ACTIVE_FEED, UNCONFIGURED_FEED],
      }),
      ctx,
    );
    expect(refreshed.model).not.toBe(whileReloading);
    expect(refreshed.model.bankMailFeedPanel.enabled).toBe(false);
    expect(
      findFeedForAccount(effectiveBankMailFeeds(refreshed.model), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(false);
  });

  test("reattaches in-flight detached save on reopen so senders and newer toggles are never undone", () => {
    const { ctx, model } = loadedSettings("owner");
    const opened = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;

    // Path 1: edit senders -> close (flushes PATCH) -> reopen before reply -> reply settles -> next toggle sends only { enabled: false }
    const edited = Settings.update(
      opened,
      Settings.Message.ChangedBankMailSenders({ value: "a@b.cz\nc@d.cz" }),
      ctx,
    ).model;
    const sendersSeq = edited.bankMailFeedPanel.autosave.seq;
    const closed = Settings.update(edited, Settings.Message.ClosedBankMailFeed(), ctx);
    expect(commandNamed(closed.commands, "UpdateBankMailFeed")).toBeDefined();

    const reopened = Settings.update(
      closed.model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;
    expect(reopened.bankMailFeedPanel.allowedSendersText).toBe("a@b.cz\nc@d.cz");
    expect(reopened.bankMailFeedPanel.autosave.status._tag).toBe("Saving");

    const settled = Settings.update(
      reopened,
      Settings.Message.SavedBankMailFeed({
        seq: sendersSeq,
        feed: { ...ACTIVE_FEED, allowedSenders: ["a@b.cz", "c@d.cz"], revision: 3 },
      }),
      ctx,
    ).model;
    expect(settled.bankMailFeedPanel.allowedSendersText).toBe("a@b.cz\nc@d.cz");
    expect(settled.bankMailFeedPanel.autosave.status._tag).toBe("Saved");

    const toggledOff = Settings.update(
      settled,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    ).model;
    const confirmedNow = findFeedForAccount(
      Remote.dataOf(toggledOff.bankMailFeeds) ?? [],
      ACCOUNT_CZK_ID,
    );
    expect(
      bankMailFeedPatch({ panel: toggledOff.bankMailFeedPanel, server: confirmedNow }),
    ).toEqual({ enabled: false });

    // Path 2: forwarding off (save 1 starts) -> forwarding back on (trailing) -> switch EUR -> back to CZK -> forwarding off -> save 1 reply must NOT resend { allowForwarded: true }
    const fwdOff = Settings.update(
      opened,
      Settings.Message.ToggledBankMailForwarded({ checked: false }),
      ctx,
    ).model;
    const fwdSeq = fwdOff.bankMailFeedPanel.autosave.seq;
    const fwdInFlight = Settings.update(
      fwdOff,
      Settings.Message.BankMailFeedAutosaveDue({ seq: fwdSeq }),
      ctx,
    ).model;
    const fwdBackOn = Settings.update(
      fwdInFlight,
      Settings.Message.ToggledBankMailForwarded({ checked: true }),
      ctx,
    ).model;
    const toEur = Settings.update(
      fwdBackOn,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_EUR_ID }),
      ctx,
    ).model;
    const backToCzk = Settings.update(
      toEur,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;
    const fwdOffAgain = Settings.update(
      backToCzk,
      Settings.Message.ToggledBankMailForwarded({ checked: false }),
      ctx,
    ).model;
    const afterFirstFwdReply = Settings.update(
      fwdOffAgain,
      Settings.Message.SavedBankMailFeed({
        seq: fwdSeq,
        feed: { ...ACTIVE_FEED, allowForwarded: false, revision: 3 },
      }),
      ctx,
    );
    expect(commandNamed(afterFirstFwdReply.commands, "UpdateBankMailFeed")).toBeUndefined();
    expect(afterFirstFwdReply.model.bankMailFeedPanel.allowForwarded).toBe(false);
    expect(afterFirstFwdReply.model.bankMailFeedPanel.autosave.status._tag).toBe("Saved");
  });

  test("RemovedBank preserves other accounts' detached saves, keeps seq monotonic, and supports negative-seq reattach and failure retry", async () => {
    const { ctx, model } = loadedSettings("owner");
    const openedCzk = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;
    const offCzk = Settings.update(
      openedCzk,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    ).model;
    const firstSeq = offCzk.bankMailFeedPanel.autosave.seq;
    const savingCzk = Settings.update(
      offCzk,
      Settings.Message.BankMailFeedAutosaveDue({ seq: firstSeq }),
      ctx,
    ).model;
    const backOnCzk = Settings.update(
      savingCzk,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: true }),
      ctx,
    ).model;
    const onEur = Settings.update(
      backOnCzk,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_EUR_ID }),
      ctx,
    ).model;

    // Removing the selected EUR account must not wipe CZK's detached save or reset autosave.seq.
    const afterRemove = Settings.update(
      onEur,
      Settings.Message.RemovedBank({ id: ACCOUNT_EUR_ID }),
      ctx,
    ).model;
    expect(afterRemove.bankMailFeedPanel.selectedAccountId).toBeNull();
    expect(afterRemove.bankMailFeedPanel.autosave.seq).toBeGreaterThan(firstSeq);
    expect(afterRemove.bankMailFeedPanel.detachedSaves.length).toBe(1);

    // First reply for CZK triggers the negative-seq follow-up PATCH { enabled: true }.
    const afterFirstReply = Settings.update(
      afterRemove,
      Settings.Message.SavedBankMailFeed({
        seq: firstSeq,
        feed: { ...ACTIVE_FEED, enabled: false, revision: 3 },
      }),
      ctx,
    );
    const followUpCmd = commandNamed(afterFirstReply.commands, "UpdateBankMailFeed");
    expect(followUpCmd).toBeDefined();
    expect(afterFirstReply.model.bankMailFeedPanel.detachedSaves[0]?.seq).toBe(-1);

    // Reopening CZK while the negative-seq follow-up is in flight reattaches it.
    const reopenedNeg = Settings.update(
      afterFirstReply.model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;
    expect(reopenedNeg.bankMailFeedPanel.autosave.status).toEqual({
      _tag: "Saving",
      seq: -1,
      trailing: "None",
    });

    // If the reattached save fails, the panel enters Failed, the table rolls back, and Retry resends.
    let followUpBody: unknown = null;
    const failFetch = mockWire(async (req) => {
      const text = await req.text();
      followUpBody = Option.getOrNull(
        Schema.decodeOption(Schema.fromJsonString(Schema.Unknown))(text),
      );
      return Response.json({ message: "Server error" }, { status: 500 });
    });
    let failReply: Settings.Message;
    try {
      failReply = await run(followUpCmd);
    } finally {
      failFetch.mockRestore();
    }
    expect(followUpBody).toEqual({ enabled: true });
    expect(failReply._tag).toBe("FailedBankMailFeedSave");

    const failedReattach = Settings.update(reopenedNeg, failReply, ctx).model;
    expect(failedReattach.bankMailFeedPanel.autosave.status._tag).toBe("Failed");
    expect(
      findFeedForAccount(effectiveBankMailFeeds(failedReattach), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(false);

    const retried = Settings.update(
      failedReattach,
      Settings.Message.ClickedRetryBankMailFeed(),
      ctx,
    );
    expect(commandNamed(retried.commands, "UpdateBankMailFeed")).toBeDefined();
    const retrySeq = retried.model.bankMailFeedPanel.autosave.seq;
    expect(retrySeq).toBeGreaterThan(firstSeq);

    // An unrelated stale reply for firstSeq cannot falsely settle the new save.
    const afterStaleReply = Settings.update(
      retried.model,
      Settings.Message.SavedBankMailFeed({
        seq: firstSeq,
        feed: { ...ACTIVE_FEED, enabled: false, revision: 3 },
      }),
      ctx,
    ).model;
    expect(afterStaleReply.bankMailFeedPanel.autosave.status._tag).toBe("Saving");

    const settledRetry = Settings.update(
      afterStaleReply,
      Settings.Message.SavedBankMailFeed({
        seq: retrySeq,
        feed: { ...ACTIVE_FEED, enabled: true, revision: 4 },
      }),
      ctx,
    ).model;
    expect(settledRetry.bankMailFeedPanel.autosave.status._tag).toBe("Saved");
    expect(findFeedForAccount(effectiveBankMailFeeds(settledRetry), ACCOUNT_CZK_ID)?.enabled).toBe(
      true,
    );
  });

  test("queues offline feed updates into WaitingToSync without rolling back optimistic flags, including detached trailing saves", async () => {
    const { ctx, model } = loadedSettings("owner");
    const queuedIntent = (kind: IntentKind, id: string): Intent => ({
      id,
      kind,
      scope: { _tag: "Workspace", userId: "user-1", workspaceId: DEMO_WORKSPACE.id },
      aggregate: `bankMailFeed:${ACCOUNT_CZK_ID}`,
      target: null,
      requestKey: `key-${id}`,
      expectedRevision: null,
      payload: {},
      attempts: 0,
      firstSentAt: null,
      createdAt: 0,
      seq: 0,
      state: { _tag: "Queued" },
    });
    const recorded: Array<{ readonly kind: string; readonly input: unknown }> = [];
    const store: Partial<LocalStoreService> = {
      write: (kind, input) => {
        recorded.push({ kind, input });
        return Effect.succeed({
          _tag: "Queued",
          intent: queuedIntent(kind, `intent-${recorded.length}`),
        });
      },
    };
    const runQueued = (command: PageCommand<Settings.Message> | undefined) => {
      if (command?._tag !== "Effect") throw new Error("Expected Effect command");
      return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi({ store }))));
    };

    const opened = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;
    const toggled = Settings.update(
      opened,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    );
    const saving = Settings.update(
      toggled.model,
      Settings.Message.BankMailFeedAutosaveDue({
        seq: toggled.model.bankMailFeedPanel.autosave.seq,
      }),
      ctx,
    );
    const queuedReply = await runQueued(commandNamed(saving.commands, "UpdateBankMailFeed"));
    expect(queuedReply._tag).toBe("QueuedBankMailFeedSave");
    expect(recorded[0]).toEqual({
      kind: "bankMovements.updateFeed",
      input: {
        workspaceId: DEMO_WORKSPACE.id,
        bankAccountId: ACCOUNT_CZK_ID,
        payload: { enabled: false },
      },
    });

    const waiting = Settings.update(saving.model, queuedReply, ctx);
    expect(waiting.model.bankMailFeedPanel.autosave.status).toEqual({
      _tag: "WaitingToSync",
      reason: "Queued",
    });
    expect(waiting.model.bankMailFeedPanel.enabled).toBe(false);
    expect(waiting.model.actionFailure).toBeNull();
    expect(findFeedForAccount(effectiveBankMailFeeds(waiting.model), ACCOUNT_CZK_ID)?.enabled).toBe(
      false,
    );
    const waitingHtml = await renderText((send) => Settings.view(waiting.model, ctx, send));
    expect(waitingHtml).toContain('data-autosave="WaitingToSync"');

    // Closing and reopening while WaitingToSync keeps optimistic flags without rolling back
    const closedWaiting = Settings.update(
      waiting.model,
      Settings.Message.ClosedBankMailFeed(),
      ctx,
    ).model;
    expect(findFeedForAccount(effectiveBankMailFeeds(closedWaiting), ACCOUNT_CZK_ID)?.enabled).toBe(
      false,
    );
    const reopenedWaiting = Settings.update(
      closedWaiting,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;
    expect(reopenedWaiting.bankMailFeedPanel.enabled).toBe(false);
    expect(reopenedWaiting.bankMailFeedPanel.autosave.status).toEqual({
      _tag: "WaitingToSync",
      reason: "Queued",
    });

    // Detached save with trailing edit returning Queued enqueues follow-up write without losing intent
    const detachedStart = Settings.update(
      opened,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: false }),
      ctx,
    ).model;
    const seq1 = detachedStart.bankMailFeedPanel.autosave.seq;
    const detachedInFlight = Settings.update(
      detachedStart,
      Settings.Message.BankMailFeedAutosaveDue({ seq: seq1 }),
      ctx,
    ).model;
    const detachedTrailing = Settings.update(
      detachedInFlight,
      Settings.Message.ToggledBankMailEnabled({ bankAccountId: ACCOUNT_CZK_ID, enabled: true }),
      ctx,
    ).model;
    const switchedOut = Settings.update(
      detachedTrailing,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_EUR_ID }),
      ctx,
    ).model;
    const afterDetachedQueued = Settings.update(
      switchedOut,
      Settings.Message.QueuedBankMailFeedSave({
        bankAccountId: ACCOUNT_CZK_ID,
        seq: seq1,
        edit: {
          intentId: "intent-detached-1",
          kind: "bankMovements.updateFeed",
          targetId: ACCOUNT_CZK_ID,
          attention: false,
        },
      }),
      ctx,
    );
    const followUpCmd = commandNamed(afterDetachedQueued.commands, "UpdateBankMailFeed");
    expect(followUpCmd).toBeDefined();
    expect(
      findFeedForAccount(effectiveBankMailFeeds(afterDetachedQueued.model), ACCOUNT_CZK_ID)
        ?.enabled,
    ).toBe(true);
    const followUpReply = await runQueued(followUpCmd);
    expect(followUpReply._tag).toBe("QueuedBankMailFeedSave");
    const afterFollowUpQueued = Settings.update(
      afterDetachedQueued.model,
      followUpReply,
      ctx,
    ).model;
    expect(
      findFeedForAccount(effectiveBankMailFeeds(afterFollowUpQueued), ACCOUNT_CZK_ID)?.enabled,
    ).toBe(true);
    expect(afterFollowUpQueued.actionFailure).toBeNull();

    // Once the outbox drains (GotPending reports no queued feed intents), the detached overlay is
    // pruned and feeds reload so confirmed server state replaces it.
    const afterDrained = Settings.update(
      afterFollowUpQueued,
      Settings.Message.GotPending({ seq: afterFollowUpQueued.pendingSeq, pending: [] }),
      ctx,
    );
    expect(afterDrained.model.bankMailFeedPanel.detachedSaves).toEqual([]);
    expect(commandNamed(afterDrained.commands, "LoadBankMailFeeds")).toBeDefined();
  });
});
