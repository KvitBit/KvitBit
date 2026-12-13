import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment, syntheticEmail } from "../env";
import {
  type BootstrappedUser,
  bootstrapVerifiedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { expireMagicLink, expirePasswordReset } from "../helpers/db-expiry";
import { findEmailLink, MailpitClient } from "../helpers/mailpit";
import { waitForUiSdk } from "../helpers/ui-sdk";

const env = loadE2EEnvironment();
const mailpit = new MailpitClient(env);
const lane = "public-auth";
const kvitbitTitlePattern = /Kvitbit/;
const signedInUrlPattern = /\/(onboarding|w\/)/;
const signInUrlPattern = /\/sign-in$/;
const checkEmailUrlPattern = /\/check-email\?email=/;
const invalidTokenUrlPattern = /[?&]error=INVALID_TOKEN/;
const resetTokenUrlPattern = /\/reset-password\?token=/;
const googleAlertPattern = /Google/i;
const nonBlankPattern = /\S/;
// The botcheck retry uses the auth page's own copy ("Retry"), not `common.action.retry`.
const retryPattern = /^(Retry|Zkusit znovu)$/;
const passedBotcheckPattern = /Passed botcheck|Kontrola proti botům prošla/;
const feedbackAssetPattern = /\/assets\/feedback-overlay-[^/]+\.js$/;
// The web maps every failed auth call, wrong credentials included, to `error.unknown`.
const genericError = "Something went wrong on our side. Please try again.";
const challengeRoute = "**/api/v1/bot-protection/challenges/";
const overlay = "[data-kb-visual-feedback]";
const ownerOffPattern = /"feedbackEnabled":false/g;

// Auth emails follow the request's Accept-Language, so English subjects need an English browser.
test.use({ locale: "en-US" });

/** Retries get fresh addresses so a half-finished first attempt never collides with the rerun. */
const laneLabel = (label: string): string => `${label}-${test.info().retry}`;

const bootstrapUser = (label: string): Promise<BootstrappedUser> =>
  bootstrapVerifiedUser(env, lane, laneLabel(label));

/**
 * Every signed-in test owns a verified user and a browser context so the cases run in parallel.
 * None of them submits a bot-protected form, so their auth pages skip the live challenge.
 */
const withSignedInUser = async (
  browser: Browser,
  label: string,
  run: (page: Page, user: BootstrappedUser) => Promise<void>,
): Promise<void> => {
  const user = await bootstrapUser(label);
  const ctx = await openSignedInContext(browser, env, user);
  const page = await ctx.newPage();
  await skipBotChallenges(page);
  try {
    await run(page, user);
  } finally {
    await ctx.close();
    await user.api.dispose();
  }
};

const priorMessageIds = async (email: string): Promise<ReadonlySet<string>> =>
  new Set((await mailpit.search(`to:${email}`)).map((message) => message.ID));

const expectSignedOut = async (page: Page) => {
  const session = await page.request.get("/api/auth/get-session");
  expect(await session.json()).toBeNull();
};

/** Opens an account page and waits for hydration, which upgrades its `ui-button` elements. */
const openAccountPage = async (page: Page, path: string) => {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.locator("header ui-button:defined").first()).toBeAttached();
};

const signOutViaUi = async (page: Page) => {
  await page.locator("header").getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(signInUrlPattern);
  await expectSignedOut(page);
};

/**
 * The challenge endpoint allows 30 requests a minute per IP, and every auth page load fetches one.
 * Tests that never submit a bot-protected form answer "no check required" locally instead.
 */
const skipBotChallenges = (page: Page) =>
  page.route(`${challengeRoute}*`, (route) => route.fulfill({ status: 204 }));

// The form helpers below fill the auth page already open, so a redirect's landing page is reused.
const submitPasswordSignIn = async (page: Page, email: string, password: string) => {
  await page.locator("#auth-signin-email").fill(email);
  await page.locator("#auth-signin-password").fill(password);
  const submit = page.getByTestId("auth-signin-submit");
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await page.locator("#auth-signin-password").press("Enter");
};

