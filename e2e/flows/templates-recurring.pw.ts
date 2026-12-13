import {
  type Browser,
  expect,
  type Locator,
  type Page,
  type Response,
  test,
} from "@playwright/test";
import pg from "pg";
import { loadE2EEnvironment, syntheticEmail } from "../env";
import {
  type BootstrappedContact,
  type BootstrappedUser,
  type BootstrappedWorkspace,
  bootstrapContact,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { DATABASE_URL_ENV, normalizeDatabaseUrl } from "../helpers/db-expiry";
import { decodeJson, IdNameSchema, IdSchema } from "../helpers/decode";
import { MailpitClient } from "../helpers/mailpit";
import { waitForWarmWorkspace } from "../helpers/offline";
import { extractPdfText } from "../helpers/pdf";

const env = loadE2EEnvironment();
const documentNumberPattern = /\d{4}-\d{4}/;
// The preview stack sweeps due schedules every 15 s (apps/server/src/runtime/crons.ts); a wait
// spans one full interval plus the issuance that the sweep starts.
const sweepWaitMs = 35_000;
// The paused banner shows the stored reason; accept its code and a translated sentence alike.
const missingEmailReason = /contact.*email/i;
const unitPricePattern = /^3000(\.0+)?$/;
// The UI shows the generic invalid-form banner; the per-issue sentence is accepted too.
const blockedSavePattern =
  /Some fields need your attention\.|Add a billing email to the Contact before emailing recurring documents automatically\./;
// E08 goes out as the generic alert mail (packages/core/src/modules/notifications/render.ts).
const pausedAlertSubjectPattern =
  /A recurring invoice was paused\.|Opakovaná fakturace byla pozastavena\./;
const anyRunOutcome = /Issued|Failed/;
// Recurring dates are Prague calendar days in the core; en-CA formats as YYYY-MM-DD.
const pragueDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const attentionBannerPattern = /recurring schedule needs attention/;

interface Session {
  readonly user: BootstrappedUser;
  readonly ws: BootstrappedWorkspace;
  readonly contact: BootstrappedContact;
  readonly page: Page;
}

type TemplateTab = "template" | "schedule" | "runs";

/** Every test owns a workspace, a contact and a browser context so the cases run in parallel. */
const withSession = async (
  browser: Browser,
  lane: string,
  run: (session: Session) => Promise<void>,
): Promise<void> => {
  const user = await loadSharedUser(env);
  const ws = await bootstrapWorkspace(user, {
    name: `Recurring ${lane} ${env.runId}`,
    taxRegime: "vat_payer",
  });
  const contact = await bootstrapContact(user, ws.id, env, `templates-recurring-${lane}`, "buyer");
  const ctx = await openSignedInContext(browser, env, user);
  const page = await ctx.newPage();
  try {
    await run({ user, ws, contact, page });
  } finally {
    await ctx.close();
    await user.api.dispose();
  }
};

const selectUiOption = async (selectRoot: Locator, value: string) => {
  await selectRoot.locator("ui-select-trigger button").click();
  await selectRoot.locator(`ui-select-item[value="${value}"]`).click();
};

const heading = (page: Page): Locator => page.locator("#main h1");

const expectToast = async (page: Page, text: string | RegExp) => {
  await expect(page.getByText(text).first()).toBeVisible();
};

const isoDate = (offsetDays: number): string =>
  pragueDay.format(new Date(Date.now() + offsetDays * 86_400_000));

/** Ids already in `to`'s inbox, so a retry of the test cannot match an earlier attempt's mail. */
const inboxIds = async (mailpit: MailpitClient, to: string): Promise<ReadonlySet<string>> =>
  new Set((await mailpit.search(`to:${to}`)).map((message) => message.ID));

/** Waits for the PUT that W16's "Save schedule" sends for `templateId`. */
const scheduleSaveResponse = (page: Page, templateId: string): Promise<Response> =>
  page.waitForResponse(
    (res) =>
      res.request().method() === "PUT" && res.url().includes(`/templates/${templateId}/schedule`),
  );

const templatesPath = (ws: BootstrappedWorkspace): string => `/w/${ws.slug}/templates`;

const openTemplate = async (
  page: Page,
  ws: BootstrappedWorkspace,
  templateId: string,
  tab: TemplateTab,
) => {
  await page.goto(`${templatesPath(ws)}/${templateId}?tab=${tab}`, {
    waitUntil: "domcontentloaded",
  });
};

const templateCard = (page: Page, name: string): Locator =>
  page.locator('[data-entity-row="true"]').filter({ hasText: name });

const pausedBanner = (page: Page): Locator =>
  page.getByText("Schedule paused due to error", { exact: false });

const removeScheduleButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Remove schedule", exact: true });

/** Prerequisite only: template authoring (4.1) runs through the UI in its own test. */
const seedTemplate = async (
  { user, ws }: Pick<Session, "user" | "ws">,
  name: string,
  contactId: string,
): Promise<string> => {
  const res = await user.api.post(`/api/v1/workspaces/${ws.id}/templates`, {
    data: {
      name,
      kind: "invoice",
      contact: contactId,
      currency: "CZK",
      language: "en",
      due: { inDays: 14 },
      paymentMethod: "bank_transfer",
      lines: [
        {
          description: `${name} service`,
          quantity: "1",
          unit: "mes",
          unitPrice: "3000.00",
          vat: "standard",
        },
      ],
    },
  });
  expect(res.ok(), `seed template failed: ${await res.text()}`).toBe(true);
  return (await decodeJson(res, IdSchema)).id;
};

/**
 * Prerequisite only: a second Contact in the session's workspace. It has no IČO because
 * bootstrapContact's fixed IČO is already held there (contacts/live.ts ensureIcoFree).
 */
const seedContact = async (
  { user, ws }: Pick<Session, "user" | "ws">,
  name: string,
  billingEmails: ReadonlyArray<string>,
): Promise<string> => {
  const res = await user.api.post(`/api/v1/workspaces/${ws.id}/contacts`, {
    data: {
      name,
      address: {
        country: "CZ",
        street: "Na Florenci 2116/15",
        city: "Praha 1",
        postalCode: "110 00",
      },
      billingEmails,
      defaults: { currency: "CZK", language: "en", dueDays: 14 },
    },
  });
  expect(res.ok(), `seed contact failed: ${await res.text()}`).toBe(true);
  return (await decodeJson(res, IdSchema)).id;
};

/** W21: opens the Contact editor and types `email` as the first invoicing email ("" clears it). */
const editContactEmail = async (
  page: Page,
  ws: BootstrappedWorkspace,
  contactId: string,
  email: string,
) => {
  await page.goto(`/w/${ws.slug}/contacts/${contactId}?mode=edit`, {
    waitUntil: "domcontentloaded",
  });
  const field = page.locator("#contact-email-0");
  await expect(field).toBeVisible();
  await field.fill(email);
};

const saveContactEditor = async (page: Page) => {
  await page.locator("#contact-email-0").blur();
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-autosave", "Saved", {
    timeout: 10_000,
  });
};

