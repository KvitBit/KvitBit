import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  BankAccountId,
  BankMailFeedId,
  BankMailInboundLogId,
  UpdateBankMailFeedInput,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { Linking } from "react-native";
import { ApiProvider } from "../../runtime/api-provider-view";
import { SessionProvider } from "../../session/session-provider";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { eventually } from "../../testing/eventually";
import { lookupResponse } from "../../testing/lookups";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { uiShim } from "../documents/test-ui-shim";
import { isSafeGmailApproveUrl, parseAllowedSenders } from "./bank-mail-feed-model";

const realUi = { ...(await import("../../ui")) };
const { BankAccountsSection } = await import("./bank-accounts-section");

const WS_ID = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab");
const ACC_ID = BankAccountId.make("0193a1a2-b3c4-7d5e-8f90-1234567890d1");
const FEED_ID = BankMailFeedId.make("0193a1a2-b3c4-7d5e-8f90-1234567890f1");
const LOG_CONFIRM = BankMailInboundLogId.make("0193a1a2-b3c4-7d5e-8f90-1234567890e1");
const LOG_UNSAFE = BankMailInboundLogId.make("0193a1a2-b3c4-7d5e-8f90-1234567890e2");
const TRAILING_SLASH = /\/$/;

const SAFE_APPROVE_URL = "https://mail-settings.google.com/mail/vf-abc123_XYZ?hl=en";
const UNSAFE_CANCEL_URL = "https://mail-settings.google.com/mail/uf-cancel123";

const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("bank-mail-feed model", () => {
  test("isSafeGmailApproveUrl allows only https Google /mail/vf- links", () => {
    expect(isSafeGmailApproveUrl(SAFE_APPROVE_URL)).toBe(true);
    expect(isSafeGmailApproveUrl("https://mail.google.com/mail/vf-12345")).toBe(true);
    expect(isSafeGmailApproveUrl("https://isolated.mail.google.com/mail/vf-99")).toBe(true);
    expect(isSafeGmailApproveUrl(UNSAFE_CANCEL_URL)).toBe(false);
    expect(isSafeGmailApproveUrl("http://mail-settings.google.com/mail/vf-123")).toBe(false);
    expect(isSafeGmailApproveUrl("https://evil.example/mail/vf-123")).toBe(false);
    expect(isSafeGmailApproveUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeGmailApproveUrl(null)).toBe(false);
  });

  test("parseAllowedSenders splits lines/commas, lowercases, and deduplicates", () => {
    expect(parseAllowedSenders(" Faktury@Firma.cz,\n@gmail.com; faktury@firma.cz \n")).toEqual([
      "faktury@firma.cz",
      "@gmail.com",
    ]);
  });
});

