import { expect, type Page, test } from "@playwright/test";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedWorkspace,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { waitForUiSdk } from "../helpers/ui-sdk";

/**
 * Imports with problems (ADR 0019): the flow leaves and reopens the session between decisions, so
 * each step also proves that the server and its worker kept the rest.
 */
const env = loadE2EEnvironment();
const sessionUrlPattern = /[?&]session=[0-9a-f-]{36}/;
const desktop = { width: 1280, height: 900 };
const phone = { width: 390, height: 844 };

interface SourceFile {
  readonly name: string;
  readonly content: string;
}

const xml = (root: string, rows: ReadonlyArray<string>): SourceFile => ({
  name: `${root}.xml`,
  content: `<?xml version="1.0" encoding="UTF-8"?>\n<${root}>${rows.join("\n")}</${root}>`,
});

const contacts = xml("subjects", [
  "<subject><id>1</id><name>Studio Nord s.r.o.</name><country>CZ</country><registration_no>25596641</registration_no></subject>",
]);

/** 1000 CZK without VAT makes a total of 1210 CZK. */
const invoice = (source: {
  readonly id: string;
  readonly number: string;
  readonly issuedOn: string;
  readonly dueOn: string;
  readonly paid?: string;
}): string => `<invoice><id>${source.id}</id><document_type>invoice</document_type>
<number>${source.number}</number><subject_id>1</subject_id>
<issued_on>${source.issuedOn}</issued_on><due_on>${source.dueOn}</due_on><currency>CZK</currency>
<lines><line><name>Work</name><quantity>1</quantity><unit_price>1000</unit_price><vat_rate>21</vat_rate></line></lines>
<payments>${
  source.paid === undefined
    ? ""
    : `<payment><id>9${source.id}</id><paid_on>${source.paid}</paid_on><amount>500</amount></payment>`
}</payments></invoice>`;

const expense = (id: string, number: string): string => `<expense><id>${id}</id>
<original_number>${number}</original_number><subject_id>1</subject_id><issued_on>2025-05-05</issued_on>
<currency>CZK</currency><total>1210</total><payments></payments></expense>`;

const upload = ({ name, content }: SourceFile) => ({
  name,
  mimeType: "text/xml",
  buffer: Buffer.from(content),
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });

/** Uploads the files, starts the import, and returns the address of its session. */
const startImport = async (
  page: Page,
  workspace: BootstrappedWorkspace,
  files: ReadonlyArray<SourceFile>,
): Promise<string> => {
  await page.goto(`/w/${workspace.slug}/settings/import-data`, { waitUntil: "domcontentloaded" });
  await waitForUiSdk(page);
  await button(page, "Fakturoid").click();
  await page.getByLabel("Choose files", { exact: true }).setInputFiles(files.map(upload));
  await button(page, "Continue to preview").click();
  await expect(heading(page, "Ready to import")).toBeVisible();
  await button(page, "Start import").click();
  await expect(page).toHaveURL(sessionUrlPattern);
  return page.url();
};

/** Opens the session afresh and enters the issue named by a text in its row. */
const openIssue = async (page: Page, sessionUrl: string, row: string, action: string) => {
  await page.goto(sessionUrl, { waitUntil: "domcontentloaded" });
  await waitForUiSdk(page);
  await page
    .getByRole("listitem")
    .filter({ hasText: row })
    .getByRole("button", { name: action, exact: true })
    .click();
};

