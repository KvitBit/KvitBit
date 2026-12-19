import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  CurrencyCode,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { translator } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { act, createElement, type ReactElement } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { requestIntentReconciliationKey } from "../../runtime/request-intent";
import { SessionProvider } from "../../session/session-provider";
import { tokenStore } from "../../session/token-store";
import { clientRoot } from "../../testing/client-root";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { testAsyncStorage } from "../../testing/key-value-storage-stand-in";
import { TestProviders } from "../../testing/providers";
import { installUiShim, restoreRealUi } from "../../testing/ui-stand-in";
import { jsonText, requestIntentSlot, sha256 } from "./onboarding.testkit";
import { onboardingOwner, onboardingStore } from "./onboarding-persistence";

const replacements: string[] = [];

function renderRedirect({ href }: { readonly href: string }) {
  return createElement("div", { "data-redirect": href }, `REDIRECT:${href}`);
}

installExpoRouterStandIn(() => {
  const standIn = expoRouterStandIn();
  return {
    ...standIn,
    Redirect: renderRedirect,
    router: {
      ...standIn.router,
      replace: (href: string) => {
        replacements.push(href);
      },
    },
  };
});

const { hrefOf } = await import("../../navigation/routes");
const { OnboardingScreen } = await import("./onboarding-screen");
const { default: Index } = await import("../../../app/index");

const within = (node: ReactElement) => (
  <TestProviders>
    <ApiProvider token={null} origin="https://kvitbit.test">
      <SessionProvider origin="https://kvitbit.test">{node}</SessionProvider>
    </ApiProvider>
  </TestProviders>
);

const root = clientRoot();

const waitFor = (check: () => boolean, label: string) =>
  Effect.runPromise(
    Effect.promise(() => act(() => Effect.runPromise(Effect.sleep("10 millis")))).pipe(
      Effect.repeat({ until: check, times: 200 }),
      Effect.flatMap(() =>
        check() ? Effect.void : Effect.die(new Error(`Timed out waiting for ${label}`)),
      ),
    ),
  );

const inputValue = (element: Element | null) =>
  element instanceof HTMLInputElement ? element.value : null;
const submitButton = () => root.container().querySelector('[data-testid="onboarding-submit"]');
const ibanValue = () =>
  inputValue(root.container().querySelector('[data-testid="onboarding-iban"]'));

const servers: Array<ReturnType<typeof Bun.serve>> = [];
afterEach(async () => {
  replacements.length = 0;
  await tokenStore.clear();
  while (servers.length > 0) {
    servers.pop()?.stop(true);
  }
  await root.render(null);
});

const startFakeServer = (
  userId: string,
  handlers: {
    readonly onAres?: () => Response;
    readonly onProvision?: (req: Request) => Promise<Response> | Response;
    readonly workspaces?: ReadonlyArray<WorkspaceSummary>;
  },
) => {
  const calls: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/auth/get-session") {
        return Response.json({
          user: {
            id: userId,
            email: `${userId}@example.com`,
            name: "Test User",
            emailVerified: true,
          },
          session: { id: `sess-${userId}` },
        });
      }
      if (req.method === "GET" && url.pathname === "/api/v1/me/preferences") {
        return Response.json({
          locale: "en",
          mode: "system",
          style: "elegant",
          contrast: "standard",
          dynamicColor: true,
          theme: null,
          revision: 1,
        });
      }
      if (req.method === "GET" && url.pathname === "/api/v1/workspaces") {
        calls.push("listMine");
        return Response.json(handlers.workspaces ?? []);
      }
      if (req.method === "POST" && url.pathname === "/api/v1/workspaces/provision") {
        calls.push("provision");
        return handlers.onProvision?.(req) ?? Response.json({}, { status: 500 });
      }
      if (req.method === "GET" && Str.startsWith("/api/v1/registry/companies/")(url.pathname)) {
        calls.push(`ares:${url.pathname}`);
        return handlers.onAres?.() ?? Response.json({}, { status: 404 });
      }
      calls.push(`unexpected:${req.method}:${url.pathname}`);
      return Response.json({}, { status: 404 });
    },
  });
  servers.push(server);
  return { origin: `http://127.0.0.1:${server.port}`, calls };
};