/** Requests an E02 magic link through the open sign-in form and returns its emailed URL. */
const requestMagicLink = async (page: Page, email: string): Promise<string> => {
  const prior = await priorMessageIds(email);
  await page.getByTestId("auth-method-magic-link").click();
  await page.locator("#auth-signin-email").fill(email);
  const submit = page.getByTestId("auth-signin-submit");
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.click();
  const message = await mailpit.waitForMessage({ to: email, afterMessageIds: prior });
  return findEmailLink(message, (url) => url.includes("magic") || url.includes("token="));
};

/** Requests an E03 reset email through the open form and returns its `/api/auth/reset-password/<token>` URL. */
const requestResetLink = async (page: Page, email: string): Promise<URL> => {
  const prior = await priorMessageIds(email);
  await page.locator("#auth-reset-email").fill(email);
  const submit = page.locator('button[data-variant="primary"]').first();
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.click();
  const message = await mailpit.waitForMessage({ to: email, afterMessageIds: prior });
  return new URL(
    findEmailLink(message, (url) => new URL(url).pathname.startsWith("/api/auth/reset-password/")),
  );
};

/** Waits for one email by subject and returns its Better Auth `verify-email` link. */
const verifyLinkFrom = async (to: string, subjectIncludes: string): Promise<string> =>
  findEmailLink(await mailpit.waitForMessage({ to, subjectIncludes }), (url) =>
    url.includes("/verify-email"),
  );

