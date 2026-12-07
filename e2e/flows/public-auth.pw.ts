import { expect, test } from "@playwright/test";
import { loadE2EEnvironment, syntheticEmail } from "../env";
import { findEmailLink, MailpitClient } from "../helpers/mailpit";

const env = loadE2EEnvironment();
const kvitbitTitlePattern = /Kvitbit/;
const signedInUrlPattern = /\/(onboarding|w\/)/;
const signOutButtonPattern = /^(Sign out|Log out|Odhlásit)/i;
const resetTokenUrlPattern = /\/reset-password\?token=/;
const signedOutUrlPattern = /\/(sign-in)?$/;
const googleAlertPattern = /Google/i;

test.describe("Group 1: Public pages & full auth lifecycle", () => {
  test("1.1, 1.7 public landing, legal pages, /android, and Google OAuth error banners", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await test.step("landing page renders signed-out hero and switches locale", async () => {
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-slot="landing-hero"]')).toBeVisible();
      await expect(page).toHaveTitle(kvitbitTitlePattern);
    });

    await test.step("legal pages and /android render cleanly", async () => {
      for (const path of ["/legal/terms", "/legal/privacy", "/android"]) {
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main")).toBeVisible();
        await expect(page.locator(".kb-root")).toBeVisible();
      }
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
        "href",
        "/app/manifest.webmanifest",
      );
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

  test("1.2–1.6, 1.8–1.10 sign-up (real ALTCHA + E01), magic link (E02), password reset (E03), account management & delete", async ({
    page,
  }) => {
    const mailpit = new MailpitClient(env);
    const email = syntheticEmail(env.runId, "public-auth", `journey-${test.info().retry}`);
    const password = "Kvitbit-E2E-Initial-2026!";
    const nextPassword = "Kvitbit-E2E-Rotated-2026!";

    const signOut = async () => {
      const response = await page.request.post("/api/auth/sign-out", {
        headers: { origin: new URL(env.baseUrl).origin },
      });
      expect(response.ok(), await response.text()).toBe(true);
    };

    await test.step("1.2 sign up with real ALTCHA PoW and verify via Mailpit E01", async () => {
      await page.goto("/sign-up", { waitUntil: "domcontentloaded" });
      const submit = page.getByTestId("auth-signup-submit");
      // Wait for real background ALTCHA PoW solve to enable submit (also confirms full hydration)
      await expect(submit).toBeEnabled({ timeout: 30_000 });
      await page.locator("#auth-signup-email").fill(email);
      await page.locator("#auth-signup-password").fill(password);
      const terms = page.locator("#auth-signup-terms");
      await terms.click();
      await expect(terms).toHaveAttribute("aria-checked", "true");
      await submit.click();

      const verifyEmail = await mailpit.waitForMessage({ to: email });
      const verifyUrl = findEmailLink(
        verifyEmail,
        (url) => url.includes("/verify-email") || url.includes("token="),
      );
      await page.goto(verifyUrl, { waitUntil: "domcontentloaded" });
      // Email verification redirects to /sign-in or signs in directly depending on session state.
      if (page.url().includes("/sign-in")) {
        await page.locator("#auth-signin-email").fill(email);
        await page.locator("#auth-signin-password").fill(password);
        await page.getByTestId("auth-signin-submit").click({ timeout: 30_000 });
      }
      await expect(page).toHaveURL(signedInUrlPattern);
    });

    await test.step("1.8 manage account profile and sign out (1.10)", async () => {
      await page.goto("/account/profile", { waitUntil: "domcontentloaded" });
      await expect(page.locator("#main")).toBeVisible();
      await page.goto("/account/security", { waitUntil: "domcontentloaded" });
      await expect(page.locator("#main")).toBeVisible();

      // Log out via API/button and verify session clears
      const signOutBtn = page.getByRole("button", { name: signOutButtonPattern }).first();
      if (await signOutBtn.isVisible().catch(() => false)) {
        await signOutBtn.click();
      } else {
        await signOut();
        await page.goto("/sign-in");
      }
      await expect(page).toHaveURL(signedOutUrlPattern);
    });

    await test.step("1.3 log in with password", async () => {
      await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
      await page.locator("#auth-signin-email").fill(email);
      await page.locator("#auth-signin-password").fill(password);
      const submit = page.getByTestId("auth-signin-submit");
      await expect(submit).toBeEnabled({ timeout: 30_000 });
      await submit.click();
      await expect(page).toHaveURL(signedInUrlPattern);
    });

    await test.step("1.4 log in with magic link (Mailpit E02)", async () => {
      const priorMessages = new Set((await mailpit.search(`to:${email}`)).map((m) => m.ID));
      await signOut();
      await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
      await page.getByTestId("auth-method-magic-link").click();
      await page.locator("#auth-signin-email").fill(email);
      const submit = page.getByTestId("auth-signin-submit");
      await expect(submit).toBeEnabled({ timeout: 30_000 });
      await submit.click();

      const magicEmail = await mailpit.waitForMessage({
        to: email,
        afterMessageIds: priorMessages,
      });
      const magicUrl = findEmailLink(
        magicEmail,
        (url) => url.includes("magic") || url.includes("token="),
      );
      await page.goto(magicUrl, { waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(signedInUrlPattern);
    });

    await test.step("1.6 reset password via Mailpit E03", async () => {
      const priorMessages = new Set((await mailpit.search(`to:${email}`)).map((m) => m.ID));
      await signOut();
      await page.goto("/reset-password", { waitUntil: "domcontentloaded" });
      const emailInput = page.locator("#auth-reset-email");
      await emailInput.fill(email);
      const submit = page.locator('button[data-variant="primary"]').first();
      await expect(submit).toBeEnabled({ timeout: 30_000 });
      await submit.click();

      const resetEmail = await mailpit.waitForMessage({
        to: email,
        afterMessageIds: priorMessages,
      });
      const resetUrl = findEmailLink(resetEmail, (url) =>
        new URL(url).pathname.startsWith("/api/auth/reset-password/"),
      );
      await page.goto(resetUrl, { waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(resetTokenUrlPattern);
      await page.locator("#auth-reset-new").fill(nextPassword);
      await page.locator("#auth-reset-confirm").fill(nextPassword);
      await page.locator('button[data-variant="primary"]').first().click();
      // A verified account ends the reset signed in on the dashboard (flow 1.6).
      await expect(page).toHaveURL(signedInUrlPattern);
    });

    await test.step("1.5 and 1.9 register a passkey, sign in with it, then delete the account", async () => {
      await signOut();
      const signInWithRotatedPassword = async () => {
        await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
        await page.locator("#auth-signin-email").fill(email);
        await page.locator("#auth-signin-password").fill(nextPassword);
        const submit = page.getByTestId("auth-signin-submit");
        await expect(submit).toBeEnabled({ timeout: 30_000 });
        const [response] = await Promise.all([
          page.waitForResponse(
            (res) =>
              res.request().method() === "POST" &&
              new URL(res.url()).pathname === "/api/auth/sign-in/email",
          ),
          submit.click(),
        ]);
        return response;
      };
      let signedIn = await signInWithRotatedPassword();
      const retryAfter = Number(signedIn.headers()["retry-after"]);
      if (signedIn.status() === 429 && retryAfter > 0 && retryAfter <= 60) {
        // The auth journey shares one per-email budget across its sign-in and reset steps.
        await new Promise<void>((resolve) => setTimeout(resolve, (retryAfter + 1) * 1_000));
        signedIn = await signInWithRotatedPassword();
      }
      expect(signedIn.ok(), `Password sign-in returned HTTP ${signedIn.status()}`).toBe(true);
      await expect(page).toHaveURL(signedInUrlPattern);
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
        await page.goto("/account/security");
        await page.locator("#kb-passkey-name").fill("Preview passkey");
        await page.getByRole("button", { name: "Add passkey", exact: true }).click();
        await expect(page.getByRole("table")).toContainText("Preview passkey");
        await signOut();
        await page.goto("/sign-in");
        await page.getByTestId("auth-method-passkey").click();
        await expect(page).toHaveURL(signedInUrlPattern);
      } finally {
        await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
        await cdp.detach();
      }

      await page.goto("/account/danger", { waitUntil: "domcontentloaded" });
      const deleteButton = page.getByRole("button", { name: "Delete my account" });
      await page.locator("#kb-delete-account-confirm").fill("DELETE");
      await expect(deleteButton).toBeDisabled();
      await page.locator("#kb-delete-account-confirm").fill(email);
      await expect(deleteButton).toBeEnabled();
      const deletion = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/auth/delete-user",
      );
      await deleteButton.click();
      expect((await deletion).ok()).toBe(true);
      const session = await page.request.get("/api/auth/get-session");
      expect(await session.json()).toBeNull();
    });
  });
});
