import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { type E2EEnvironment, loadE2EEnvironment, syntheticEmail } from "../env";
import { bootstrapVerifiedUser, openSignedInContext } from "../helpers/bootstrap";
import { expireWorkspaceInvitation } from "../helpers/db-expiry";
import { findEmailLink, MailpitClient } from "../helpers/mailpit";
import { waitForUiSdk } from "../helpers/ui-sdk";

const env = loadE2EEnvironment();
const lane = "workspace-team";

// Passes the app's IČO and Czech bank-account checksums (ui-port format/ids.ts, format/bank.ts).
const ico = "12345679";
const czechAccount = "19-2000145399/0800";
const czechAccountIban = "CZ65 0800 0000 1920 0014 5399";
const inviteePassword = "Kvitbit-E2E-Invitee-2026!";

const dashboardPathPattern = /^\/w\/([a-z0-9-]+)\/?$/;
const signUpInvitationPattern = /\/sign-up\?invitation=/;
const resendTestId = /^team-invitation-resend-/;
const revokeTestId = /^team-invitation-revoke-/;
const removeMemberTestId = /^team-member-remove-/;
const removeMemberEndpoint = /\/members\/[^/]+$/;
const transferEndpoint = /\/ownership-transfer$/;
const leaveEndpoint = /\/members\/me\/leave$/;
// "VAT payer" is also a substring of "Not a VAT payer", so the card names are anchored.
const taxRegimeCards = {
  "Not a VAT payer": /^Not a VAT payer/,
  "VAT payer": /^VAT payer/,
} as const;

type TaxRegime = "Not a VAT payer" | "VAT payer";

interface WizardInput {
  readonly legalName: string;
  readonly regime: TaxRegime;
  readonly withBankAccount: boolean;
}

interface Invite {
  readonly path: string;
  readonly token: string;
  readonly messageId: string;
}

const openGuestContext = (browser: Browser, e2e: E2EEnvironment): Promise<BrowserContext> =>
  browser.newContext({ baseURL: e2e.baseUrl, locale: "en-US" });

const gotoAndHydrate = async (page: Page, path: string) => {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await waitForUiSdk(page);
};

/** The web select is a custom `ui-select`: open its trigger, then pick the item. */
const selectUiItem = async (selectRoot: Locator, item: (root: Locator) => Locator) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await item(selectRoot).click();
};

const expectToast = async (page: Page, text: string) => {
  await expect(page.locator('[data-slot="toast"]').filter({ hasText: text }).first()).toBeVisible();
};

const slugOf = (page: Page): string =>
  dashboardPathPattern.exec(new URL(page.url()).pathname)?.[1] ?? "";

const expectStep = async (page: Page, label: string) => {
  await expect(page.locator('[aria-current="step"]')).toContainText(label);
};

const fillBusinessStep = async (page: Page, input: WizardInput) => {
  const legalName = page.locator("#onb-legal-name");
  await expect(legalName).toBeEditable();
  await legalName.fill(input.legalName);
  await expect(page.locator("#onb-ws-name")).toHaveValue(input.legalName);
  await page.locator("#onb-ico").fill(ico);
  await page.locator("#onb-street").fill("Vodičkova 1");
  await page.locator("#onb-city").fill("Praha");
  await page.locator("#onb-postal").fill("110 00");
  await page.getByTestId("onboarding-next").click();
};

const fillTaxStep = async (page: Page, regime: TaxRegime) => {
  await expectStep(page, "Tax regime");
  const card = page.getByRole("button", { name: taxRegimeCards[regime] });
  await card.click();
  await expect(card).toHaveAttribute("aria-pressed", "true");
  if (regime === "VAT payer") {
    await page.locator("#onb-tax-dic").fill(`CZ${ico}`);
  }
  await page.getByTestId("onboarding-next").click();
};

const fillBankStep = async (page: Page, withBankAccount: boolean) => {
  await expectStep(page, "Bank account");
  if (!withBankAccount) {
    await page.getByRole("button", { name: "Skip" }).click();
    return;
  }
  await page.locator("#onb-cz-account").fill(czechAccount);
  await expect(page.locator("#onb-iban")).toHaveValue(czechAccountIban);
  await page.getByTestId("onboarding-next").click();
};

