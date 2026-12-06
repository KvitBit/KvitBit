import { expect, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  bootstrapVerifiedUser,
  bootstrapWorkspace,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, MemberListSchema } from "../helpers/decode";
import { findEmailLink, MailpitClient } from "../helpers/mailpit";

const env = loadE2EEnvironment();

test.describe("Group 2: Workspace onboarding, switching, team & ownership", () => {
  test("2.1–2.9 onboarding wizard, workspace switch, invite/accept (E04), roles, leave, transfer & close", async ({
    browser,
  }) => {
    const mailpit = new MailpitClient(env);
    const attempt = test.info().retry;
    const owner = await bootstrapVerifiedUser(env, "workspace-team", `owner-${attempt}`);
    const member = await bootstrapVerifiedUser(env, "workspace-team", `member-${attempt}`);
    const ownerCtx = await openSignedInContext(browser, env, owner);
    const memberCtx = await openSignedInContext(browser, env, member);
    const ownerPage = await ownerCtx.newPage();
    const memberPage = await memberCtx.newPage();

    try {
      await test.step("2.1 onboarding wizard renders address paste & numbering step", async () => {
        await ownerPage.goto("/onboarding", { waitUntil: "domcontentloaded" });
        await expect(ownerPage.locator("#onb-street")).toBeVisible();
        await ownerPage.goto("/onboarding?step=4", { waitUntil: "domcontentloaded" });
        await expect(ownerPage.locator('[data-slot="series-row"]')).toHaveCount(3);
      });

      const ws1 = await bootstrapWorkspace(owner, {
        name: `Primary Studio ${env.runId}`,
        taxRegime: "vat_payer",
      });
      const ws2 = await bootstrapWorkspace(owner, {
        name: `Secondary OSVC ${env.runId}`,
        taxRegime: "non_vat_payer",
      });

      await test.step("2.3 switch workspaces via switcher UI", async () => {
        await ownerPage.goto(`/w/${ws1.slug}`, { waitUntil: "domcontentloaded" });
        await expect(ownerPage.locator("#main h1")).toBeVisible();
        const switcher = ownerPage.getByTestId("workspace-switcher");
        await switcher.click();
        await expect(ownerPage.getByRole("menu")).toBeVisible();
        await ownerPage.getByRole("menuitem", { name: new RegExp(ws2.name) }).click();
        await expect(ownerPage).toHaveURL(new RegExp(`/w/${ws2.slug}`));
      });

      await test.step("2.4 & 2.5 invite member via real API + Mailpit E04 and accept invitation", async () => {
        const seen = new Set((await mailpit.search(`to:${member.email}`)).map((item) => item.ID));
        const inviteRes = await owner.api.post(`/api/v1/workspaces/${ws1.id}/invitations`, {
          data: { email: member.email, role: "admin" },
        });
        expect(inviteRes.ok(), `invite failed: ${await inviteRes.text()}`).toBe(true);

        const inviteEmail = await mailpit.waitForMessage({
          to: member.email,
          afterMessageIds: seen,
          subjectIncludes: ws1.name,
        });
        const inviteUrl = findEmailLink(inviteEmail, (url) => url.includes("/invite/"));
        await memberPage.goto(inviteUrl);
        // The server-rendered button is visible before hydration attaches its handler.
        const accept = memberPage.locator("ui-button:defined").getByTestId("invitation-accept");
        await expect(accept).toBeEnabled();
        const [accepted] = await Promise.all([
          memberPage.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname.endsWith("/accept"),
            { timeout: 15_000 },
          ),
          accept.click(),
        ]);
        expect(accepted.ok(), await accepted.text()).toBe(true);
        await memberPage.getByRole("main").locator(`a[href="/w/${ws1.slug}"]`).click();
        await expect(memberPage).toHaveURL(new RegExp(`/w/${ws1.slug}`));
      });

      await test.step("2.6 change member role & 2.8 transfer ownership on ws1", async () => {
        const membersRes = await owner.api.get(`/api/v1/workspaces/${ws1.id}/members`);
        expect(membersRes.ok()).toBe(true);
        const members = await decodeJson(membersRes, MemberListSchema);
        const invited = members.find((m) => m.email === member.email);
        expect(invited).toBeDefined();
        if (!invited) return;

        // Change admin -> member -> admin via real API
        const demote = await owner.api.put(
          `/api/v1/workspaces/${ws1.id}/members/${invited.userId}/role`,
          { data: { role: "member" } },
        );
        expect(demote.ok()).toBe(true);
        const promote = await owner.api.put(
          `/api/v1/workspaces/${ws1.id}/members/${invited.userId}/role`,
          { data: { role: "admin" } },
        );
        expect(promote.ok()).toBe(true);

        // Verify Team settings UI renders both members
        await ownerPage.goto(`/w/${ws1.slug}/settings/team`, { waitUntil: "domcontentloaded" });
        await expect(ownerPage.locator("#main")).toContainText(member.email);

        // 2.8 Transfer ownership to admin, then old owner leaves (2.7)
        const transfer = await owner.api.post(`/api/v1/workspaces/${ws1.id}/ownership-transfer`, {
          data: { to: invited.userId },
        });
        expect(transfer.ok(), `transfer failed: ${await transfer.text()}`).toBe(true);

        const leave = await owner.api.post(`/api/v1/workspaces/${ws1.id}/members/me/leave`);
        expect(leave.ok(), `leave failed: ${await leave.text()}`).toBe(true);
      });

      await test.step("2.9 soft-delete (close) secondary workspace", async () => {
        const closeRes = await owner.api.post(`/api/v1/workspaces/${ws2.id}/close`, {
          data: { confirmName: ws2.name },
        });
        expect(closeRes.ok(), `close workspace failed: ${await closeRes.text()}`).toBe(true);
      });
    } finally {
      await ownerCtx.close();
      await memberCtx.close();
      await owner.api.dispose();
      await member.api.dispose();
    }
  });
});