test("problems in an import are resolved in place while the rest is imported", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const user = await loadSharedUser(env);
  const workspace = await bootstrapWorkspace(user, { name: "E2E Import Issues" });
  const context = await openSignedInContext(browser, env, user, { viewport: desktop });
  const page = await context.newPage();

  await test.step("a clean import finishes on its own", async () => {
    await startImport(page, workspace, [
      contacts,
      xml("invoices", [
        invoice({ id: "10", number: "2025-001", issuedOn: "2025-05-10", dueOn: "2025-05-24" }),
        invoice({ id: "11", number: "2025-002", issuedOn: "2025-05-11", dueOn: "2025-05-25" }),
      ]),
    ]);
    await expect(heading(page, "Import complete")).toBeVisible({ timeout: 60_000 });
  });

  const whole = xml("expenses", [expense("40", "N-1"), expense("41", "N-2")]);
  const cut = { ...whole, content: whole.content.split("<id>41</id>")[0] ?? "" };
  const sessionUrl = await startImport(page, workspace, [
    contacts,
    xml("invoices", [
      invoice({
        id: "20",
        number: "2025-001",
        issuedOn: "2025-05-10",
        dueOn: "2025-05-24",
        paid: "2025-05-20",
      }),
      invoice({ id: "21", number: "2025-002", issuedOn: "2025-07-01", dueOn: "2025-07-15" }),
      invoice({ id: "22", number: "2025-003", issuedOn: "2025-02-31", dueOn: "2025-08-15" }),
      invoice({ id: "23", number: "2025-004", issuedOn: "2025-08-01", dueOn: "2025-08-15" }),
    ]),
    cut,
  ]);

  await test.step("items without a problem are saved and the others wait", async () => {
    await expect(page.getByRole("button", { name: "Compare invoices", exact: true })).toHaveCount(
      2,
      { timeout: 60_000 },
    );
    await expect(button(page, "Fix date")).toBeVisible();
    await expect(button(page, "Replace file")).toBeVisible();
    await expect(page.getByText("2025-004")).toHaveCount(0);
  });

  await test.step("the issue list and the comparison fit a phone", async () => {
    await page.setViewportSize(phone);
    const compare = page.getByRole("button", { name: "Compare invoices", exact: true }).first();
    const box = await compare.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(280);
    await openIssue(page, sessionUrl, "2025-001", "Compare invoices");
    await expect(heading(page, "Payments if you confirm")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.setViewportSize(desktop);
  });

  await test.step("a match shows its payment before anything is applied", async () => {
    await openIssue(page, sessionUrl, "2025-001", "Compare invoices");
    await expect(page.getByText("Will be added")).toBeVisible();
    await button(page, "Use existing invoice and add payment").click();
    await expect(button(page, "Use existing invoice and add payment")).toHaveCount(0);
  });

  await test.step("a mistyped number is corrected", async () => {
    await openIssue(page, sessionUrl, "2025-002", "Compare invoices");
    await button(page, "Correct invoice number").click();
    const number = page.getByLabel("Invoice number", { exact: true });
    await number.fill("2025-001");
    await expect(page.getByText("This number is already in use.")).toBeVisible();
    await number.fill("2025-012");
    await expect(page.getByText("Available", { exact: true })).toBeVisible();
    await button(page, "Save new number").click();
    await expect(button(page, "Save new number")).toHaveCount(0);
  });

  await test.step("an impossible date is fixed", async () => {
    await openIssue(page, sessionUrl, "2025-003", "Fix date");
    await page.getByLabel("Issue date", { exact: true }).fill("2025-02-28");
    await button(page, "Import this invoice").click();
    await expect(button(page, "Import this invoice")).toHaveCount(0);
  });

  await test.step("a cut-off file is replaced after a preview", async () => {
    await openIssue(page, sessionUrl, "expenses.xml", "Replace file");
    const replacement = page.locator('input[type="file"]');
    await replacement.setInputFiles(upload(contacts));
    await expect(
      page.getByText("This is a contact export. Choose an expense file.", { exact: true }),
    ).toBeVisible();
    await replacement.setInputFiles(upload(whole));
    await expect(heading(page, "Review replacement file")).toBeVisible();
    await button(page, "Import 1 item").click();
    await expect(heading(page, "Import complete")).toBeVisible({ timeout: 60_000 });
  });

  await test.step("the invoices hold what was decided", async () => {
    await page.goto(`/w/${workspace.slug}/documents`, { waitUntil: "domcontentloaded" });
    for (const number of ["2025-001", "2025-002", "2025-003", "2025-004", "2025-012"]) {
      await expect(page.getByText(number, { exact: true }).first()).toBeVisible();
    }
  });
  await context.close();
});

test("an import is reopened from the list, fixed in bulk, and abandoned", async ({ browser }) => {
  test.setTimeout(180_000);
  const user = await loadSharedUser(env);
  const workspace = await bootstrapWorkspace(user, { name: "E2E Import Abandon" });
  const context = await openSignedInContext(browser, env, user, { viewport: phone });
  const page = await context.newPage();
  await startImport(page, workspace, [
    contacts,
    xml("invoices", [
      invoice({ id: "30", number: "2025-030", issuedOn: "2025-02-30", dueOn: "2025-03-15" }),
      invoice({ id: "31", number: "2025-031", issuedOn: "2025-02-30", dueOn: "2025-03-15" }),
      invoice({ id: "32", number: "2025-032", issuedOn: "2025-04-31", dueOn: "2025-05-15" }),
    ]),
  ]);
  await expect(page.getByRole("button", { name: "Fix date", exact: true })).toHaveCount(3, {
    timeout: 60_000,
  });

  await page.goto(`/w/${workspace.slug}/settings/import-data`, { waitUntil: "domcontentloaded" });
  await waitForUiSdk(page);
  await expect(heading(page, "Open imports")).toBeVisible();
  await button(page, "Review issues").click();
  await expect(page).toHaveURL(sessionUrlPattern);
  const sessionUrl = page.url();

  await openIssue(page, sessionUrl, "2025-030", "Fix date");
  await page.getByLabel("Issue date", { exact: true }).fill("2025-02-28");
  await page.getByRole("button", { name: "Preview bulk fix" }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await button(page, "Import 2 invoices").click();
  await expect(heading(page, "Preview issue date changes")).toHaveCount(0);

  await openIssue(page, sessionUrl, "2025-032", "Fix date");
  await button(page, "Back to issues").or(button(page, "Import issues")).first().click();
  await button(page, "Import details and options").click();
  await button(page, "Abandon import").click();
  await expect(page.getByText("You can’t resume this import")).toBeVisible();
  await expect(page.getByText("deleted", { exact: false })).toHaveCount(1);
  await button(page, "Abandon import").click();
  await expect(heading(page, "Import abandoned")).toBeVisible({ timeout: 60_000 });
  await context.close();
});