const finishWizard = async (page: Page, regime: TaxRegime): Promise<string> => {
  await expectStep(page, "Numbering");
  // The payment tax document series exists only for VAT payers.
  await expect(page.locator('[data-slot="series-row"]')).toHaveCount(
    regime === "VAT payer" ? 4 : 3,
  );
  await expect(page.locator("#onb-pattern-invoice")).toHaveValue("YYYY-NNNN");
  await page.getByTestId("onboarding-next").click();
  await expectStep(page, "Preview & finish");
  await page.getByTestId("onboarding-submit").click();
  await expect(page).toHaveURL((url) => dashboardPathPattern.test(url.pathname), {
    timeout: 30_000,
  });
  return slugOf(page);
};

/** Drives all five onboarding steps and returns the new Workspace's slug. */
const completeOnboarding = async (page: Page, input: WizardInput): Promise<string> => {
  await expect(page).toHaveURL((url) => url.pathname === "/onboarding");
  await waitForUiSdk(page);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await page.locator("#onb-legal-name").click();
  await fillBusinessStep(page, input);
  await fillTaxStep(page, input.regime);
  await fillBankStep(page, input.withBankAccount);
  return finishWizard(page, input.regime);
};

const switcherOn = async (page: Page, current: string): Promise<Locator> => {
  const switcher = page.getByTestId("workspace-switcher");
  await expect(switcher).toContainText(current);
  return switcher;
};