const setContactEmail = async (
  page: Page,
  ws: BootstrappedWorkspace,
  contactId: string,
  email: string,
) => {
  await editContactEmail(page, ws, contactId, email);
  await saveContactEditor(page);
};

/** W16: fills the schedule editor (monthly, auto-send on) without saving. */
const fillSchedule = async (page: Page, startOn: string) => {
  await expect(page.locator("#sched-count")).toHaveValue("1");
  await page.locator("#sched-start").fill(startOn);
  await page.locator("#sched-autosend:defined").check();
};

const clickSaveSchedule = async (page: Page) => {
  await page.getByRole("button", { name: "Save schedule", exact: true }).click();
};

const submitSchedule = async (page: Page, startOn: string) => {
  await fillSchedule(page, startOn);
  await clickSaveSchedule(page);
};

const saveSchedule = async (
  page: Page,
  ws: BootstrappedWorkspace,
  templateId: string,
  startOn: string,
) => {
  await openTemplate(page, ws, templateId, "schedule");
  await submitSchedule(page, startOn);
  await expectToast(page, "Schedule saved.");
  await expect(removeScheduleButton(page)).toBeVisible();
};

const makeScheduleDue = async (templateId: string, dueOn: string): Promise<void> => {
  const rawUrl = process.env[DATABASE_URL_ENV]?.trim();
  if (rawUrl === undefined || rawUrl === "") {
    throw new Error(`${DATABASE_URL_ENV} is not set; cannot advance schedule due date`);
  }
  const client = new pg.Client({ connectionString: normalizeDatabaseUrl(rawUrl) });
  await client.connect();
  try {
    const result = await client.query(
      "UPDATE public.schedules SET start_on = $2::date, next_occurrence = $2::date WHERE template_id = $1 AND detached_at IS NULL AND paused_at IS NULL",
      [templateId, dueOn],
    );
    if (result.rowCount !== 1) {
      throw new Error(
        `Expected to update 1 active schedule for template ${templateId} but updated ${result.rowCount ?? 0}`,
      );
    }
  } finally {
    await client.end();
  }
};