test.describe("Group 1: public pages", () => {
  test("public navigation and sign-in controls meet mobile and desktop target sizes", async ({
    page,
  }) => {
    await skipBotChallenges(page);
    await page.goto("/sign-in");
    const shell = page.locator('[data-slot="public"]');
    await expect(shell.getByTestId("palette-trigger")).toBeVisible();
    await expect(shell.locator('[data-slot="auth-methods"] button').first()).toBeVisible();
    const controls = shell.locator(
      'header :is(a, button):visible, footer nav a:visible, [data-slot="auth-methods"] button:visible',
    );
    for (const [width, minimum] of [
      [390, 44],
      [1280, 32],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await expect(shell.locator("footer nav a").first()).toBeVisible();
      const undersized = await controls.evaluateAll(
        (elements, min) =>
          elements.flatMap((element) => {
            const rect = element.getBoundingClientRect();
            return rect.width < min || rect.height < min
              ? [element.getAttribute("aria-label") ?? element.textContent]
              : [];
          }),
        minimum,
      );
      expect(undersized).toEqual([]);
      const header = shell.locator("header").first();
      expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  });

  test("Reload recovers from a transient page module failure", async ({ page }) => {
    await page.route("**/assets/contact-*.js", (route) => route.abort(), { times: 1 });
    await page.goto("/about");
    await waitForUiSdk(page);
    await page.locator('footer a[href="/contact"]').click();
    const reload = page.getByRole("link", { name: "Reload", exact: true });
    await expect(reload).toBeVisible();
    const navigation = page.waitForResponse(
      (response) =>
        response.request().isNavigationRequest() && new URL(response.url()).pathname === "/contact",
    );
    await reload.click();
    expect((await navigation).ok()).toBe(true);
    await expect(page.locator("#main h1")).toHaveText("Contact");
    await waitForUiSdk(page);
  });

  test("1.1, 1.7 public landing, legal pages, /android, and Google OAuth error banners", async ({
    page,
  }) => {
    await skipBotChallenges(page);
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await test.step("landing page renders the signed-out hero", async () => {
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-slot="landing-hero"]')).toBeVisible();
      await expect(page).toHaveTitle(kvitbitTitlePattern);
    });

    await test.step("secondary pages have prominent titles", async () => {
      for (const path of [
        "/about",
        "/contact",
        "/legal/terms",
        "/legal/privacy",
        "/reset-password",
        "/android",
      ]) {
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main h1")).toHaveCSS("font-size", "24px");
        await expect(page.locator(".kb-root")).toBeVisible();
      }
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
        "href",
        "/app/manifest.webmanifest",
      );
    });

    await test.step("incomplete authorization links explain how to restart", async () => {
      await page.goto("/oauth/consent");
      await expect(page.locator("#main")).toContainText("MCP client");
      await page.goto("/cli/authorize");
      await expect(page.locator("#main")).toContainText("kvitbit login");
    });

    await test.step("Google OAuth callback error banners display on /sign-in and /sign-up", async () => {
      await page.goto("/sign-in?googleAuth=failed&error=access_denied");
      await expect(
        page.getByRole("alert").filter({ hasText: googleAlertPattern }).first(),
      ).toBeVisible();
      await page.goto("/sign-up?googleAuth=failed&error=google_email_not_authoritative");
      await expect(
        page.getByRole("alert").filter({ hasText: googleAlertPattern }).first(),
      ).toBeVisible();
    });

    expect(consoleErrors).toEqual([]);
  });

  test("P17 offline and not-found error pages", async ({ page }) => {
    await page.goto("/error/offline", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();
    await expect(page.getByText("Connect to the internet to continue.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");

    const response = await page.goto(`/no-such-page-${env.runId}`, {
      waitUntil: "domcontentloaded",
    });
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByText("404", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  });
});

test.describe("Group 1: sign-up, sign-in and emailed links", () => {
  test("1.2, 1.3, 1.10 UI sign-up (real ALTCHA + E01), duplicate sign-up, wrong password, sign out", async ({
    page,
  }) => {
    const email = syntheticEmail(env.runId, lane, laneLabel("signup"));
    const password = "Kvitbit-E2E-Initial-2026!";
    const signUp = async () => {
      await page.goto("/sign-up", { waitUntil: "domcontentloaded" });
      const submit = page.getByTestId("auth-signup-submit");
      // The real background ALTCHA PoW solve enables submit and confirms hydration.
      await expect(submit).toBeEnabled({ timeout: 30_000 });
      await page.locator("#auth-signup-email").fill(email);
      await page.locator("#auth-signup-password").fill(password);
      const terms = page.locator("#auth-signup-terms");
      await terms.press("Space");
      await expect(terms).toBeChecked();
      await page.locator("#auth-signup-password").press("Enter");
      await expect(page).toHaveURL(checkEmailUrlPattern);
      await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    };

    await test.step("1.2 sign up, reject a tampered E01 link, then verify", async () => {
      await signUp();
      const verifyUrl = await verifyLinkFrom(email, "Verify your email");
      expect(verifyUrl).toContain("/api/auth/verify-email?token=");
      // E01 tokens are stateless JWTs with no row to backdate, so a tampered token stands in for an expired one.
      const token = new URL(verifyUrl).searchParams.get("token") ?? "";
      await page.goto(`/auth/verify/${token}x`, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Send a new link" })).toHaveAttribute(
        "href",
        "/sign-in",
      );

      // Verification only marks the address; Better Auth sends the browser on to /sign-in.
      await page.goto(verifyUrl, { waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(signInUrlPattern);
    });

    // Sign-up and sign-in share a 5-per-minute per-email budget; this journey spends 4.
    await test.step("1.3 sign in with the password", async () => {
      await submitPasswordSignIn(page, email, password);
      await expect(page).toHaveURL(signedInUrlPattern);
    });

    await test.step("1.10 sign out through the UI", async () => {
      await openAccountPage(page, "/account/profile");
      await signOutViaUi(page);
    });

    await test.step("1.3 a wrong password shows one generic error", async () => {
      await submitPasswordSignIn(page, email, "Kvitbit-E2E-Wrong-2026!");
      await expect(page.locator('[data-slot="auth-form"]').getByRole("alert")).toHaveText(
        genericError,
      );
      await expect(page).toHaveURL(signInUrlPattern);
      await expectSignedOut(page);
    });

    await test.step("1.2 a duplicate sign-up shows the same check-email screen", async () => {
      await signUp();
      // The UI SDK keeps an empty assertive announcer (`role="alert"`) mounted on every page.
      await expect(page.getByRole("alert").filter({ hasText: nonBlankPattern })).toHaveCount(0);
    });
  });

  test("1.4 magic link (E02) rejects an expired link and signs in with a fresh one", async ({
    page,
  }) => {
    const user = await bootstrapUser("magic");
    await user.api.dispose();

    await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
    const expiredUrl = await requestMagicLink(page, user.email);
    await expireMagicLink(new URL(expiredUrl).searchParams.get("token") ?? "");
    const rejected = await page.goto(expiredUrl, { waitUntil: "domcontentloaded" });
    // Better Auth bounces an expired link to the sign-in form; the web shows no expiry message.
    expect(rejected?.url()).toMatch(invalidTokenUrlPattern);
    await expect(page.getByTestId("auth-signin-submit")).toBeVisible();
    await expectSignedOut(page);

    await page.goto(await requestMagicLink(page, user.email), { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(signedInUrlPattern);
  });

  test("1.6 password reset (E03) rejects an expired link, then resets and signs in", async ({
    page,
  }) => {
    const user = await bootstrapUser("reset");
    await user.api.dispose();
    const nextPassword = "Kvitbit-E2E-Rotated-2026!";

    await page.goto("/reset-password", { waitUntil: "domcontentloaded" });
    const expiredUrl = await requestResetLink(page, user.email);
    await expirePasswordReset(expiredUrl.pathname.split("/").at(-1) ?? "");
    const rejected = await page.goto(expiredUrl.toString(), { waitUntil: "domcontentloaded" });
    // Better Auth bounces an expired link back to the request form; the web shows no expiry message.
    expect(rejected?.url()).toMatch(invalidTokenUrlPattern);
    await expect(page.locator("#auth-reset-new")).toHaveCount(0);

    await page.goto((await requestResetLink(page, user.email)).toString(), {
      waitUntil: "domcontentloaded",
    });
    await expect(page).toHaveURL(resetTokenUrlPattern);
    await page.locator("#auth-reset-new").fill(nextPassword);
    await page.locator("#auth-reset-confirm").fill(nextPassword);
    await page.locator('button[data-variant="primary"]').first().click();
    // A verified account ends the reset signed in on the dashboard (flow 1.6).
    await expect(page).toHaveURL(signedInUrlPattern);
  });
});

const promptCancelledFlag = "__kbPasskeyPromptCancelled";

/** Makes the next `navigator.credentials.create` call reject as if the user closed the prompt. */
const cancelNextPasskeyPrompt = (page: Page) =>
  page.evaluate((flag) => {
    const container = navigator.credentials;
    const original = container.create.bind(container);
    container.create = () => {
      container.create = original;
      Reflect.set(globalThis, flag, true);
      return Promise.reject(new DOMException("The operation was cancelled.", "NotAllowedError"));
    };
  }, promptCancelledFlag);

test.describe("Group 1: account management", () => {
  test("1.5 passkey cancel, add, rename, sign-in, and remove", async ({ browser }) => {
    await withSignedInUser(browser, "passkey", async (page) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      try {
        await openAccountPage(page, "/account/security");
        const passkeys = page.getByRole("table");
        const add = page.getByRole("button", { name: "Add passkey", exact: true });

        await test.step("a cancelled browser prompt adds nothing and shows no error", async () => {
          await cancelNextPasskeyPrompt(page);
          await page.locator("#kb-passkey-name").fill("Cancelled passkey");
          await add.click();
          await page.waitForFunction(
            (flag) => Reflect.get(globalThis, flag) === true,
            promptCancelledFlag,
          );
          // Flow 1.5: cancelling is not an error; the form is usable again with no banner.
          // The UI SDK keeps an empty assertive announcer (`role="alert"`) mounted on every page.
          await expect(add).not.toHaveAttribute("aria-busy", "true");
          await expect(page.getByRole("alert").filter({ hasText: nonBlankPattern })).toHaveCount(0);
          await expect(page.locator("#kb-passkey-name")).toHaveValue("Cancelled passkey");
          await expect(page.getByText("Cancelled passkey")).toHaveCount(0);
        });

        await test.step("add and rename a passkey", async () => {
          await page.locator("#kb-passkey-name").fill("Preview passkey");
          await add.click();
          await expect(passkeys).toContainText("Preview passkey");
          await passkeys.getByRole("button", { name: "Rename", exact: true }).click();
          const renameInput = passkeys.getByRole("textbox", { name: "Passkey name" });
          await renameInput.fill("Renamed passkey");
          await renameInput.blur();
          await expect(passkeys).toContainText("Renamed passkey");
        });

        await test.step("sign out and back in with the passkey", async () => {
          await signOutViaUi(page);
          await page.getByTestId("auth-method-passkey").click();
          await expect(page).toHaveURL(signedInUrlPattern);
        });

        await test.step("remove the passkey", async () => {
          await openAccountPage(page, "/account/security");
          const remove = passkeys.getByRole("button", { name: "Remove", exact: true });
          await expect(remove).toBeEnabled();
          await remove.click();
          const dialog = page.locator("#kb-remove-passkey-dialog");
          await expect(dialog).toContainText("Remove Renamed passkey?");
          await dialog.getByRole("button", { name: "Remove", exact: true }).click();
          await expect(page.getByText("Passkey removed").first()).toBeVisible();
          await expect(passkeys.getByText("Renamed passkey")).toHaveCount(0);
        });
      } finally {
        await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
        await cdp.detach();
      }
    });
  });

  test("1.8, 1.9 name change, email change through E07, and email-typed deletion", async ({
    browser,
  }) => {
    await withSignedInUser(browser, "profile", async (page) => {
      const newEmail = syntheticEmail(env.runId, lane, laneLabel("profile-changed"));

      await test.step("1.8 rename the account", async () => {
        await openAccountPage(page, "/account/profile");
        const saved = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/auth/update-user",
        );
        await page.locator("#kb-account-name").fill("Renamed E2E Owner");
        await page.locator("#kb-account-name").blur();
        expect((await saved).ok()).toBe(true);
        await openAccountPage(page, "/account/profile");
        await expect(page.locator("#kb-account-name")).toHaveValue("Renamed E2E Owner");
      });

      await test.step("1.8 change the email through E07 and the follow-up E01", async () => {
        await page.locator("#kb-account-new-email").fill(newEmail);
        await page.getByRole("button", { name: "Change email" }).click();
        // The same sentence also shows as a toast title, so the inline notice is matched in #main.
        await expect(
          page.locator("#main").getByText(`We sent a confirmation link to ${newEmail}.`),
        ).toBeVisible();
        // E07 `notice_old` to the previous address is not wired in server code yet; only `confirm_new` is sent.
        await page.goto(await verifyLinkFrom(newEmail, "Confirm your new email"));
        await page.goto(await verifyLinkFrom(newEmail, "Verify your email"));
        await openAccountPage(page, "/account/profile");
        await expect(
          page.locator("#main").getByText(newEmail, { exact: true }).first(),
        ).toBeVisible();
      });

      await test.step("1.9 delete the account after typing its email", async () => {
        await openAccountPage(page, "/account/danger");
        const confirm = page.locator("#kb-delete-account-confirm");
        const deleteButton = page.getByRole("button", { name: "Delete my account" });
        await confirm.fill("DELETE");
        await expect(deleteButton).toBeDisabled();
        await confirm.fill(newEmail);
        await expect(deleteButton).toBeEnabled();
        const deletion = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/auth/delete-user",
        );
        await deleteButton.click();
        expect((await deletion).ok()).toBe(true);
        await expect(page).toHaveURL(signInUrlPattern);
        await expectSignedOut(page);
        await mailpit.waitForMessage({
          to: newEmail,
          subjectIncludes: "Your Kvitbit account was deleted",
        });
      });
    });
  });
});

/** Replaces `Worker` so each fault mode of the ALTCHA solver runs deterministically. */
const mockWorker = (
  page: Page,
  mode: "constructor-error" | "load-error" | "message-error" | "silent" | "stuck",
) =>
  page.addInitScript((workerMode) => {
    let activeWorkers = 0;
    let startedWorkers = 0;
    Object.defineProperty(globalThis, "altchaWorkers", {
      get: () => ({ active: activeWorkers, started: startedWorkers }),
    });
    Object.defineProperty(globalThis, "Worker", {
      value: class {
        onmessage?: (message: MessageEvent) => void;
        onerror?: (event: ErrorEvent) => void;
        onmessageerror?: () => void;

        constructor() {
          if (workerMode === "constructor-error") throw new Error("Worker unavailable");
          activeWorkers++;
          startedWorkers++;
        }

        postMessage() {
          queueMicrotask(() => {
            if (workerMode === "silent") return;
            if (workerMode === "load-error") {
              this.onerror?.(new ErrorEvent("error"));
              return;
            }
            this.onmessage?.(new MessageEvent("message", { data: { _tag: "Ready" } }));
            if (workerMode === "message-error") this.onmessageerror?.();
          });
        }

        terminate = () => {
          activeWorkers--;
        };
      },
    });
  }, mode);

/** A trivially solvable challenge, so the main-thread fallback finishes at once. */
const mockChallenge = (page: Page) =>
  page.route(`${challengeRoute}*`, (route) =>
    route.fulfill({
      json: { parameters: { algorithm: "SHA-256", nonce: "00112233", keyPrefix: "0" } },
    }),
  );

interface WorkerCounts {
  readonly active: number;
  readonly started: number;
}

const workerCounts = (page: Page) =>
  page.evaluate((): WorkerCounts => Reflect.get(globalThis, "altchaWorkers"));

/** Waits for exactly one live (stuck) worker and returns the counts at that point. */
const settledStuckWorker = async (page: Page): Promise<WorkerCounts> => {
  await expect.poll(async () => (await workerCounts(page)).active).toBe(1);
  return workerCounts(page);
};

test.describe("Group 1: ALTCHA worker fallback", () => {
  for (const mode of ["constructor-error", "load-error", "message-error", "silent"] as const) {
    test(`sign-up falls back when the verification worker is ${mode}`, async ({ page }) => {
      await mockWorker(page, mode);
      await mockChallenge(page);
      await page.goto("/sign-up");

      await expect(page.getByTestId("auth-signup-submit")).toBeEnabled();
      await expect(page.getByRole("status").getByText(passedBotcheckPattern)).toBeVisible();
      expect(await workerCounts(page)).toMatchObject({ active: 0 });
    });
  }

  test("sign-in times out a stuck solve, terminates its worker, and allows retry", async ({
    page,
  }) => {
    await page.clock.install();
    await mockWorker(page, "stuck");
    await mockChallenge(page);
    await page.goto("/sign-in");
    const submit = page.getByTestId("auth-signin-submit");
    // Counts are relative: hydration may start more workers than the legacy no-SSR harness did.
    const { started } = await settledStuckWorker(page);
    await expect(submit).toBeDisabled();
    await page.clock.runFor(30_100);

    const retry = page.getByRole("button", { name: retryPattern });
    await expect(retry).toBeVisible();
    await expect.poll(() => workerCounts(page)).toEqual({ started, active: 0 });
    // A 204 means no check is required, so the retry does not restart the stuck worker.
    await page.route(`${challengeRoute}sign_in`, (route) => route.fulfill({ status: 204 }));
    await retry.click();
    await expect(submit).toBeEnabled();
  });

  test("an auth method switch or route change terminates superseded workers", async ({ page }) => {
    await mockWorker(page, "stuck");
    await mockChallenge(page);
    await page.goto("/sign-in");
    const { started } = await settledStuckWorker(page);

    await page.getByTestId("auth-method-magic-link").click();
    await expect.poll(() => workerCounts(page)).toEqual({ started: started + 1, active: 1 });

    await page.getByTestId("auth-method-password").click();
    await expect.poll(() => workerCounts(page)).toEqual({ started: started + 2, active: 1 });

    await page.route(`${challengeRoute}sign_up`, (route) => route.fulfill({ status: 204 }));
    await page.locator('main a[href="/sign-up"]:visible').first().click();
    await expect(page.getByTestId("auth-signup-submit")).toBeEnabled();
    await expect.poll(() => workerCounts(page)).toEqual({ started: started + 2, active: 0 });
  });

  test("reset password offers retry when fetching a challenge stalls", async ({ page }) => {
    // The held challenge outlives the client's 10 s fetch timeout.
    const stalled = Promise.withResolvers<void>();
    await page.route(`${challengeRoute}password_reset`, async (route) => {
      await stalled.promise;
      await route.fulfill({ status: 204 });
    });
    await page.goto("/reset-password");
    await expect(page.getByRole("button", { name: retryPattern })).toBeVisible({
      timeout: 15_000,
    });
    stalled.resolve();
  });
});

const decodeFeedbackRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      comment: Schema.String,
      attachments: Schema.Array(
        Schema.Struct({
          element: Schema.optionalKey(Schema.Struct({ tag: Schema.String })),
          screenshot: Schema.Struct({
            dataBase64: Schema.String,
            rect: Schema.Struct({
              x: Schema.Finite,
              y: Schema.Finite,
              width: Schema.Finite,
              height: Schema.Finite,
            }),
          }),
        }),
      ),
    }),
  ),
);

