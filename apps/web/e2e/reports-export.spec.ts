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

// Bun also discovers *.spec.ts, so register these tests only under Playwright.
const browserTest = globalThis.Bun === undefined ? test : undefined;

browserTest?.use({ locale: "en" });

browserTest?.(
  "resumes a running workspace export after reload and downloads its ZIP",
  async ({ page }) => {
    await page.addInitScript(() => {
      const original = URL.createObjectURL;
      URL.createObjectURL = (blob) => {
        if (blob instanceof Blob)
          document.documentElement.setAttribute("data-download-type", blob.type);
        return original(blob);
      };
    });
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
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    }
    expect(Buffer.concat(chunks)).toEqual(zip);
    await expect(page.locator("html")).toHaveAttribute("data-download-type", "application/zip");
  },
);

browserTest?.("shows a failed workspace export without offering a download", async ({ page }) => {
  await page.route(exportEndpoint, (route) => route.fulfill({ status: 202, json: job }));
  await page.route(jobEndpoint, (route) => route.fulfill({ json: { ...job, status: "failed" } }));

  await page.goto(reportPath);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Start workspace export" }).click();
  await expect(dialog.getByText("Workspace export failed.")).toBeVisible();
  await expect(dialog.getByText("Download workspace export", { exact: true })).toHaveCount(0);
});

browserTest?.(
  "retries status with the current ID and clears a missing export",
  async ({ page }) => {
    await page.route(exportEndpoint, (route) => route.fulfill({ status: 202, json: job }));
    await page.route(jobEndpoint, (route) => route.fulfill({ status: 503, json: {} }));
    await page.goto(reportPath);
    const open = page.getByRole("button", { name: "Export", exact: true });
    await open.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Start workspace export" }).click();
    const retry = dialog.getByRole("button", { name: "Check export status" });
    await expect(retry).toBeVisible();
    await page.evaluate(() => localStorage.clear());

    await page.route(jobEndpoint, (route) => route.fulfill({ json: { ...job, status: "ready" } }));
    await retry.click();
    const download = dialog.getByRole("button", { name: "Download workspace export" });
    await expect(download).toBeVisible();

    await page.route(jobEndpoint, (route) =>
      route.fulfill({ status: 404, json: { _tag: "NotFound", entity: "Export", id: job.id } }),
    );
    await page.keyboard.press("Escape");
    await open.click();
    await expect(retry).toBeVisible();
    await expect(download).toHaveCount(0);
  },
);

browserTest?.(
  "opens an export started in Settings and clears it when the file is gone",
  async ({ page }) => {
    let starts = 0;
    await page.route(exportEndpoint, (route) => {
      starts++;
      return route.fulfill({ status: 202, json: job });
    });
    await page.route(jobEndpoint, (route) => route.fulfill({ json: { ...job, status: "ready" } }));
    await page.route(`${jobEndpoint}/file`, (route) => route.fulfill({ status: 404, json: {} }));

    await page.goto("/w/novak-design/settings/danger-zone");
    await page.getByRole("button", { name: "Export all data" }).click();
    await expect(page.getByText("Archive export started.")).toBeVisible();

    await page.goto(reportPath);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Workspace export ready.")).toBeVisible();
    expect(starts).toBe(1);

    const download = dialog.getByRole("button", { name: "Download workspace export" });
    await download.click();
    await expect(download).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Start workspace export" })).toBeEnabled();
  },
);