/** Reloads the run history until the sweep has recorded a run with `outcome`, and returns its row. */
const waitForRun = async (
  page: Page,
  ws: BootstrappedWorkspace,
  templateId: string,
  outcome: string | RegExp,
): Promise<Locator> => {
  const row = page.getByRole("row").filter({ hasText: outcome });
  await expect(async () => {
    await openTemplate(page, ws, templateId, "runs");
    await expect(row.first()).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: sweepWaitMs, intervals: [500, 1_000] });
  return row.first();
};

/** W15: authors a new template from the Templates list and returns its id. */
const createTemplateInUi = async (
  { ws, contact, page }: Pick<Session, "ws" | "contact" | "page">,
  template: { readonly name: string; readonly line: string; readonly note: string },
): Promise<string> => {
  await page.goto(templatesPath(ws), { waitUntil: "domcontentloaded" });
  await page.locator("#main").getByText("New template", { exact: true }).first().click();
  await expect(heading(page)).toHaveText("New template");
  await page.locator("#tpl-name").fill(template.name);
  await selectUiOption(page.locator("#tpl-contact"), contact.id);
  await page.locator("#tpl-due-days").fill("14");
  await page.locator('[id^="tl-desc-"]').first().fill(template.line);
  await page.locator('[id^="tl-qty-"]').first().fill("1");
  await page.locator('[id^="tl-unit-"]').first().fill("mes");
  await page.locator('[id^="tl-price-"]').first().fill("3000.00");
  await selectUiOption(page.locator('[id^="tl-vat-"]').first(), "standard");
  await page.locator("#tpl-note").fill(template.note);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const pattern = new RegExp(`^${templatesPath(ws)}/(?!new$)([^/]+)$`);
  // Creating navigates to the new template without a toast (templates.etsx onMutationSucceeded).
  await page.waitForURL((url) => pattern.test(url.pathname));
  await expect(heading(page)).toHaveText(template.name);
  const id = pattern.exec(new URL(page.url()).pathname)?.[1];
  expect(id, `template id in ${page.url()}`).toBeDefined();
  return id ?? "";
};