const signedInTree = (origin: string, node: ReactElement) => (
  <TestProviders>
    <SessionProvider origin={origin}>
      <ApiProvider token="test-bearer" origin={origin}>
        {node}
      </ApiProvider>
    </SessionProvider>
  </TestProviders>
);

const RESUME_WS_ID = WorkspaceId.make("01950000-0000-7000-8000-000000000001");
const RESUME_WS_SLUG = WorkspaceSlug.make("acme");
const branding = {
  pdfTemplate: "classic",
  accentColor: "#1F5FAF",
  footerText: null,
  theme: null,
  logo: null,
  stamp: null,
};

const persistedDraft = (origin: string, userId: string) => ({
  version: 1 as const,
  origin,
  userId,
  step: 3 as const,
  fields: {
    ico: "12345678",
    name: "Acme s.r.o.",
    slug: "acme",
    dic: "CZ12345678",
    street: "Main 1",
    city: "Prague",
    postalCode: "11000",
    country: "CZ",
    registerEntry: "",
    taxRegime: "non_vat_payer" as const,
    currency: CurrencyCode.make("CZK"),
    docLocale: "en" as const,
    iban: "CZ6508000000192000145399",
    bic: "GIBACZPX",
  },
});

describe("OnboardingScreen", () => {
  test("step 1 shows ARES ICO lookup and business details fields", () => {
    const tree = hostTree(<OnboardingScreen initialStep={1} />, within);
    const text = allText(tree);
    expect(text).toContain("Set up your workspace");
    expect(text).toContain("Step 1 of 3");
    expect(text).toContain("Load from ARES");
    expect(Arr.some(findAll(tree, "TextInput"), (el) => el.props.testID === "onboarding-ico")).toBe(
      true,
    );
  });

  test("step 2 shows tax regime, currency, and language choices", () => {
    const tree = hostTree(<OnboardingScreen initialStep={2} />, within);
    const text = allText(tree);
    expect(text).toContain("Step 2 of 3");
    expect(text).toContain("Tax regime");
    expect(text).toContain("CZK");
    expect(text).toContain("EUR");
  });

  test("step 3 shows optional bank account, no-QR warning, and default numbering preview", () => {
    const tree = hostTree(<OnboardingScreen initialStep={3} />, within);
    const text = allText(tree);
    expect(text).toContain("Step 3 of 3");
    expect(text).toContain("IBAN");
    expect(text).toContain("Without a bank account, invoices print no QR payment code.");
    expect(text).toContain("YYYY-NNNN");
    expect(text).toContain("Create workspace");
  });
});

