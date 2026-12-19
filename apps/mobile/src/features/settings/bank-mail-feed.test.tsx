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
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { Linking } from "react-native";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { ApiContext } from "../../runtime/api-runtime";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { eventually } from "../../testing/eventually";
import { lookupResponse } from "../../testing/lookups";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { uiShim } from "../documents/test-ui-shim";
import {
  areAllowedSendersValid,
  canAutosaveFeedDraft,
  diffFeedPatch,
  isSafeGmailApproveUrl,
  parseAllowedSenders,
} from "./bank-mail-feed-model";

const realUi = { ...(await import("../../ui")) };
const { BankAccountsSection } = await import("./bank-accounts-section");

const WS_ID = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab");
const ACC_ID = BankAccountId.make("0193a1a2-b3c4-7d5e-8f90-1234567890d1");
const ACC_B_ID = BankAccountId.make("0193a1a2-b3c4-7d5e-8f90-1234567890d2");
const FEED_ID = BankMailFeedId.make("0193a1a2-b3c4-7d5e-8f90-1234567890f1");
const FEED_B_ID = BankMailFeedId.make("0193a1a2-b3c4-7d5e-8f90-1234567890f2");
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

function blurInput(input: HTMLInputElement) {
  input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
}

function deferred() {
  const gate = Deferred.makeUnsafe<void>();
  return {
    wait: () => Deferred.await(gate).pipe(Effect.runPromise),
    resolve: () => Deferred.succeed(gate, undefined).pipe(Effect.runSync),
  };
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

  test("areAllowedSendersValid accepts emails and domains and rejects malformed entries", () => {
    expect(areAllowedSendersValid([])).toBe(true);
    expect(areAllowedSendersValid(["faktury@firma.cz", "@gmail.com", "firma.cz"])).toBe(true);
    expect(areAllowedSendersValid(["not-an-email"])).toBe(false);
    expect(areAllowedSendersValid(["faktury@firma.cz", "bad"])).toBe(false);
  });

  test("diffFeedPatch emits only changed fields, skips invalid senders on toggle, and returns null when clean", () => {
    const server = {
      id: FEED_ID,
      bankAccountId: ACC_ID,
      configured: true,
      enabled: true,
      address: "bank.initialtoken11@mail.kvitbit.com",
      tokenEpoch: 1,
      allowForwarded: false,
      allowedSenders: ["faktury@firma.cz"],
      lastReceivedAt: null,
      lastOutcome: null,
      revision: 1,
    } as const;

    expect(
      diffFeedPatch({
        draft: { enabled: true, allowForwarded: false, sendersText: "faktury@firma.cz" },
        server,
      }),
    ).toBeNull();

    // Toggle change with half-typed invalid sender still emits toggle and omits invalid senders.
    const toggleWithBadSender = {
      enabled: false,
      allowForwarded: false,
      sendersText: "half-typed",
    };
    expect(canAutosaveFeedDraft({ draft: toggleWithBadSender, server })).toBe(true);
    expect(diffFeedPatch({ draft: toggleWithBadSender, server })).toEqual({ enabled: false });

    // Sender-only invalid draft blocks autosave.
    const senderOnlyBad = {
      enabled: true,
      allowForwarded: false,
      sendersText: "half-typed",
    };
    expect(canAutosaveFeedDraft({ draft: senderOnlyBad, server })).toBe(false);
    expect(diffFeedPatch({ draft: senderOnlyBad, server })).toBeNull();

    // Valid sender change emits only allowedSenders.
    expect(
      diffFeedPatch({
        draft: {
          enabled: true,
          allowForwarded: false,
          sendersText: "faktury@firma.cz, @gmail.com",
        },
        server,
      }),
    ).toEqual({ allowedSenders: ["faktury@firma.cz", "@gmail.com"] });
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
  let feedBState: typeof feedState | null = null;
  let patchBodies: Array<unknown> = [];
  let rotated = 0;
  let onPatch:
    | ((
        decoded: UpdateBankMailFeedInput | undefined,
        attempt: number,
        accountId: BankAccountId,
      ) => Response | null | Promise<Response | null>)
    | null = null;
  let onGetFeed: (() => Response | null | Promise<Response | null>) | null = null;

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
              ...(feedBState === null
                ? []
                : [
                    {
                      id: ACC_B_ID,
                      revision: 1,
                      name: "Fio EUR",
                      iban: "CZ6520100000002401234568",
                      bic: "FIOBCZPP",
                      currency: "EUR",
                      isDefault: false,
                    },
                  ]),
            ],
          });
        }
        if (path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds` && req.method === "GET") {
          return Response.json(feedBState === null ? [feedState] : [feedState, feedBState]);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_ID}` &&
          req.method === "GET"
        ) {
          if (onGetFeed !== null) {
            const custom = await onGetFeed();
            if (custom !== null) return custom;
          }
          return Response.json(feedState);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_B_ID}` &&
          req.method === "GET" &&
          feedBState !== null
        ) {
          return Response.json(feedBState);
        }
        if (
          (path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_ID}` ||
            path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_B_ID}`) &&
          req.method === "PATCH"
        ) {
          const isB = Str.endsWith(ACC_B_ID)(path);
          const accountId = isB ? ACC_B_ID : ACC_ID;
          const decoded = Option.getOrUndefined(
            Schema.decodeUnknownOption(UpdateBankMailFeedInput)(await req.json()),
          );
          const attempt = patchBodies.length;
          patchBodies.push(decoded);
          if (onPatch !== null) {
            const custom = await onPatch(decoded, attempt, accountId);
            if (custom !== null) return custom;
          }
          if (isB && feedBState !== null) {
            feedBState = {
              ...feedBState,
              enabled: decoded?.enabled ?? feedBState.enabled,
              allowForwarded: decoded?.allowForwarded ?? feedBState.allowForwarded,
              allowedSenders:
                decoded?.allowedSenders === undefined
                  ? feedBState.allowedSenders
                  : [...decoded.allowedSenders],
              revision: feedBState.revision + 1,
            };
            return Response.json(feedBState);
          }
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
          path === `/api/v1/workspaces/${WS_ID}/bank-mail/feeds/${ACC_B_ID}/logs` &&
          req.method === "GET"
        ) {
          return Response.json({ items: [], nextCursor: null });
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
    onPatch = null;
    onGetFeed = null;
    feedBState = null;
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

  async function renderAndOpenFeed(
    key: string,
    overlay: ReturnType<typeof recordedOverlay> = recordedOverlay(),
  ) {
    await root.render(
      <TestProviders locale="en" overlay={overlay}>
        <SignedInTestSession origin={origin} token={null}>
          <ApiProvider token={null} origin={origin}>
            <WorkspaceProvider
              workspace={WORKSPACE}
              workspaces={[WORKSPACE]}
              reload={() => undefined}
            >
              <BankAccountsSection key={key} />
            </WorkspaceProvider>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>,
    );

    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Fio CZK")(text()), text));
    const openBtn = root
      .container()
      .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`);
    if (openBtn === null) throw new Error("Feed toggle button not found");
    await act(() => openBtn.click());
    return { text, overlay };
  }

  test("manages rotate with confirmation, allowForwarded + autosave allowedSenders, and safe Gmail Approve link", async () => {
    const confirmTitles: Array<string> = [];
    const baseOverlay = recordedOverlay();
    const overlay = {
      ...baseOverlay,
      confirm: (req: Parameters<ReturnType<typeof recordedOverlay>["confirm"]>[0]) => {
        confirmTitles.push(req.title);
        return Promise.resolve(true);
      },
    };
    const openUrlSpy = spyOn(Linking, "openURL").mockImplementation(async () => undefined);

    try {
      const { text } = await renderAndOpenFeed("feed-configured", overlay);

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

      // Rotate address with confirm and rotated toast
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
      expect(baseOverlay.toasts).toContain("Receiving address rotated.");

      // Toggle allowForwarded immediately reveals allowedSenders without a manual Save button
      const checkboxes = Array.from(
        root.container().querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes.length).toBeGreaterThanOrEqual(2);
      await act(() => checkboxes[1]?.click());
      const sendersInput = root
        .container()
        .querySelector<HTMLInputElement>('[data-testid="bank-mail-feed-allowed-senders"]');
      expect(sendersInput).not.toBeNull();
      expect(
        root.container().querySelector('[data-testid="bank-mail-feed-save-senders"]'),
      ).toBeNull();

      // Wait for allowForwarded discrete autosave, then type + blur allowedSenders
      await waitForRender({
        check: () => patchBodies.length > 0,
        attempts: 200,
        label: "autosave allowForwarded",
      });
      expect(patchBodies[0]).toEqual({ allowForwarded: true });

      await act(() => {
        if (sendersInput !== null) {
          setInputValue(sendersInput, "faktury@firma.cz, @gmail.com");
          blurInput(sendersInput);
        }
      });
      await waitForRender({
        check: () => patchBodies.length >= 2,
        attempts: 200,
        label: "autosave allowedSenders on blur",
      });
      expect(patchBodies[1]).toEqual({
        allowedSenders: ["faktury@firma.cz", "@gmail.com"],
      });
      expect(baseOverlay.toasts).not.toContain("Bank Mail Feed settings saved.");
    } finally {
      openUrlSpy.mockRestore();
    }
  });

  test("toggling enabled updates switch and badge immediately while PATCH is in flight without disabling or showing saved toast", async () => {
    const firstPatch = deferred();
    onPatch = async () => {
      await firstPatch.wait();
      return null;
    };

    const { text, overlay } = await renderAndOpenFeed("feed-immediate-toggle");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    const getEnableToggle = () =>
      root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(getEnableToggle()?.checked).toBe(true);
    expect(Str.includes("Feed disabled")(text())).toBe(false);

    // Toggle off -> switch and badge flip immediately BEFORE PATCH starts/resolves
    await act(() => getEnableToggle()?.click());
    expect(getEnableToggle()?.checked).toBe(false);
    expect(getEnableToggle()?.disabled).toBe(false);
    expect(Str.includes("Feed disabled")(text())).toBe(true);

    // Wait for PATCH to be in flight; switch must remain enabled and unchecked
    await waitForRender({
      check: () => patchBodies.length === 1,
      attempts: 200,
      label: "first patch in flight",
    });
    expect(patchBodies[0]).toEqual({ enabled: false });
    expect(getEnableToggle()?.checked).toBe(false);
    expect(getEnableToggle()?.disabled).toBe(false);

    // Resolve PATCH -> still unchecked, zero "saved" toasts
    firstPatch.resolve();
    await Effect.runPromise(eventually(() => Str.includes("Saved")(text()), text));
    expect(getEnableToggle()?.checked).toBe(false);
    expect(overlay.toasts).toEqual([]);
  });

  test("rapid toggling while a PATCH is in flight never snaps back and sends trailing PATCH", async () => {
    const firstPatch = deferred();
    onPatch = async (_decoded, attempt) => {
      if (attempt === 0) await firstPatch.wait();
      return null;
    };

    const { text, overlay } = await renderAndOpenFeed("feed-rapid-toggle");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    const getEnableToggle = () =>
      root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');

    // First toggle off -> wait for PATCH 1 to be in flight
    await act(() => getEnableToggle()?.click());
    await waitForRender({
      check: () => patchBodies.length === 1,
      attempts: 200,
      label: "first toggle patch in flight",
    });
    expect(patchBodies[0]).toEqual({ enabled: false });

    // While PATCH 1 is in flight, toggle back on
    await act(() => getEnableToggle()?.click());
    expect(getEnableToggle()?.checked).toBe(true);
    expect(Str.includes("Feed disabled")(text())).toBe(false);

    // Resolve PATCH 1 (which returned enabled: false) -> must NOT snap back to false, and must send PATCH 2
    firstPatch.resolve();
    await waitForRender({
      check: () => patchBodies.length === 2,
      attempts: 200,
      label: "trailing toggle patch sent",
    });
    expect(getEnableToggle()?.checked).toBe(true);
    expect(patchBodies[1]).toEqual({ enabled: true });
    await Effect.runPromise(eventually(() => Str.includes("Saved")(text()), text));
    expect(getEnableToggle()?.checked).toBe(true);
    expect(overlay.toasts).toEqual([]);
  });

  test("surfaces error banner and Retry on failed PATCH and succeeds on retry", async () => {
    onPatch = (_decoded, attempt) =>
      attempt === 0 ? Response.json({ code: "internal", message: "boom" }, { status: 500 }) : null;

    const { text } = await renderAndOpenFeed("feed-failed-retry");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    const enableToggle = root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => enableToggle?.click());

    await waitForRender({
      check: () =>
        root.container().querySelector('[role="alert"]') !== null &&
        root.container().querySelector('[data-testid="autosave-retry"]') !== null,
      attempts: 200,
      label: "error banner and retry button visible",
    });
    expect(patchBodies).toHaveLength(1);

    await act(() => {
      root.container().querySelector<HTMLButtonElement>('[data-testid="autosave-retry"]')?.click();
    });
    await waitForRender({
      check: () => patchBodies.length === 2,
      attempts: 200,
      label: "retry patch sent",
    });
    await Effect.runPromise(
      eventually(
        () =>
          root.container().querySelector('[role="alert"]') === null &&
          Str.includes("Saved")(text()),
        text,
      ),
    );
    expect(patchBodies[1]).toEqual({ enabled: false });
  });

  test("rolls back account list badge on failed PATCH and when closing panel after failure", async () => {
    onPatch = () => Response.json({ code: "internal", message: "boom" }, { status: 500 });

    const { text } = await renderAndOpenFeed("feed-failed-rollback");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    const enableToggle = root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => enableToggle?.click());

    await waitForRender({
      check: () => root.container().querySelector('[data-testid="autosave-retry"]') !== null,
      attempts: 200,
      label: "failed state visible",
    });

    // Close panel -> list card must show server-confirmed enabled state, never "Feed disabled"
    const togglePanelBtn = root
      .container()
      .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`);
    await act(() => togglePanelBtn?.click());
    await Effect.runPromise(
      eventually(() => !Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );
    expect(Str.includes("Feed disabled")(text())).toBe(false);
  });

  test("unmount flushes pending toggle and rolls back list badge if unmount flush fails", async () => {
    const flushPatch = deferred();
    onPatch = async () => {
      await flushPatch.wait();
      return Response.json({ code: "internal", message: "boom" }, { status: 500 });
    };

    const { text } = await renderAndOpenFeed("feed-unmount-flush-fail");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    // Toggle off and immediately close panel before 150ms debounce fires
    const enableToggle = root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => enableToggle?.click());
    const togglePanelBtn = root
      .container()
      .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`);
    await act(() => togglePanelBtn?.click());

    await waitForRender({
      check: () => patchBodies.length === 1,
      attempts: 200,
      label: "unmount flush patch sent",
    });
    expect(patchBodies[0]).toEqual({ enabled: false });

    flushPatch.resolve();
    await Effect.runPromise(eventually(() => !Str.includes("Feed disabled")(text()), text));
  });

  test("unmount during in-flight PATCH with trailing toggle still sends both PATCHes", async () => {
    const firstPatch = deferred();
    onPatch = async (_decoded, attempt) => {
      if (attempt === 0) await firstPatch.wait();
      return null;
    };

    const { text } = await renderAndOpenFeed("feed-unmount-trailing");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    const getEnableToggle = () =>
      root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => getEnableToggle()?.click());
    await waitForRender({
      check: () => patchBodies.length === 1,
      attempts: 200,
      label: "first patch in flight before unmount",
    });

    // Toggle back on while first PATCH is in flight, then immediately close panel
    await act(() => getEnableToggle()?.click());
    const togglePanelBtn = root
      .container()
      .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`);
    await act(() => togglePanelBtn?.click());

    firstPatch.resolve();
    await waitForRender({
      check: () => patchBodies.length === 2,
      attempts: 200,
      label: "trailing patch sent after unmount",
    });
    expect(patchBodies[0]).toEqual({ enabled: false });
    expect(patchBodies[1]).toEqual({ enabled: true });
    expect(Str.includes("Feed disabled")(text())).toBe(false);
  });

  test("ignores a delayed getFeed reply older than a confirmed PATCH", async () => {
    const staleGet = deferred();
    const staleSnapshot = { ...feedState };
    onGetFeed = async () => {
      await staleGet.wait();
      return Response.json(staleSnapshot);
    };

    const { text } = await renderAndOpenFeed("feed-stale-get");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    const getEnableToggle = () =>
      root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => getEnableToggle()?.click());
    await Effect.runPromise(eventually(() => Str.includes("Saved")(text()), text));
    expect(getEnableToggle()?.checked).toBe(false);

    // Now release the older revision-1 getFeed reply -> must NOT revert the confirmed revision-2 state
    staleGet.resolve();
    await Effect.runPromise(Effect.sleep("30 millis"));
    expect(getEnableToggle()?.checked).toBe(false);
    expect(Str.includes("Feed disabled")(text())).toBe(true);
  });

  test("unmounted account A save completing after account B update never reverts account B badge", async () => {
    feedBState = {
      id: FEED_B_ID,
      bankAccountId: ACC_B_ID,
      configured: true,
      enabled: true,
      address: "bank.secondtoken22@mail.kvitbit.com",
      tokenEpoch: 1,
      allowForwarded: false,
      allowedSenders: [],
      lastReceivedAt: null,
      lastOutcome: null,
      revision: 1,
    };
    const patchA = deferred();
    onPatch = async (_decoded, _attempt, accountId) => {
      if (accountId === ACC_ID) await patchA.wait();
      return null;
    };

    const { text } = await renderAndOpenFeed("feed-two-accounts");
    await Effect.runPromise(
      eventually(
        () =>
          Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()) &&
          Str.includes("Fio EUR")(text()),
        text,
      ),
    );

    // 1. Toggle account A off and wait for PATCH A to be in flight
    await act(() => {
      root.container().querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    });
    await waitForRender({
      check: () => patchBodies.length === 1,
      attempts: 200,
      label: "account A patch in flight",
    });

    // 2. Switch to account B (unmounts A's panel) and toggle B off until confirmed
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_B_ID}"]`)
        ?.click();
    });
    await Effect.runPromise(
      eventually(() => Str.includes("bank.secondtoken22@mail.kvitbit.com")(text()), text),
    );
    await act(() => {
      root.container().querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    });
    await Effect.runPromise(eventually(() => Str.includes("Saved")(text()), text));
    expect(patchBodies.length).toBe(2);

    // 3. Release account A's late PATCH reply -> close B's panel and verify BOTH account cards show Feed disabled
    patchA.resolve();
    await Effect.runPromise(Effect.sleep("30 millis"));
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_B_ID}"]`)
        ?.click();
    });
    await Effect.runPromise(
      eventually(() => !Str.includes("bank.secondtoken22@mail.kvitbit.com")(text()), text),
    );
    const disabledCount = Str.split("Feed disabled")(text()).length - 1;
    expect(disabledCount).toBe(2);
  });

  test("reopening panel while unmount senders save is in flight preserves new senders across subsequent toggles", async () => {
    feedState = {
      ...feedState,
      enabled: true,
      allowForwarded: true,
      allowedSenders: ["old@firma.cz"],
      revision: 1,
    };
    const unmountPatch = deferred();
    const toggleOffPatch = deferred();
    onPatch = async (_decoded, attempt) => {
      if (attempt === 0) await unmountPatch.wait();
      if (attempt === 1) await toggleOffPatch.wait();
      return null;
    };

    const { text } = await renderAndOpenFeed("feed-reopen-unmount-senders");
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    const getSendersInput = () =>
      root
        .container()
        .querySelector<HTMLInputElement>('[data-testid="bank-mail-feed-allowed-senders"]');

    // 1. Edit senders and collapse panel -> unmount PATCH { allowedSenders: ["new@firma.cz"] } is in flight.
    await act(() => {
      const input = getSendersInput();
      if (input !== null) {
        setInputValue(input, "new@firma.cz");
      }
    });
    const togglePanelBtn = () =>
      root
        .container()
        .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`);
    await act(() => togglePanelBtn()?.click());
    await waitForRender({
      check: () => patchBodies.length === 1,
      attempts: 200,
      label: "unmount senders patch started",
    });

    // 2. Reopen panel before unmount PATCH commits -> GET returns old revision 1 ("old@firma.cz").
    await act(() => togglePanelBtn()?.click());
    await Effect.runPromise(
      eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
    );

    // 3. Toggle enabled off (PATCH 2 starts), then toggle back on while PATCH 2 is in flight.
    const getEnableToggle = () =>
      root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => getEnableToggle()?.click());
    await waitForRender({
      check: () => patchBodies.length === 2,
      attempts: 200,
      label: "toggle off patch started",
    });
    await act(() => getEnableToggle()?.click());

    // 4. Release unmount PATCH (rev 2: new@firma.cz) then toggle-off PATCH (rev 3) -> trailing PATCH must NOT revert senders.
    unmountPatch.resolve();
    await Effect.runPromise(Effect.sleep("20 millis"));
    toggleOffPatch.resolve();

    await waitForRender({
      check: () => patchBodies.length === 3,
      attempts: 200,
      label: "trailing toggle on patch sent",
    });
    await Effect.runPromise(eventually(() => Str.includes("Saved")(text()), text));

    expect(patchBodies[0]).toEqual({ allowedSenders: ["new@firma.cz"] });
    expect(patchBodies[1]).toEqual({ enabled: false });
    expect(patchBodies[2]).toEqual({ enabled: true });
    expect(feedState.enabled).toBe(true);
    expect(feedState.allowedSenders).toEqual(["new@firma.cz"]);
    expect(getSendersInput()?.value).toBe("new@firma.cz");
  });

  test("disables enable toggle and shows notice when feed.configured is false", async () => {
    feedState = {
      ...feedState,
      configured: false,
      enabled: false,
      address: null,
    };

    const { text } = await renderAndOpenFeed("feed-unconfigured");
    await Effect.runPromise(
      eventually(() => Str.includes("Not configured on this server.")(text()), text),
    );
    const enableToggle = root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(enableToggle?.disabled).toBe(true);
  });

  test("queued offline update keeps optimistic toggle and badge, shows Waiting to sync, and does not roll back", async () => {
    const api = makeSessionApiRunner({
      origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "feed-offline-test",
    });
    const overlay = recordedOverlay();
    onPatch = () => Response.json({ _tag: "Unavailable" }, { status: 503 });

    try {
      await root.render(
        <TestProviders locale="en" overlay={overlay}>
          <SignedInTestSession origin={origin} token={null} userId="feed-offline-test">
            <ApiContext.Provider value={api}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <BankAccountsSection key="feed-queued-offline" />
              </WorkspaceProvider>
            </ApiContext.Provider>
          </SignedInTestSession>
        </TestProviders>,
      );

      const text = () => root.container().textContent ?? "";
      await Effect.runPromise(eventually(() => Str.includes("Fio CZK")(text()), text));
      const openBtn = root
        .container()
        .querySelector<HTMLButtonElement>(`[data-testid="bank-account-feed-${ACC_ID}"]`);
      if (openBtn === null) throw new Error("Feed toggle button not found");
      await act(() => openBtn.click());
      await Effect.runPromise(
        eventually(() => Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
      );

      const getEnableToggle = () =>
        root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(getEnableToggle()?.checked).toBe(true);

      await act(() => getEnableToggle()?.click());
      await Effect.runPromise(eventually(() => Str.includes("Waiting to sync")(text()), text));

      expect(getEnableToggle()?.checked).toBe(false);
      expect(getEnableToggle()?.disabled).toBe(false);
      expect(Str.includes("Feed disabled")(text())).toBe(true);
      expect(root.container().querySelector('[role="alert"]')).toBeNull();

      const outbox = await api.store((store) =>
        store.outbox({ _tag: "Workspace", workspaceId: WS_ID }),
      );
      if (outbox._tag === "Err") throw new Error(outbox.error._tag);
      expect(Arr.map(outbox.value, (row) => row.kind)).toContain("bankMovements.updateFeed");

      // Closing the panel keeps the optimistic disabled badge (no rollback on WaitingToSync).
      await act(() => openBtn.click());
      await Effect.runPromise(
        eventually(() => !Str.includes("bank.initialtoken11@mail.kvitbit.com")(text()), text),
      );
      expect(Str.includes("Feed disabled")(text())).toBe(true);
    } finally {
      await root.render(null);
      await api.dispose();
    }
  });
});