test.describe("Group 4: Invoice Templates & Recurring Schedules (real Cluster runner)", () => {
  test("4.1–4.4 author a template, draft from it, schedule it and receive the recurring run (E05)", async ({
    browser,
  }) => {
    await withSession(browser, "run", async ({ ws, contact, page }) => {
      const mailpit = new MailpitClient(env);
      const priorMail = await inboxIds(mailpit, contact.email);
      const template = {
        name: "Monthly Hosting Retainer",
        line: "Managed hosting retainer",
        note: "Recurring hosting per the service agreement.",
      };
      let templateId = "";

      await test.step("4.1 create an invoice template in the W15 editor", async () => {
        templateId = await createTemplateInUi({ ws, contact, page }, template);
        await page.getByRole("link", { name: "Back to templates", exact: true }).click();
        const card = templateCard(page, template.name);
        await expect(card).toBeVisible();
        await expect(card).toContainText(contact.name);
      });

      await test.step("4.2 create a draft document from the template", async () => {
        const card = templateCard(page, template.name);
        await card.getByRole("button", { name: "Create document", exact: true }).click();
        const editPattern = new RegExp(`^/w/${ws.slug}/documents/([^/]+)/edit$`);
        await page.waitForURL((url) => editPattern.test(url.pathname));
        const draftId = editPattern.exec(new URL(page.url()).pathname)?.[1] ?? "";
        await expect(page.locator('[id^="line-desc-"]').first()).toHaveValue(template.line);
        await expect(page.locator('[id^="line-price-"]').first()).toHaveValue(unitPricePattern);
        // The editor hydrates from DocumentView, which omits the stored note (documents/service.ts,
        // deferred #430/#478), so the draft PDF is where the template's note shows.
        const pdf = await page.request.get(`/api/v1/workspaces/${ws.id}/documents/${draftId}/pdf`);
        expect(pdf.ok(), `draft PDF failed (${pdf.status()})`).toBe(true);
        const pdfText = extractPdfText(await pdf.body()).text.replace(/\s+/g, " ");
        expect(pdfText).toContain(template.note);
      });

      await test.step("4.3 save a monthly auto-send schedule starting today in W16", async () => {
        await saveSchedule(page, ws, templateId, isoDate(0));
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("#sched-autosend")).toBeChecked();
        await expect(page.locator("#sched-start")).toHaveValue(isoDate(0));
        await expect(pausedBanner(page)).toBeHidden();
      });

      await test.step("4.4 the sweep issues the run, links its document and emails the Contact (E05)", async () => {
        const run = await waitForRun(page, ws, templateId, "Issued");
        await expect(run.getByRole("link")).toHaveText(documentNumberPattern);
        const delivered = await mailpit.waitForMessage({
          to: contact.email,
          afterMessageIds: priorMail,
          timeoutMs: 30_000,
        });
        expect(delivered.Attachments.some((a) => a.FileName.endsWith(".pdf"))).toBe(true);
      });

      // Reuse the issued document and active schedule so the PWA shows both populated screens.
      await test.step("at phone width, periods stay on one row and Apply stays above the editor", async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`/app/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        const periods = page.getByTestId("dashboard-periods").getByRole("radio");
        await expect(periods).toHaveCount(4);
        const tops = await periods.evaluateAll((items) =>
          items.map((item) => Math.round(item.getBoundingClientRect().top)),
        );
        expect(new Set(tops).size).toBe(1);

        await page.goto(`/app/w/${ws.slug}/templates/${templateId}`, {
          waitUntil: "domcontentloaded",
        });
        const apply = page.getByTestId("template-apply");
        const name = page.getByTestId("template-name");
        await expect(apply).toBeInViewport();
        await expect(name).toBeInViewport();
        const top = await apply.evaluate((button) => button.getBoundingClientRect().top);
        await name.hover();
        await page.mouse.wheel(0, 700);
        await expect(name).not.toBeInViewport();
        await expect(apply).toBeInViewport();
        expect(await apply.evaluate((button) => button.getBoundingClientRect().top)).toBe(top);
      });
    });
  });

  test("4.3 W16 blocks an auto-send schedule until the Contact has a billing email", async ({
    browser,
  }) => {
    await withSession(browser, "gate", async ({ user, ws, contact, page }) => {
      // Flow 4.3 branch: the Contact starts without a billing email.
      const contactId = await seedContact({ user, ws }, "No-email subscriber s.r.o.", []);
      const templateId = await seedTemplate({ user, ws }, "Gated retainer", contactId);
      // A future start keeps the sweep from issuing; this test covers only the save gate.
      const startOn = isoDate(30);

      await test.step("4.3 saving with auto-send on is blocked and nothing is stored", async () => {
        await openTemplate(page, ws, templateId, "schedule");
        const blocked = scheduleSaveResponse(page, templateId);
        await submitSchedule(page, startOn);
        const response = await blocked;
        expect(response.status()).toBe(422);
        expect(await response.text()).toContain("schedule.contact_email_required");
        await expect(page.locator("#main").getByText(blockedSavePattern).first()).toBeVisible();
        await expect(removeScheduleButton(page)).toBeHidden();
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("#sched-autosend")).not.toBeChecked();
        await expect(removeScheduleButton(page)).toBeHidden();
      });

      await test.step("4.3 after adding a billing email in W21 the same schedule saves", async () => {
        await setContactEmail(page, ws, contactId, contact.email);
        await saveSchedule(page, ws, templateId, startOn);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("#sched-autosend")).toBeChecked();
        await expect(page.locator("#sched-start")).toHaveValue(startOn);
      });
    });
  });

  test("4.5 a schedule auto-pauses when its Contact loses the billing email (E08), then resumes and ends", async ({
    browser,
  }) => {
    await withSession(browser, "pause", async ({ user, ws, page }) => {
      const mailpit = new MailpitClient(env);
      const lapsingEmail = syntheticEmail(env.runId, "templates-recurring-pause", "lapsing");
      const lapsing = {
        id: await seedContact({ user, ws }, "Lapsing subscriber s.r.o.", [lapsingEmail]),
        email: lapsingEmail,
      };
      const lapsingName = "Lapsing retainer";
      const lapsingId = await seedTemplate({ user, ws }, lapsingName, lapsing.id);
      let priorAlerts: ReadonlySet<string> = new Set();

      await test.step("4.5 save an auto-send schedule, then remove the Contact's billing email in W21", async () => {
        // Save with a future start date so the immediate exact-time wake sleeps instead of racing
        // against the Contact edit, remove the billing email, then make the schedule due for the
        // next preview sweep.
        await saveSchedule(page, ws, lapsingId, isoDate(30));
        await setContactEmail(page, ws, lapsing.id, "");
        await expect(page.locator("#main")).not.toContainText(lapsing.email);
        priorAlerts = await inboxIds(mailpit, user.email);
        await makeScheduleDue(lapsingId, isoDate(0));
      });

      await test.step("4.5 the next run issues nothing and pauses the schedule", async () => {
        const run = await waitForRun(page, ws, lapsingId, anyRunOutcome);
        await expect(
          run,
          "expected the due run after billing-email removal to fail and pause the schedule",
        ).toContainText("Failed");
        await expect(run).toContainText(missingEmailReason);
        await expect(run.getByRole("link")).toHaveCount(0);

        // The run and the pause are written in one transaction (issuance.ts pauseSchedule).
        await openTemplate(page, ws, lapsingId, "schedule");
        await expect(pausedBanner(page)).toContainText(missingEmailReason);
        await expect(
          page.getByRole("button", { name: "Resume schedule", exact: true }),
        ).toBeVisible();

        await page.goto(templatesPath(ws), { waitUntil: "domcontentloaded" });
        await expect(
          page.getByText("1 recurring schedule needs attention (paused after a failure)."),
        ).toBeVisible();
      });

      await test.step("E08 owners and admins get the needs-attention email", async () => {
        // The alert mail names no workspace. The owner is shared across lanes, but no other lane
        // pauses a schedule, so a new paused alert after the staged edits belongs to this test.
        await expect
          .poll(
            async () =>
              (await mailpit.search(`to:${user.email}`)).some(
                (message) =>
                  !priorAlerts.has(message.ID) && pausedAlertSubjectPattern.test(message.Subject),
              ),
            { timeout: 30_000, intervals: [1_000, 2_000] },
          )
          .toBe(true);
      });

      await test.step("4.5 restore the billing email and resume the schedule", async () => {
        await setContactEmail(page, ws, lapsing.id, lapsing.email);
        await openTemplate(page, ws, lapsingId, "schedule");
        await page.getByRole("button", { name: "Resume schedule", exact: true }).click();
        await expectToast(page, "Schedule resumed.");
        await expect(pausedBanner(page)).toBeHidden();
        // Not asserted: re-issuing the held occurrence after resume (issuance.ts pauseWithoutIssue).
      });

      await test.step("4.5 end the schedule", async () => {
        await removeScheduleButton(page).click();
        await expectToast(page, "Schedule removed.");
        await expect(removeScheduleButton(page)).toBeHidden();
        await page.goto(templatesPath(ws), { waitUntil: "domcontentloaded" });
        await expect(templateCard(page, lapsingName)).toBeVisible();
        await expect(page.getByText(attentionBannerPattern)).toBeHidden();
      });
    });
  });
});

test("offline journey replays a template rename on the original record", async ({ browser }) => {
  await withSession(browser, "offline", async (session) => {
    const { user, ws, page, contact } = session;
    const id = await seedTemplate(session, "Original template", contact.id);
    const serverTemplate = async () => {
      const response = await user.api.get(`/api/v1/workspaces/${ws.id}/templates/${id}`);
      expect(response.ok()).toBe(true);
      return decodeJson(response, IdNameSchema);
    };
    await openTemplate(page, ws, id, "template");
    const name = page.locator("#tpl-name");
    await expect(name).toHaveValue("Original template");
    await waitForWarmWorkspace(page, { workspaceId: ws.id, contactId: contact.id, templateId: id });
    await page.context().setOffline(true);
    await name.fill("Offline template");
    await name.blur();
    const pending = page.getByText("Waiting to sync", { exact: true }).first();
    await expect(pending).toBeVisible();
    expect(await serverTemplate()).toEqual({ id, name: "Original template" });
    await page.context().setOffline(false);
    await expect.poll(serverTemplate, { timeout: 45000 }).toEqual({ id, name: "Offline template" });
    await expect(pending).toBeHidden();
  });
});