describe("OnboardingScreen resume and root launcher", () => {
  beforeAll(() => {
    installUiShim();
  });
  afterAll(() => {
    restoreRealUi();
  });

  test("step 1 formats ARES termination date for the active locale", async () => {
    const userId = "user-ares-terminated";
    const { origin } = startFakeServer(userId, {
      onAres: () =>
        Response.json({
          ico: "27082440",
          name: "Old Co s.r.o.",
          address: { street: "Main 1", city: "Praha", postalCode: "11000", country: "CZ" },
          dic: null,
          legalForm: "112",
          registerEntry: null,
          terminatedOn: "2020-05-31",
        }),
    });
    await tokenStore.write("test-bearer");
    await root.render(signedInTree(origin, <OnboardingScreen initialStep={1} />));

    const icoInput = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="onboarding-ico"]');
    await waitFor(() => icoInput() !== null, "onboarding ico input");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(() => {
      const el = icoInput();
      if (el !== null) {
        setter?.call(el, "27082440");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    const lookupButton = () =>
      Arr.findFirst(root.container().querySelectorAll("button"), (b) =>
        Str.includes("Load from ARES")(b.textContent),
      );
    await waitFor(() => Option.isSome(lookupButton()), "ARES lookup button");
    await act(() => {
      Option.getOrUndefined(lookupButton())?.click();
    });
    await waitFor(
      () => Str.includes("31 May 2020")(root.container().textContent ?? ""),
      "localized ARES termination date",
    );
    expect(root.container().textContent).not.toContain("2020-05-31");
  });

  test("step 1 splits a pasted full address across empty address inputs", async () => {
    const userId = "user-paste-address";
    const { origin } = startFakeServer(userId, {});
    await tokenStore.write("test-bearer");
    await root.render(signedInTree(origin, <OnboardingScreen initialStep={1} />));

    const input = (id: string) =>
      root.container().querySelector<HTMLInputElement>(`[data-testid="${id}"]`);
    await waitFor(() => input("onboarding-street") !== null, "onboarding street input");

    const setValue = async (el: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      await act(() => {
        setter?.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    const streetEl = input("onboarding-street");
    const cityEl = input("onboarding-city");
    const postalEl = input("onboarding-postal");
    if (streetEl === null || cityEl === null || postalEl === null) {
      throw new Error("missing onboarding address inputs");
    }

    await setValue(streetEl, "Jankovcova 1522/53, 170 00 Praha 7");
    expect(streetEl.value).toBe("Jankovcova 1522/53");
    expect(cityEl.value).toBe("Praha 7");
    expect(postalEl.value).toBe("170 00");
  });

  test("remounting restores the persisted draft and provisions atomically in one request", async () => {
    const userId = "user-screen-resume";
    const receivedBodies: unknown[] = [];
    const { origin, calls } = startFakeServer(userId, {
      onProvision: async (req) => {
        receivedBodies.push(await req.json());
        return Response.json(
          {
            id: RESUME_WS_ID,
            slug: RESUME_WS_SLUG,
            name: "Acme s.r.o.",
            closed: false,
            revision: 1,
            issuingEntity: {
              name: "Acme s.r.o.",
              ico: "12345678",
              dic: "CZ12345678",
              address: { street: "Main 1", city: "Prague", postalCode: "11000", country: "CZ" },
              legalForm: null,
              registerEntry: null,
              email: null,
              phone: null,
              web: null,
            },
            taxRegime: "non_vat_payer",
            taxRegimeHistory: [],
            defaults: {
              currency: "CZK",
              language: "en",
              dueDays: 14,
              paymentMethod: "bank_transfer",
              defaultNote: null,
              paymentRounding: "none",
              paymentTaxDocumentAutoSend: false,
              preferredSeriesByKind: {},
            },
            reminderPolicy: { enabled: false, proformas: false, offsetsDays: [] },
            bankAccounts: [],
            branding,
          },
          { status: 201 },
        );
      },
    });
    await tokenStore.write("test-bearer");
    await onboardingStore.write(persistedDraft(origin, userId));

    await root.render(signedInTree(origin, <OnboardingScreen />));
    await waitFor(() => ibanValue() === "CZ6508000000192000145399", "hydrated step 3 IBAN");

    expect(root.container().textContent).toContain("Step 3 of 3");
    const submit = submitButton();
    expect(submit).not.toBeNull();
    const dashboardHref = hrefOf({ _tag: "Dashboard", ws: RESUME_WS_SLUG });
    await act(() => {
      if (submit instanceof HTMLButtonElement) submit.click();
    });
    await waitFor(() => replacements.includes(dashboardHref), "dashboard navigation");

    expect(calls).toEqual(["provision"]);
    expect(receivedBodies).toHaveLength(1);
    expect(await onboardingStore.read(origin, userId)).toBeNull();
  });

  test("retrying an expired onboarding request intent surfaces reconciliation copy", async () => {
    const userId = "user-screen-expired";
    const { origin, calls } = startFakeServer(userId, {
      onProvision: () => Response.json({}, { status: 201 }),
    });
    await tokenStore.write("test-bearer");
    const draft = persistedDraft(origin, userId);
    await onboardingStore.write(draft);

    const owner = onboardingOwner({ origin, userId });
    const canonicalPayload = {
      bankAccount: {
        bic: "GIBACZPX",
        currency: "CZK",
        iban: "CZ6508000000192000145399",
        isDefault: true,
      },
      issuingEntity: {
        address: { city: "Prague", country: "CZ", postalCode: "11000", street: "Main 1" },
        dic: "CZ12345678",
        ico: "12345678",
        name: "Acme s.r.o.",
      },
      workspace: {
        defaults: { currency: "CZK", language: "en" },
        ico: "12345678",
        name: "Acme s.r.o.",
        slug: "acme",
        taxRegime: "non_vat_payer",
      },
    };
    const fingerprint = await sha256(jsonText(canonicalPayload));
    const slot = await requestIntentSlot([owner, "onboard/provision"]);
    await testAsyncStorage.setItem(
      slot,
      jsonText({
        [fingerprint]: {
          key: "01900000-0000-7000-8000-000000000002",
          firstAttemptAt: DateTime.toEpochMillis(DateTime.nowUnsafe()) - 25 * 60 * 60 * 1000,
        },
      }),
    );

    try {
      await root.render(signedInTree(origin, <OnboardingScreen />));
      await waitFor(() => ibanValue() === "CZ6508000000192000145399", "hydrated expired screen");

      const submit = submitButton();
      await act(() => {
        if (submit instanceof HTMLButtonElement) submit.click();
      });
      await waitFor(
        () =>
          Str.includes(translator("en").t(requestIntentReconciliationKey))(
            root.container().textContent ?? "",
          ),
        "expiry reconciliation copy",
      );

      expect(calls).toEqual([]);
      expect(await onboardingStore.read(origin, userId)).not.toBeNull();
    } finally {
      await testAsyncStorage.removeItem(slot);
      await onboardingStore.clear(origin, userId);
    }
  });

  test("root launcher resumes incomplete onboarding before opening the workspace dashboard", async () => {
    const userId = "user-launcher-resume";
    const { origin } = startFakeServer(userId, {
      workspaces: [
        {
          id: RESUME_WS_ID,
          slug: RESUME_WS_SLUG,
          name: "Acme s.r.o.",
          role: "owner",
          memberCount: 1,
          taxRegime: "non_vat_payer",
          closed: false,
        },
      ],
    });
    await tokenStore.write("test-bearer");
    await onboardingStore.write(persistedDraft(origin, userId));

    try {
      await root.render(signedInTree(origin, <Index />));
      await waitFor(
        () =>
          root.container().querySelector("[data-redirect]")?.getAttribute("data-redirect") ===
          "/onboarding",
        "redirect to /onboarding",
      );
      expect(root.container().querySelector("[data-redirect]")?.getAttribute("data-redirect")).toBe(
        "/onboarding",
      );

      // Once onboarding is cleared, relaunch opens the workspace dashboard.
      const dashboardHref = hrefOf({ _tag: "Dashboard", ws: RESUME_WS_SLUG });
      await onboardingStore.clear(origin, userId);
      await root.render(null);
      await root.render(signedInTree(origin, <Index />));
      await waitFor(
        () =>
          root.container().querySelector("[data-redirect]")?.getAttribute("data-redirect") ===
          dashboardHref,
        "redirect to workspace dashboard",
      );
      expect(root.container().querySelector("[data-redirect]")?.getAttribute("data-redirect")).toBe(
        dashboardHref,
      );
    } finally {
      await onboardingStore.clear(origin, userId);
    }
  });
});
