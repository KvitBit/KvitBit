import { describe, expect, test } from "bun:test";
import { chromium, type Page } from "@playwright/test";

const sample = async (page: Page, color: string) => {
  await page.setContent(
    `<style>@page { margin: 0 } body { margin: 0 } footer { break-before: page; background: ${color}; height: 100px }</style><main>Invoice</main><footer>Updated footer ${color}</footer>`,
  );
  return (await page.pdf({ format: "A4", printBackground: true })).toString("base64");
};

const show = (page: Page, pdf: string) =>
  page.evaluate((data) => {
    document.body.setAttribute("data-pdf", data);
    globalThis.dispatchEvent(new Event("sample"));
  }, pdf);

const executablePath = chromium.executablePath();
describe.skipIf(!(await Bun.file(executablePath).exists()))("Web PDF preview", () => {
  test("PDF edits keep a painted page until the replacement is ready", async () => {
    const bundle = await Bun.build({
      entrypoints: [`${import.meta.dir}/../testing/pdf-preview.web.tsx`],
      target: "browser",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const script = bundle.outputs[0];
    if (!bundle.success || script === undefined) throw new Error(String(bundle.logs));
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const red = await sample(page, "#cc0000");
      const green = await sample(page, "#00bb00");
      await page.setContent("<body></body>");
      await page.evaluate(() => {
        Reflect.deleteProperty(Uint8Array, "fromBase64");
      });
      await page.addScriptTag({ type: "module", content: await script.text() });
      await show(page, red);
      await page.waitForSelector("canvas:nth-child(2)");
      const frames = await page.evaluate((data) => {
        const colors: string[] = [];
        const read = () => {
          const pixel = document
            .querySelector<HTMLCanvasElement>("canvas:nth-child(2)")
            ?.getContext("2d")
            ?.getImageData(400, 20, 1, 1).data;
          return pixel === undefined ? "blank" : `${pixel[0]},${pixel[1]},${pixel[2]}`;
        };
        colors.push(read());
        document.body.setAttribute("data-pdf", data);
        globalThis.dispatchEvent(new Event("sample"));
        const { promise, resolve } = Promise.withResolvers<string[]>();
        const check = () => {
          const color = read();
          colors.push(color);
          if (color === "0,187,0" || colors.length > 180) resolve(colors);
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
        return promise;
      }, green);
      expect(new Set(frames)).toEqual(new Set(["204,0,0", "0,187,0"]));
      expect(frames.at(-1)).toBe("0,187,0");
      await show(page, btoa("invalid"));
      const link = page.getByRole("link", { name: "Download PDF" });
      await link.waitFor({ timeout: 3000 });
      await show(page, btoa("latest"));
      await page.waitForSelector(`a[href="data:application/pdf;base64,${btoa("latest")}"]`);
    } finally {
      await browser.close();
    }
  }, 30000);
});
