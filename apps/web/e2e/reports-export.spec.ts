import { expect, test } from "@playwright/test";

const reportPath = "/w/novak-design/reports/revenue?period=2026";
const exportEndpoint = "**/api/v1/workspaces/*/exports";
const job = {
  id: "0193a637-1000-7000-8000-000000000001",
  status: "running",
  createdAt: "2026-12-01T10:00:00Z",
  readyAt: null,
  expiresAt: null,
  sizeBytes: null,
} as const;
const jobEndpoint = `${exportEndpoint}/${job.id}`;
const filename = "novak-design-backup.zip";
const zip = Buffer.from("504b0506000000000000000000000000000000000000", "hex");

test.use({ locale: "en" });

test("resumes a running workspace export after reload and downloads its ZIP", async ({ page }) => {
  let starts = 0;
  let statusResponse: object = job;
  await page.route(exportEndpoint, (route) => {
    expect(route.request().method()).toBe("POST");
    starts++;
    return route.fulfill({ status: 202, json: job });
  });
  await page.route(jobEndpoint, (route) =>
    route.fulfill({
      json: statusResponse,
    }),
  );
  await page.route(`${jobEndpoint}/file`, (route) =>
    route.fulfill({
      contentType: "application/zip",
      headers: { "content-disposition": `attachment; filename="${filename}"` },
      body: zip,
    }),
  );

  await page.goto(reportPath);
  const openExport = page.getByRole("button", { name: "Export", exact: true });
  await openExport.click();
  const dialog = page.getByRole("dialog");
  const poll = page.waitForResponse(jobEndpoint);
  await dialog.getByRole("button", { name: "Start workspace export" }).click();
  await expect(dialog.getByText("Preparing workspace export…")).toBeVisible();
  expect((await poll).request().method()).toBe("GET");

  await page.reload();
  await openExport.click();
  await expect(dialog.getByText("Preparing workspace export…")).toBeVisible();
  statusResponse = {
    ...job,
    status: "ready",
    readyAt: "2026-12-01T10:01:00Z",
    expiresAt: "2026-12-08T10:01:00Z",
    sizeBytes: zip.length,
  };
  await expect(dialog.getByText("Workspace export ready.")).toBeVisible();
  expect(starts).toBe(1);

  const downloadEvent = page.waitForEvent("download");
  await dialog.getByText("Download workspace export", { exact: true }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(filename);
  expect(await download.failure()).toBeNull();
});

test("shows a failed workspace export without offering a download", async ({ page }) => {
  await page.route(exportEndpoint, (route) => route.fulfill({ status: 202, json: job }));
  await page.route(jobEndpoint, (route) => route.fulfill({ json: { ...job, status: "failed" } }));

  await page.goto(reportPath);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Start workspace export" }).click();
  await expect(dialog.getByText("Workspace export failed.")).toBeVisible();
  await expect(dialog.getByText("Download workspace export", { exact: true })).toHaveCount(0);
});