const pickWorkspace = async (page: Page, name: string, slug: string) => {
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByRole("menuitem", { name }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/w/${slug}`);
  await switcherOn(page, name);
};

const pickWorkspaceFromPalette = async (page: Page, name: string, slug: string) => {
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("option", { name: `Switch to ${name}` }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL((url) => url.pathname === `/w/${slug}`);
  await switcherOn(page, name);
};

const teamTable = (page: Page, caption: string) => page.getByRole("table", { name: caption });

const rowFor = (table: Locator, email: string) => table.getByRole("row").filter({ hasText: email });

const inviteMember = async (page: Page, email: string, role: string) => {
  await page.locator("#kb-invite-email").fill(email);
  await selectUiItem(page.locator("#kb-invite-role"), (root) =>
    root.locator(`ui-select-item[value="${role}"]`),
  );
  await page.getByRole("button", { name: "Invite member" }).click();
  await expectToast(page, `Invitation sent to ${email}`);
  const row = rowFor(teamTable(page, "Pending invitations"), email);
  await expect(row.filter({ hasText: "Pending" })).toBeVisible();
};

const inviteFromMail = async (
  mailpit: MailpitClient,
  email: string,
  workspaceName: string,
  seen: ReadonlySet<string> = new Set(),
): Promise<Invite> => {
  const message = await mailpit.waitForMessage({
    to: email,
    subjectIncludes: workspaceName,
    afterMessageIds: seen,
  });
  // The link carries the configured app origin; navigating by path keeps the test's base URL.
  const path = new URL(findEmailLink(message, (url) => url.includes("/invite/"))).pathname;
  return { path, token: path.split("/").at(-1) ?? "", messageId: message.ID };
};

const expectInvitationBanner = async (page: Page, invite: Invite, text: string) => {
  await page.goto(invite.path, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#main")).toContainText(text);
  await expect(page.getByTestId("invitation-accept")).toHaveCount(0);
};

const acceptSignedIn = async (page: Page, invite: Invite, slug: string) => {
  await page.goto(invite.path, { waitUntil: "domcontentloaded" });
  const accept = page.locator("ui-button:defined").getByTestId("invitation-accept");
  await expect(accept).toBeEnabled();
  await accept.click();
  await page.getByTestId("invitation-open-workspace").click();
  await expect(page).toHaveURL((url) => url.pathname === `/w/${slug}`);
};

/** P10: an invitee without an account signs up on the invitation-locked form. */
const acceptBySignUp = async (page: Page, invite: Invite, email: string, slug: string) => {
  await page.goto(invite.path, { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Create an account to accept" }).click();
  await expect(page).toHaveURL(signUpInvitationPattern);
  const emailField = page.locator("#auth-signup-email");
  await expect(emailField).toHaveValue(email);
  await expect(emailField).toBeDisabled();
  const submit = page.getByTestId("auth-signup-submit");
  // Submit enables once the invitation peek loads and the background ALTCHA solve finishes.
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await page.locator("#auth-signup-name").fill("E2E Invited Member");
  await page.locator("#auth-signup-password").fill(inviteePassword);
  const terms = page.locator("#auth-signup-terms");
  await terms.click();
  await expect(terms).toBeChecked();
  await submit.click();
  await expect(page).toHaveURL((url) => url.pathname === `/w/${slug}`, { timeout: 30_000 });
};

/** A confirm dialog can close before its request settles, so wait for the response the UI gets. */
const confirmInDialog = async (page: Page, dialogId: string, button: string, endpoint: RegExp) => {
  const dialog = page.locator(dialogId);
  await expect(dialog).toBeVisible();
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => res.request().method() !== "GET" && endpoint.test(new URL(res.url()).pathname),
    ),
    dialog.getByRole("button", { name: button }).click(),
  ]);
  expect(response.ok(), await response.text()).toBe(true);
  await expect(dialog).toBeHidden();
};

test.describe("Group 2: Workspace onboarding, switching, team & ownership", () => {
  test("2.1–2.9 onboarding wizard, workspace switch, invite/accept (E04, P10), roles, leave, transfer & close", async ({
    browser,
  }) => {
    // The invitation and ownership steps share state across three sessions and must run in sequence.
    test.setTimeout(180_000);
    const mailpit = new MailpitClient(env);
    const attempt = test.info().retry;
    const label = (name: string) => `${name}-${attempt}`;
    const ws1Name = `Primary Studio ${env.runId} ${attempt}`;
    const ws2Name = `Secondary OSVC ${env.runId} ${attempt}`;
    const adminEmail = syntheticEmail(env.runId, lane, label("admin"));
    const memberEmail = syntheticEmail(env.runId, lane, label("member"));
    const revokedEmail = syntheticEmail(env.runId, lane, label("revoked"));

    // Account creation is journey 1.x (public-auth lane); these users are prerequisites here.
    const owner = await bootstrapVerifiedUser(env, lane, label("owner"));
    const admin = await bootstrapVerifiedUser(env, lane, label("admin"));
    const ownerCtx = await openSignedInContext(browser, env, owner);
    const adminCtx = await openSignedInContext(browser, env, admin);
    const guestCtx = await openGuestContext(browser, env);
    const ownerPage = await ownerCtx.newPage();
    const adminPage = await adminCtx.newPage();
    const guestPage = await guestCtx.newPage();
    let ws1 = "";
    let ws2 = "";

    try {
      await test.step("2.1 a user without a Workspace lands in the onboarding wizard and finishes it", async () => {
        await ownerPage.goto("/", { waitUntil: "domcontentloaded" });
        ws1 = await completeOnboarding(ownerPage, {
          legalName: ws1Name,
          regime: "VAT payer",
          withBankAccount: true,
        });
        expect(ws1).not.toBe("");
        await switcherOn(ownerPage, ws1Name);
      });

      await test.step("2.2 create a second Workspace from the switcher", async () => {
        const switcher = await switcherOn(ownerPage, ws1Name);
        await switcher.click();
        await ownerPage.getByTestId("workspace-switcher-create").click();
        ws2 = await completeOnboarding(ownerPage, {
          legalName: ws2Name,
          regime: "Not a VAT payer",
          withBankAccount: false,
        });
        expect(ws2).not.toBe(ws1);
        await switcherOn(ownerPage, ws2Name);
      });

      await test.step("2.3 switch Workspaces from the switcher menu and with Ctrl/Cmd+K", async () => {
        const switcher = await switcherOn(ownerPage, ws2Name);
        await switcher.click();
        await pickWorkspace(ownerPage, ws1Name, ws1);

        await ownerPage.keyboard.press("ControlOrMeta+k");
        await pickWorkspaceFromPalette(ownerPage, ws2Name, ws2);

        await ownerPage.keyboard.press("ControlOrMeta+k");
        await pickWorkspaceFromPalette(ownerPage, ws1Name, ws1);
      });

      let adminInvite: Invite | undefined;
      let memberInvite: Invite | undefined;

      await test.step("2.4 invite, resend and revoke from Team settings", async () => {
        await gotoAndHydrate(ownerPage, `/w/${ws1}/settings/team`);
        const members = teamTable(ownerPage, "Members");
        await expect(members).toBeVisible();
        const desktop = ownerPage.viewportSize();
        await ownerPage.setViewportSize({ width: 360, height: 800 });
        await expect(ownerPage.locator("#main h1")).toHaveText("Settings");
        await expect(members).toBeVisible();
        await expect(ownerPage.locator("#kb-invite-email")).toBeEditable();
        if (desktop !== null) await ownerPage.setViewportSize(desktop);
        const pending = teamTable(ownerPage, "Pending invitations");

        await inviteMember(ownerPage, adminEmail, "admin");
        // Resent within the 60 s cooldown (C6), the server sends nothing and keeps the token,
        // so the first email's link must still accept in 2.5.
        await rowFor(pending, adminEmail).getByTestId(resendTestId).click();
        await expectToast(ownerPage, "Invitation resent");
        adminInvite = await inviteFromMail(mailpit, adminEmail, ws1Name);

        await inviteMember(ownerPage, revokedEmail, "accountant");
        const revoked = await inviteFromMail(mailpit, revokedEmail, ws1Name);
        await rowFor(pending, revokedEmail).getByTestId(revokeTestId).click();
        await expectToast(ownerPage, "Invitation revoked");
        await expect(rowFor(pending, revokedEmail)).toHaveCount(0);
        await expectInvitationBanner(guestPage, revoked, "This invitation was revoked.");
      });

      await test.step("E04 an expired invitation is refused and renewed by inviting again", async () => {
        await inviteMember(ownerPage, memberEmail, "member");
        const expired = await inviteFromMail(mailpit, memberEmail, ws1Name);
        await expireWorkspaceInvitation(expired.token);
        await expectInvitationBanner(
          guestPage,
          expired,
          "This invitation has expired. Ask for a new one.",
        );

        await gotoAndHydrate(ownerPage, `/w/${ws1}/settings/team`);
        const row = rowFor(teamTable(ownerPage, "Pending invitations"), memberEmail);
        await expect(row).toContainText("Expired");
        await inviteMember(ownerPage, memberEmail, "member");
        memberInvite = await inviteFromMail(
          mailpit,
          memberEmail,
          ws1Name,
          new Set([expired.messageId]),
        );
        expect(memberInvite.token).not.toBe(expired.token);
        // Renewal closes the expired row and issues a fresh pending invitation, so after a
        // reload the email is listed once as pending while the old link stays expired.
        await gotoAndHydrate(ownerPage, `/w/${ws1}/settings/team`);
        await expect(row).toHaveCount(1);
        await expect(row).toContainText("Pending");
        await expectInvitationBanner(
          guestPage,
          expired,
          "This invitation has expired. Ask for a new one.",
        );
      });

      await test.step("2.5 accept as a signed-in invitee and via the P10 locked-email sign-up", async () => {
        if (adminInvite === undefined || memberInvite === undefined) {
          throw new Error("invitation emails were not captured");
        }
        await acceptSignedIn(adminPage, adminInvite, ws1);
        await acceptBySignUp(guestPage, memberInvite, memberEmail, ws1);
        await switcherOn(guestPage, ws1Name);
      });

      await test.step("2.6 change a member's role and remove the member from the row", async () => {
        await gotoAndHydrate(ownerPage, `/w/${ws1}/settings/team`);
        const members = teamTable(ownerPage, "Members");
        const row = rowFor(members, memberEmail);
        await selectUiItem(row.locator('ui-select[id^="kb-role-"]'), (root) =>
          root.locator('ui-select-item[value="accountant"]'),
        );
        await expectToast(ownerPage, "Role updated");
        // Closed selects keep every option in the DOM, so read the selected value's label.
        await expect(row.locator("ui-select-value")).toHaveText("Accountant");
        await expect(rowFor(members, adminEmail).locator("ui-select-value")).toHaveText("Admin");

        await row.getByTestId(removeMemberTestId).click();
        await confirmInDialog(
          ownerPage,
          "#kb-remove-member-dialog",
          "Remove",
          removeMemberEndpoint,
        );
        await expectToast(ownerPage, "Member removed");
        await expect(row).toHaveCount(0);

        // The removed member has no Workspace left, so home sends them to onboarding.
        await guestPage.goto("/", { waitUntil: "domcontentloaded" });
        await expect(guestPage).toHaveURL((url) => url.pathname === "/onboarding");
      });

      await test.step("2.8 transfer ownership to the admin", async () => {
        await gotoAndHydrate(ownerPage, `/w/${ws1}/settings/danger-zone`);
        await selectUiItem(ownerPage.locator("#kb-transfer-owner-select"), (root) =>
          root.locator("ui-select-item").filter({ hasText: adminEmail }),
        );
        await ownerPage.getByRole("button", { name: "Transfer ownership" }).click();
        await confirmInDialog(
          ownerPage,
          "#kb-transfer-confirm-dialog",
          "Confirm",
          transferEndpoint,
        );
        // The former owner is now an admin and can no longer close the Workspace.
        await expect(ownerPage.locator("#kb-close-workspace-confirm")).toBeDisabled();
      });

      await test.step("2.7 the former owner leaves the Workspace", async () => {
        await gotoAndHydrate(ownerPage, `/w/${ws1}/settings/team`);
        const leave = ownerPage.getByRole("button", { name: "Leave workspace" });
        await expect(leave).toBeEnabled();
        await leave.click();
        await confirmInDialog(
          ownerPage,
          "#kb-leave-workspace-dialog",
          "Leave workspace",
          leaveEndpoint,
        );

        await ownerPage.goto("/", { waitUntil: "domcontentloaded" });
        await expect(ownerPage).toHaveURL((url) => url.pathname === `/w/${ws2}`);
        await waitForUiSdk(ownerPage);
        const switcher = await switcherOn(ownerPage, ws2Name);
        await switcher.click();
        await expect(ownerPage.getByRole("menu")).toBeVisible();
        await expect(ownerPage.getByRole("menuitem", { name: ws1Name })).toHaveCount(0);

        await gotoAndHydrate(adminPage, `/w/${ws1}/settings/team`);
        const members = teamTable(adminPage, "Members");
        await expect(rowFor(members, adminEmail)).toContainText("Owner");
        await expect(rowFor(members, owner.email)).toHaveCount(0);
        await expect(adminPage.getByRole("button", { name: "Leave workspace" })).toBeDisabled();
      });

      await test.step("2.9 close the second Workspace with its typed name", async () => {
        await gotoAndHydrate(ownerPage, `/w/${ws2}/settings/danger-zone`);
        const confirmName = ownerPage.locator("#kb-close-workspace-confirm");
        const close = ownerPage.getByRole("button", { name: "Close workspace" });
        await expect(close).toBeDisabled();
        await confirmName.fill(ws2Name);
        await expect(close).toBeEnabled();
        await close.click();
        await expect(ownerPage).toHaveURL((url) => url.pathname === `/w/${ws2}`);

        // A closed Workspace is read-only, so its owner controls are disabled after reload.
        await gotoAndHydrate(ownerPage, `/w/${ws2}/settings/danger-zone`);
        await expect(ownerPage.locator("#kb-close-workspace-confirm")).toBeDisabled();
      });
    } finally {
      await ownerCtx.close();
      await adminCtx.close();
      await guestCtx.close();
      await owner.api.dispose();
      await admin.api.dispose();
    }
  });
});