describe("Bank Mail Feed settings panel", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;
  let feedState: {
    id: BankMailFeedId | null;
    bankAccountId: BankAccountId;
    configured: boolean;
    enabled: boolean;
    address: string | null;
    tokenEpoch: number;
    allowForwarded: boolean;
    allowedSenders: string[];
    lastReceivedAt: string | null;
    lastOutcome: null;
    revision: number;
  };
  let patchBodies: Array<unknown> = [];
  let rotated = 0;

  beforeAll(() => {
    mock.module("../../ui", () => uiShim);
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH, "")(url.pathname);
        if (path === `/api/v1/workspaces/${WS_ID}/lookups` && req.method === "GET") {
          return lookupResponse({
            bankAccounts: [
              {
                id: ACC_ID,
                revision: 1,
                name: "Fio CZK",
                iban: "CZ6520100000002401234567",
                bic: "FIOBCZPP",
                currency: "CZK",
                isDefault: true,
              },
            ],
          });
        }
        if (path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds` && req.method === "GET") {
          return Response.json([feedState]);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_ID}` &&
          req.method === "GET"
        ) {
          return Response.json(feedState);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_ID}` &&
          req.method === "PATCH"
        ) {
          const decoded = Option.getOrUndefined(
            Schema.decodeUnknownOption(UpdateBankMailFeedInput)(await req.json()),
          );
          patchBodies.push(decoded);
          feedState = {
            ...feedState,
            enabled: decoded?.enabled ?? feedState.enabled,
            allowForwarded: decoded?.allowForwarded ?? feedState.allowForwarded,
            allowedSenders:
              decoded?.allowedSenders === undefined
                ? feedState.allowedSenders
                : [...decoded.allowedSenders],
            revision: feedState.revision + 1,
          };
          return Response.json(feedState);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_ID}/rotate` &&
          req.method === "POST"
        ) {
          rotated += 1;
          feedState = {
            ...feedState,
            tokenEpoch: feedState.tokenEpoch + 1,
            address: "bank.rotatedtoken99@mail.kvitbit.com",
            revision: feedState.revision + 1,
          };
          return Response.json(feedState);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_ID}/logs` &&
          req.method === "GET"
        ) {
          return Response.json({
            items: [
              {
                id: LOG_CONFIRM,
                bankAccountId: ACC_ID,
                receivedAt: "2026-12-17T09:14:00.000Z",
                fromAddress: "forwarding-noreply@google.com",
                subject: "Gmail Forwarding Confirmation",
                outcome: "forwarding_confirmation",
                bankProvider: null,
                authPassed: true,
                authDetail: "spf=pass dkim=pass",
                errorCode: null,
                preview: null,
                forwardingConfirmation: {
                  provider: "gmail",
                  requesterEmail: "faktury@firma.cz",
                  confirmationCode: "715115876",
                  approveUrl: SAFE_APPROVE_URL,
                },
                movementId: null,
              },
              {
                id: LOG_UNSAFE,
                bankAccountId: ACC_ID,
                receivedAt: "2026-12-16T08:00:00.000Z",
                fromAddress: "forwarding-noreply@google.com",
                subject: "Suspicious cancel link",
                outcome: "forwarding_confirmation",
                bankProvider: null,
                authPassed: false,
                authDetail: "spf=fail",
                errorCode: null,
                preview: null,
                forwardingConfirmation: {
                  provider: "gmail",
                  requesterEmail: "bad@example.com",
                  confirmationCode: null,
                  approveUrl: UNSAFE_CANCEL_URL,
                },
                movementId: null,
              },
            ],
            nextCursor: null,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    origin = `http://127.0.0.1:${server.port}`;
  });

  beforeEach(() => {
    patchBodies = [];
    rotated = 0;
    feedState = {
      id: FEED_ID,
      bankAccountId: ACC_ID,
      configured: true,
      enabled: true,
      address: "bank.initialtoken11@mail.kvitbit.com",
      tokenEpoch: 1,
      allowForwarded: false,
      allowedSenders: [],
      lastReceivedAt: "2026-12-17T09:14:00.000Z",
      lastOutcome: null,
      revision: 1,
    };
  });

  afterAll(() => {
    server.stop(true);
    mock.module("../../ui", () => realUi);
  });

  test("manages feed toggle, rotate with confirmation, allowed senders, and safe Gmail Approve link", async () => {
    const confirmTitles: Array<string> = [];
    const overlay = {
      ...recordedOverlay(),
      confirm: (req: Parameters<ReturnType<typeof recordedOverlay>["confirm"]>[0]) => {
        confirmTitles.push(req.title);
        return Promise.resolve(true);
      },
    };
    const openUrlSpy = spyOn(Linking, "openURL").mockImplementation(async () => undefined);

    try {
      await root.render(
        <TestProviders locale="en" overlay={overlay}>
          <SessionProvider origin={origin}>
            <ApiProvider token={null} origin={origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <BankAccountsSection key="feed-configured" />
              </WorkspaceProvider>
            </ApiProvider>
          </SessionProvider>
        </TestProviders>,
      );

      const text = () => root.container().textContent ?? "";
      await Effect.runPromise(eventually(() => Str.includes("Fio CZK")(text()), text));

      // Open Bank Mail Feed panel for Fio CZK
      const openBtn = root
        .container()
        .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`);
      expect(openBtn).not.toBeNull();
      await act(() => openBtn?.click());

      await Effect.runPromise(
        eventually(
          () =>
            Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()) &&
            Str.includes("715115876")(text()),
          text,
        ),
      );

      // Only the safe /mail/vf- link renders an Approve button (the /mail/uf- link is suppressed)
      const approveButtons = root
        .container()
        .querySelectorAll<HTMLButtonElement>('[data-testid="bank-mail-feed-approve-forwarding"]');
      expect(approveButtons).toHaveLength(1);
      await act(() => approveButtons[0]?.click());
      await waitForRender({
        check: () => openUrlSpy.mock.calls.length === 1,
        attempts: 200,
        label: "open gmail approve url",
      });
      expect(openUrlSpy).toHaveBeenCalledWith(SAFE_APPROVE_URL);

      // Rotate address with confirm
      const rotateBtn = root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="bank-mail-feed-rotate"]');
      await act(() => rotateBtn?.click());
      await waitForRender({
        check: () => rotated === 1,
        attempts: 200,
        label: "rotate feed address",
      });
      expect(confirmTitles).toContain("Rotate receiving address?");
      await Effect.runPromise(
        eventually(() => Str.includes("bank.rotatedtoken99@mail.kvitbit.com")(text()), text),
      );

      // Enable allowForwarded and save allowedSenders
      const checkboxes = Array.from(
        root.container().querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes.length).toBeGreaterThanOrEqual(2);
      await act(() => checkboxes[1]?.click());
      await waitForRender({
        check: () =>
          root.container().querySelector('[data-testid="bank-mail-feed-allowed-senders"]') !== null,
        attempts: 200,
        label: "allowed senders input visible",
      });

      const sendersInput = root
        .container()
        .querySelector<HTMLInputElement>('[data-testid="bank-mail-feed-allowed-senders"]');
      expect(sendersInput).not.toBeNull();
      await act(() => {
        if (sendersInput !== null) setInputValue(sendersInput, "faktury@firma.cz, @gmail.com");
      });
      await act(() => {
        root
          .container()
          .querySelector<HTMLButtonElement>('[data-testid="bank-mail-feed-save-senders"]')
          ?.click();
      });
      await waitForRender({
        check: () => patchBodies.length >= 2,
        attempts: 200,
        label: "save allowed senders",
      });
      expect(patchBodies[1]).toEqual({
        allowedSenders: ["faktury@firma.cz", "@gmail.com"],
      });
    } finally {
      openUrlSpy.mockRestore();
    }
  });

  test("disables enable toggle and shows notice when feed.configured is false", async () => {
    feedState = {
      ...feedState,
      configured: false,
      enabled: false,
      address: null,
    };

    await root.render(
      <TestProviders locale="en" overlay={recordedOverlay()}>
        <SessionProvider origin={origin}>
          <ApiProvider token={null} origin={origin}>
            <WorkspaceProvider
              workspace={WORKSPACE}
              workspaces={[WORKSPACE]}
              reload={() => undefined}
            >
              <BankAccountsSection key="feed-unconfigured" />
            </WorkspaceProvider>
          </ApiProvider>
        </SessionProvider>
      </TestProviders>,
    );

    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Fio CZK")(text()), text));
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`)
        ?.click();
    });
    await Effect.runPromise(
      eventually(() => Str.includes("Not configured on this server.")(text()), text),
    );
    const enableToggle = root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(enableToggle?.disabled).toBe(true);
  });
});
