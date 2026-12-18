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
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type PageCommand, RunApi } from "../../src/app/commands";
import * as Remote from "../../src/app/remote";
import { isSafeGmailApproveUrl, parseAllowedSenders } from "../../src/page/settings/bank-mail-feed";
import type { BankAccount } from "../../src/page/settings/models";
import * as Settings from "../../src/page/settings/settings";
import type { Markup } from "../../src/ui/html";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";

const DISABLED_TOGGLE_RE =
  /data-testid="bank-mail-toggle-enabled"[^>]*disabled|disabled[^>]*data-testid="bank-mail-toggle-enabled"/;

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

  test("updates forwarding settings and rotates address with confirmation through API", async () => {
    const { ctx, model } = loadedSettings("owner");
    let state = Settings.update(
      model,
      Settings.Message.SelectedBankMailFeed({ bankAccountId: ACCOUNT_CZK_ID }),
      ctx,
    ).model;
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
      revision: 3,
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
      });
    });

    try {
      const saveStep = Settings.update(state, Settings.Message.ClickedSaveBankMailFeed(), ctx);
      const saveReply = await run(commandNamed(saveStep.commands, "UpdateBankMailFeed"));
      expect(saveReply._tag).toBe("SavedBankMailFeed");
      expect(requests[0]?.method).toBe("PATCH");
      expect(requests[0]?.body).toEqual({
        allowForwarded: true,
        allowedSenders: ["faktury@firma.cz", "ucetni@gmail.com"],
      });

      const askRotate = Settings.update(
        saveStep.model,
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
    } finally {
      fetch.mockRestore();
    }
  });
});