/**
 * Synthetic users are never feedback owners, so the flag is switched on in both places the web
 * reads it: the server-rendered `#kb-state` of each document and later `get-session` calls.
 */
const enableFeedback = async (page: Page) => {
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    const html = (await response.text()).replaceAll(ownerOffPattern, '"feedbackEnabled":true');
    return route.fulfill({ response, body: html });
  });
  await page.route("**/api/auth/get-session", async (route) => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({
      response,
      json: session === null ? null : { ...session, feedbackEnabled: true },
    });
  });
};

/** Answers `/api/feedback` locally so no real GitHub issue is filed, and records each body. */
const captureFeedback = async (page: Page): Promise<string[]> => {
  const bodies: string[] = [];
  await page.route("**/api/feedback", async (route) => {
    bodies.push(route.request().postData() ?? "");
    await route.fulfill({
      status: 201,
      json: {
        issueNumber: 43,
        issueUrl: "https://github.com/example/kvitbit/issues/43",
        title: "Feedback",
      },
    });
  });
  return bodies;
};

/** Drags a selection box around `target` and returns the rectangle the overlay should report. */
const dragAround = async (page: Page, target: Locator) => {
  const box = await target.boundingBox();
  if (box === null) throw new Error("Missing bounds for the feedback target");
  const x = Math.max(8, Math.round(box.x) - 12);
  const y = Math.max(8, Math.round(box.y) - 12);
  const width = Math.round(Math.max(box.width, 140)) + 28;
  const height = Math.round(Math.max(box.height, 48)) + 44;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + width, y + height, { steps: 6 });
  await page.mouse.up();
  return { x, y, width, height };
};

/** A non-owner never loads the picker chunk; an owner sees the Czech labels. */
const checkCzechOverlay = async (browser: Browser, user: BootstrappedUser) => {
  const ctx = await openSignedInContext(browser, env, user, { locale: "cs-CZ" });
  try {
    const page = await ctx.newPage();
    const loaded: string[] = [];
    page.on("request", (request) => {
      if (feedbackAssetPattern.test(request.url())) loaded.push(request.url());
    });
    await openAccountPage(page, "/account/profile");
    await expect(page.locator("#main h1")).toBeVisible();
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toHaveCount(0);
    expect(loaded).toEqual([]);

    await enableFeedback(page);
    await openAccountPage(page, "/account/profile");
    const picker = page.locator(overlay);
    await expect(picker.getByRole("button", { name: "Zpětná vazba", exact: true })).toHaveAttribute(
      "aria-keyshortcuts",
      "f",
    );
    await page.keyboard.press("f");
    await expect(
      picker.getByRole("button", { name: "Ukončit výběr", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  } finally {
    await ctx.close();
  }
};

test.describe("Group 1: feedback widget", () => {
  test("feedback overlay picks, captures, submits, localizes, and unmounts on sign out", async ({
    browser,
  }) => {
    await withSignedInUser(browser, "feedback", async (page, user) => {
      await enableFeedback(page);
      const bodies = await captureFeedback(page);
      await openAccountPage(page, "/account/profile");
      const picker = page.locator(overlay);
      const launch = picker.getByRole("button", { name: "Feedback", exact: true });
      const comment = picker.getByRole("textbox", { name: "What should change?" });
      const heading = page.locator("#main h1");

      await test.step("the command palette starts feedback picking", async () => {
        await expect(launch).toBeVisible();
        await page.keyboard.press("ControlOrMeta+k");
        const palette = page.getByRole("dialog", { name: "Command palette" });
        await palette.getByRole("combobox").fill("feedback");
        await palette.getByRole("option", { name: "Send feedback" }).click();
        await expect(palette).toBeHidden();
        await expect(picker.getByRole("button", { name: "Stop picking" })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(launch).toHaveAttribute("aria-pressed", "false");
      });

      await test.step("f toggles picking and Escape stops it", async () => {
        await expect(launch).toHaveAttribute("aria-keyshortcuts", "f");
        await page.keyboard.press("f");
        await expect(
          picker.getByRole("button", { name: "Stop picking", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await page.keyboard.press("Escape");
        await expect(launch).toHaveAttribute("aria-pressed", "false");
      });

      await test.step("capture an area, pin an element, and send both as one issue", async () => {
        await launch.click();
        const area = await dragAround(page, heading);
        await expect(picker.getByRole("img", { name: "Screenshot 1", exact: true })).toBeVisible();
        await comment.fill("Tighten spacing in this header area.");
        await picker.getByRole("button", { name: "Add a screenshot", exact: true }).click();
        await heading.click();
        await expect(picker.getByRole("img", { name: "Screenshot 2", exact: true })).toBeVisible();
        await expect(comment).toHaveValue("Tighten spacing in this header area.");
        await picker.getByRole("button", { name: "Send to GitHub" }).click();
        await expect(picker.getByRole("link", { name: "Feedback sent (#43)" })).toBeVisible();

        const sent = decodeFeedbackRequest(bodies[0]);
        expect(bodies).toHaveLength(1);
        expect(sent.comment).toBe("Tighten spacing in this header area.");
        const [areaShot, elementShot] = sent.attachments;
        expect(areaShot?.element).toBeUndefined();
        expect(areaShot?.screenshot.rect).toEqual(area);
        expect(areaShot?.screenshot.dataBase64.length).toBeGreaterThan(200);
        expect(elementShot?.element?.tag).toBe("h1");
      });

      await test.step("the pins list fits its pin without dead space on either side", async () => {
        await launch.click();
        await heading.click();
        await comment.fill("Check the pins list width.");
        await picker.getByRole("form").getByRole("button", { name: "Close", exact: true }).click();
        await picker.getByRole("button", { name: "Pins (1)", exact: true }).click();
        const list = await picker.locator("#pin-list").boundingBox();
        const pin = await picker.locator("#pin-list button").boundingBox();
        if (list === null || pin === null) throw new Error("Missing bounds for the pins list");
        const leftInset = pin.x - list.x;
        const rightInset = list.x + list.width - (pin.x + pin.width);
        expect(Math.abs(rightInset - leftInset)).toBeLessThanOrEqual(1);
        await page.keyboard.press("Escape");
      });

      await test.step("Czech labels, and no picker chunk for a non-owner", async () => {
        await checkCzechOverlay(browser, user);
      });

      await test.step("signing out disposes the picker", async () => {
        await signOutViaUi(page);
        await expect(picker).toHaveCount(0);
      });
    });
  });
});
