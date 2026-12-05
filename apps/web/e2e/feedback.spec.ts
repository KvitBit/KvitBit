import { decodeFeedbackScreenshotBytes, FeedbackSubmission } from "@kvitbit/api-contract";
import { expect, type Page, test } from "@playwright/test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const feedbackAssetPattern = /\/assets\/feedback-overlay-[^/]+\.js$/;
const privateFeedbackPattern = /fixture-secret|private-fragment/;
const privateSharePattern = /demo-unpaid-czk|fixture-secret|private-fragment/;
const hiddenTextPattern = /fixture-hidden-text/i;
const signInPathPattern = /\/sign-in$/;
const pinsButtonPattern = /^Pins /;

const submissionJson = Schema.fromJsonString(FeedbackSubmission);
const jsonBody = Schema.fromJsonString(Schema.Json);
const decodeSubmission = Schema.decodeEffect(submissionJson);
const decodeBody = Schema.decodeEffect(jsonBody);
const encodeBody = Schema.encodeEffect(jsonBody);

const readSubmission = (payload: string | null) => {
  if (payload === null) throw new Error("Missing feedback request body");
  const submission = decodeSubmission(payload).pipe(Effect.runSync);
  // Preserve every wire field when checking for private text.
  const body = decodeBody(payload).pipe(Effect.flatMap(encodeBody), Effect.runSync);
  return { submission, body };
};

const overlay = "[data-kb-visual-feedback]";
const dashboard = "/w/novak-design";
const isFeedbackAsset = (url: string) => feedbackAssetPattern.test(url);

const session = (page: Page, feedbackEnabled: boolean) =>
  page.route("**/api/auth/get-session", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), feedbackEnabled } });
  });

const elementsOf = (submission: FeedbackSubmission) =>
  Arr.flatMap(submission.attachments, ({ element }) => (element === undefined ? [] : [element]));

const areaAround = async (page: Page, selector: string) => {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`Missing bounds for ${selector}`);
  const startX = Math.max(8, Math.round(box.x) - 12);
  const startY = Math.max(8, Math.round(box.y) - 12);
  const endX = Math.round(box.x + Math.max(box.width, 140)) + 16;
  const endY = Math.round(box.y + Math.max(box.height, 48)) + 32;
  return { startX, startY, endX, endY };
};

const drag = async (page: Page, area: Awaited<ReturnType<typeof areaAround>>) => {
  await page.mouse.move(area.startX, area.startY);
  await page.mouse.down();
  await page.mouse.move(area.endX, area.endY, { steps: 6 });
  await page.mouse.up();
};

const captureSubmission = async (page: Page, comment: string) => {
  const issueUrl = "https://github.com/example/kvitbit/issues/43";
  await page.route("**/api/feedback", (route) =>
    route.fulfill({ status: 201, json: { issueNumber: 43, issueUrl, title: "Feedback" } }),
  );
  const picker = page.locator(overlay);
  await picker.getByRole("textbox", { name: "What should change?" }).fill(comment);
  const requested = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/feedback",
  );
  await picker.getByRole("button", { name: "Send to GitHub" }).click();
  return readSubmission((await requested).postData());
};

if (!("Bun" in globalThis)) {
  test.use({ locale: "en-US" });

  test("does not request the picker chunk for a signed-in non-owner", async ({ page }) => {
    const loaded: string[] = [];
    page.on("request", (request) => {
      if (isFeedbackAsset(request.url())) loaded.push(request.url());
    });
    await session(page, false);
    await page.goto(dashboard);
    await expect(page.locator("#main h1")).toBeVisible();
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toHaveCount(0);
    expect(loaded).toEqual([]);
  });

  test("toggles picking with f and leaves text entry alone", async ({ page }, info) => {
    await session(page, true);
    await page.goto(dashboard);
    const picker = page.locator(overlay);
    const launch = picker.getByRole("button", { name: "Feedback", exact: true });
    const stop = picker.getByRole("button", { name: "Stop picking", exact: true });
    const hint = picker.locator("#pick kbd");
    await expect(launch).toHaveAttribute("aria-keyshortcuts", "f");
    await expect(hint).toHaveText("F");
    await expect(hint).toBeVisible({ visible: info.project.name === "desktop" });

    await page.keyboard.press("f");
    await expect(stop).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("f");
    await expect(launch).toHaveAttribute("aria-pressed", "false");
    await expect(launch).toBeFocused();

    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "shortcut-input";
      const textarea = document.createElement("textarea");
      textarea.id = "shortcut-textarea";
      const editor = document.createElement("div");
      editor.id = "shortcut-editor";
      editor.contentEditable = "true";
      document.body.append(input, textarea, editor);
    });
    for (const id of ["shortcut-input", "shortcut-textarea", "shortcut-editor"]) {
      const field = page.locator(`#${id}`);
      await field.focus();
      await page.keyboard.press("f");
      const contents = () => (id === "shortcut-editor" ? field.textContent() : field.inputValue());
      await expect.poll(contents).toBe("f");
      await expect(launch).toHaveAttribute("aria-pressed", "false");
    }

    await launch.focus();
    await page.keyboard.press("f");
    await page.locator("#main h1").click();
    const comment = picker.getByRole("textbox", { name: "What should change?" });
    await expect(comment).toBeFocused();
    await page.keyboard.press("f");
    await expect(comment).toHaveValue("f");
    await expect(launch).toHaveAttribute("aria-pressed", "false");

    await picker.getByRole("button", { name: "Close" }).focus();
    await page.keyboard.press("f");
    await expect(stop).toHaveAttribute("aria-pressed", "true");
    await expect(comment).toBeHidden();
  });

  test("sends on Enter and inserts a line break on Ctrl or Cmd+Enter", async ({ page }) => {
    await session(page, true);
    await page.goto(dashboard);
    const issueUrl = "https://github.com/example/kvitbit/issues/44";
    const requests: string[] = [];
    await page.route("**/api/feedback", async (route) => {
      requests.push(route.request().postData() ?? "");
      await route.fulfill({ status: 201, json: { issueNumber: 44, issueUrl, title: "Feedback" } });
    });
    const picker = page.locator(overlay);
    await picker.getByRole("button", { name: "Feedback", exact: true }).click();
    await page.locator("#main h1").click();
    const comment = picker.getByRole("textbox", { name: "What should change?" });
    await expect(comment).toBeFocused();
    await comment.pressSequentially("First line");
    await page.keyboard.press("Control+Enter");
    await page.keyboard.press("Meta+Enter");
    await comment.pressSequentially("Third line");
    await expect(comment).toHaveValue("First line\n\nThird line");
    expect(requests).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(picker.getByRole("link", { name: "Feedback sent (#44)" })).toBeVisible();
    const [payload] = requests;
    expect(readSubmission(payload ?? null).submission.comment).toBe("First line\n\nThird line");
  });

  test("keeps Ctrl+K and Cmd+K for the workspace switcher", { tag: "@desktop" }, async ({
    page,
  }) => {
    await session(page, true);
    await page.goto(dashboard);
    const launch = page.locator(overlay).getByRole("button", { name: "Feedback", exact: true });
    const switcher = page.getByTestId("workspace-switcher");
    await expect(launch).toBeVisible();
    for (const [platform, key] of [
      ["Linux x86_64", "Control+k"],
      ["MacIntel", "Meta+k"],
    ] as const) {
      await page.evaluate((navigatorPlatform) => {
        Object.defineProperty(navigator, "platform", {
          value: navigatorPlatform,
          configurable: true,
        });
      }, platform);
      await page.keyboard.press(key);
      await expect(switcher).toHaveAttribute("aria-expanded", "true");
      await expect(launch).toHaveAttribute("aria-pressed", "false");
      await switcher.click();
      await expect(switcher).toHaveAttribute("aria-expanded", "false");
    }
  });

  test("ignores f after the pathname changes", async ({ page }) => {
    await session(page, true);
    await page.goto(dashboard);
    const launch = page.locator(overlay).getByRole("button", { name: "Feedback", exact: true });
    await expect(launch).toBeEnabled();
    const unhandled = await page.evaluate(() => {
      const originalUrl = location.href;
      history.replaceState(history.state, "", "/legal/terms");
      const unhandledKey = document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true }),
      );
      history.replaceState(history.state, "", originalUrl);
      return unhandledKey;
    });
    expect(unhandled).toBe(true);
    await expect(launch).toHaveAttribute("aria-pressed", "false");
  });

  test.describe("Czech labels", () => {
    test.use({ locale: "cs-CZ" });

    test("keeps the picker button's translated accessible names", async ({ page }) => {
      await session(page, true);
      await page.goto(dashboard);
      const picker = page.locator(overlay);
      await expect(
        picker.getByRole("button", { name: "Zpětná vazba", exact: true }),
      ).toHaveAttribute("aria-keyshortcuts", "f");
      await page.keyboard.press("f");
      await expect(
        picker.getByRole("button", { name: "Ukončit výběr", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    });
  });

  test("captures an area and adds more screenshots to the same feedback with +", async ({
    page,
  }) => {
    await session(page, true);
    await page.goto(dashboard);
    const picker = page.locator(overlay);
    const launch = picker.getByRole("button", { name: "Feedback", exact: true });
    await expect(launch).toBeVisible();
    for (const removed of ["Add a pin", "Attach area", "Remove pin", "Select area"]) {
      await expect(picker.getByRole("button", { name: removed, exact: true })).toHaveCount(0);
    }

    await launch.click();
    await expect(picker.getByRole("button", { name: "Stop picking", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(launch).toHaveAttribute("aria-pressed", "false");
    await expect(launch).toBeFocused();

    const area = await areaAround(page, "#main h1");
    await launch.click();
    await page.mouse.move(area.startX, area.startY);
    await page.mouse.down();
    await page.mouse.move(area.endX, area.endY, { steps: 6 });
    await expect(picker.locator("#area-selection")).toBeVisible();
    await page.mouse.up();

    const first = picker.getByRole("img", { name: "Screenshot 1", exact: true });
    await expect(first).toBeVisible();
    await expect
      .poll(() =>
        first.evaluate(
          (node) => node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await expect(picker.getByText("Pin 1 of 1")).toBeVisible();

    // "+" re-enters picking; a clicked element joins the same feedback with its own screenshot.
    const comment = picker.getByRole("textbox", { name: "What should change?" });
    await comment.fill("Tighten spacing in this header area.");
    await picker.getByRole("button", { name: "Add a screenshot", exact: true }).click();
    await expect(comment).toBeHidden();
    await page.locator("#main h2").first().click();
    await expect(picker.getByRole("img", { name: "Screenshot 2", exact: true })).toBeVisible();
    await expect(picker.getByText("Pin 1 of 1")).toBeVisible();
    await expect(comment).toHaveValue("Tighten spacing in this header area.");

    // Escape while adding returns to the same feedback without changing it.
    await picker.getByRole("button", { name: "Add a screenshot", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(comment).toBeVisible();
    await expect(picker.getByRole("img", { name: "Screenshot 3", exact: true })).toHaveCount(0);

    const { submission, body } = await captureSubmission(
      page,
      "Tighten spacing in this header area.",
    );
    expect(body).not.toContain("selector");
    expect(body).not.toContain("domPath");
    const [areaShot, elementShot] = submission.attachments;
    if (areaShot === undefined || elementShot === undefined) throw new Error("Missing attachments");
    expect(submission.attachments).toHaveLength(2);
    expect(areaShot.element).toBeUndefined();
    expect(areaShot.screenshot.rect).toEqual({
      x: area.startX,
      y: area.startY,
      width: area.endX - area.startX,
      height: area.endY - area.startY,
    });
    expect(areaShot.screenshot.width).toBeGreaterThanOrEqual(area.endX - area.startX);
    expect(elementShot.element?.tag).toBe("h2");
    const decodedBytes = decodeFeedbackScreenshotBytes(areaShot.screenshot);
    expect(decodedBytes?.byteLength ?? 0).toBeGreaterThan(200);
    expect(decodeFeedbackScreenshotBytes(elementShot.screenshot)).toBeDefined();

    // Verify the rendered image contains non-uniform pixels from the real page.
    const distinctColors = await page.evaluate(
      async ({ mimeType, dataBase64 }) => {
        const img = new Image();
        img.src = `data:${mimeType};base64,${dataBase64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (ctx === null) return 0;
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const colors = new Set<number>();
        for (let i = 0; i < data.length; i += 16) {
          colors.add(((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0));
          if (colors.size > 4) break;
        }
        return colors.size;
      },
      { mimeType: areaShot.screenshot.mimeType, dataBase64: areaShot.screenshot.dataBase64 },
    );
    expect(distinctColors).toBeGreaterThan(1);
    await expect(picker.getByRole("button", { name: pinsButtonPattern })).toBeHidden();
  });

  test("removing the last screenshot discards the feedback", async ({ page }) => {
    await session(page, true);
    await page.goto(dashboard);
    const picker = page.locator(overlay);
    const launch = picker.getByRole("button", { name: "Feedback", exact: true });
    const comment = picker.getByRole("textbox", { name: "What should change?" });
    await launch.click();
    await page.locator("#main h1").click();
    await comment.fill("Keep me until the last image goes.");
    await picker.getByRole("button", { name: "Add a screenshot", exact: true }).click();
    await drag(page, await areaAround(page, "#main h1"));
    await expect(picker.getByRole("img", { name: "Screenshot 2", exact: true })).toBeVisible();

    await picker.getByRole("button", { name: "Remove screenshot 1", exact: true }).click();
    await expect(picker.getByRole("img", { name: "Screenshot 2", exact: true })).toHaveCount(0);
    await expect(comment).toHaveValue("Keep me until the last image goes.");
    await picker.getByRole("button", { name: "Remove screenshot 1", exact: true }).click();
    await expect(comment).toBeHidden();
    await expect(picker.getByRole("button", { name: "Pin 1", exact: true })).toHaveCount(0);
    await expect(picker.getByRole("button", { name: pinsButtonPattern })).toBeHidden();
    await expect(launch).toBeFocused();
  });

  test("lists feedback on the page and pages through it with chevrons", async ({ page }) => {
    await session(page, true);
    await page.goto(dashboard);
    const picker = page.locator(overlay);
    const launch = picker.getByRole("button", { name: "Feedback", exact: true });
    const close = picker.getByRole("button", { name: "Close", exact: true });
    const comment = picker.getByRole("textbox", { name: "What should change?" });
    const pins = picker.getByRole("button", { name: pinsButtonPattern });
    const previous = picker.getByRole("button", { name: "Previous pin", exact: true });
    const next = picker.getByRole("button", { name: "Next pin", exact: true });

    // Closing a feedback without a comment discards it.
    await launch.click();
    await page.locator("#main h1").click();
    await expect(comment).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(comment).toBeHidden();
    await expect(picker.getByRole("button", { name: "Pin 1", exact: true })).toHaveCount(0);
    await expect(pins).toBeHidden();

    // Each new selection starts its own feedback.
    await launch.click();
    await page.locator("#main h1").click();
    await comment.fill("Heading feedback");
    await close.click();
    await expect(pins).toHaveText("Pins (1)");
    await expect(pins).toBeFocused();
    await launch.click();
    await page.locator("#main h2").first().click();
    await expect(picker.getByText("Pin 2 of 2")).toBeVisible();
    await expect(comment).toHaveValue("");
    await comment.fill("Summary feedback");
    await expect(next).toBeDisabled();
    await previous.click();
    await expect(picker.getByText("Pin 1 of 2")).toBeVisible();
    await expect(comment).toHaveValue("Heading feedback");
    await expect(previous).toBeDisabled();
    await next.click();
    await expect(comment).toHaveValue("Summary feedback");
    await close.click();
    await expect(comment).toBeHidden();
    await expect(pins).toHaveText("Pins (2)");

    // "Pins" opens a list instead of jumping to the last feedback.
    await pins.click();
    await expect(pins).toHaveAttribute("aria-expanded", "true");
    await expect(comment).toBeHidden();
    const list = picker.locator("#pin-list");
    await expect(list.getByRole("button")).toHaveCount(2);
    await expect(list.getByRole("button").first()).toContainText("Heading feedback");
    await list.getByRole("button", { name: "Pin 2 Summary feedback · 1 screenshots" }).click();
    await expect(list).toBeHidden();
    await expect(picker.getByText("Pin 2 of 2")).toBeVisible();
    await expect(comment).toHaveValue("Summary feedback");
  });

  test("keeps feedback after a failed send and sends each feedback as its own issue", async ({
    page,
  }) => {
    const submissions: ReturnType<typeof readSubmission>[] = [];
    const issueUrl = "https://github.com/example/kvitbit/issues/42";
    const firstResponse = Promise.withResolvers<void>();
    await session(page, true);
    await page.route("**/api/feedback", async (route) => {
      submissions.push(readSubmission(route.request().postData()));
      if (submissions.length === 1) {
        await firstResponse.promise;
        await route.fulfill({ status: 502, json: {} });
      } else {
        await route.fulfill({
          status: 201,
          json: { issueNumber: 42, issueUrl, title: "Dashboard" },
        });
      }
    });
    const loaded = page.waitForRequest((request) => isFeedbackAsset(request.url()));
    await page.goto(`${dashboard}?token=fixture-secret#private-fragment`);
    await loaded;
    const picker = page.locator(overlay);
    const launch = picker.getByRole("button", { name: "Feedback", exact: true });
    const heading = page.locator("#main h1");
    await launch.click();
    await heading.hover();
    await picker.locator("#highlight").waitFor({ state: "visible" });
    await heading.click();
    await expect(picker.getByRole("button", { name: "Pin 1", exact: true })).toBeVisible();
    const comment = picker.getByRole("textbox", { name: "What should change?" });
    await comment.fill("Align the heading and the summary.");

    await page.evaluate(() => {
      const browserConsole = globalThis.console;
      for (let i = 0; i < 23; i++) {
        browserConsole.warn("fixture-secret", i);
      }

      browserConsole.error("fixture-secret");
      globalThis.dispatchEvent(new ErrorEvent("error", { message: "fixture-secret" }));
      globalThis.dispatchEvent(
        new PromiseRejectionEvent("unhandledrejection", {
          promise: Promise.resolve(),
          reason: "fixture-secret",
        }),
      );
    });
    const send = picker.getByRole("button", { name: "Send to GitHub" });
    try {
      // Sending closes the composer at once while the request is still pending.
      await send.click();
      await expect(comment).toBeHidden();
      await expect(picker.getByRole("button", { name: "Pin 1", exact: true })).toHaveCount(0);
      await expect(
        picker.locator(".toast").getByText("Sending feedback…", { exact: true }),
      ).toBeVisible();
      await expect(launch).toBeEnabled();
      await expect(launch).toBeFocused();
    } finally {
      firstResponse.resolve();
    }
    await expect(picker.getByRole("alert")).toHaveText("Feedback could not be sent. Try again.");
    await expect(
      picker.locator(".toast").getByText("Sending feedback…", { exact: true }),
    ).toBeHidden();
    await expect(comment).toHaveValue("Align the heading and the summary.");
    await page.clock.install();
    await send.click();
    await expect(comment).toBeHidden();
    const created = picker.getByRole("link", { name: "Feedback sent (#42)" });
    await expect(created).toHaveAttribute("href", issueUrl);
    await page.clock.runFor(9_000);
    await expect(created).toBeVisible();
    await page.clock.runFor(1_500);
    await expect(created).toBeHidden();
    await expect(picker.getByRole("button", { name: "Pin 1", exact: true })).toHaveCount(0);

    const [firstRequest, secondRequest] = submissions;
    if (firstRequest === undefined || secondRequest === undefined)
      throw new Error("Missing feedback requests");
    const { submission: first } = firstRequest;
    const { submission: second } = secondRequest;
    expect(first.comment).toBe("Align the heading and the summary.");
    expect(Arr.map(elementsOf(first), (element) => element.tag)).toEqual(["h1"]);
    expect(second.attachments).toEqual(first.attachments);
    expect(first.page.url).toBe(new URL(dashboard, page.url()).href);
    expect(first.diagnostics).toHaveLength(20);
    expect(Arr.map(first.diagnostics.slice(-4), (event) => event.kind)).toEqual([
      "warn",
      "error",
      "onerror",
      "unhandledrejection",
    ]);
    expect(firstRequest.body).not.toMatch(privateFeedbackPattern);
  });

  test("redacts share tokens and suppresses automatic text on token-bearing pages", async ({
    page,
  }) => {
    await session(page, true);
    await page.goto("/i/demo-unpaid-czk?fixture-secret=1#private-fragment");
    const picker = page.locator(overlay);
    await picker.getByRole("button", { name: "Feedback", exact: true }).click();
    await page.locator("#main h1").click();
    const { submission, body } = await captureSubmission(page, "Adjust the title.");
    expect(submission.page.url).toBe(`${new URL(page.url()).origin}/[redacted]`);
    expect(elementsOf(submission)[0]).toMatchObject({ tag: "h1", accessibleName: "", text: "" });
    expect(body).not.toMatch(privateSharePattern);
  });

  test("omits an active private link and its enclosing text on the document Share tab", async ({
    page,
  }) => {
    await session(page, true);
    await page.goto(`${dashboard}/documents/0193a000-0000-7000-8000-000000000259?tab=share`);
    const row = page.locator('[data-slot="share-url"]');
    const link = row.locator("span[data-feedback-private]");
    await expect(link).toContainText("/i/demo-share-token-0041");
    const picker = page.locator(overlay);
    await picker.getByRole("button", { name: "Feedback", exact: true }).click();
    await link.click();
    await picker.getByRole("button", { name: "Add a screenshot" }).click();
    await row.click({ position: { x: 2, y: 2 } });
    const { submission, body } = await captureSubmission(page, "Adjust the share controls.");
    expect(
      Arr.map(elementsOf(submission), ({ tag, accessibleName, text }) => ({
        tag,
        accessibleName,
        text,
      })),
    ).toEqual([
      { tag: "span", accessibleName: "", text: "" },
      { tag: "div", accessibleName: "", text: "" },
    ]);
    expect(body).not.toContain("demo-share-token-0041");
  });

  test("omits typed values when pinning an ordinary form container", async ({ page }) => {
    await session(page, true);
    await page.goto(`${dashboard}/settings/issuing-entity`);
    const field = page.locator("#kb-entity-name");
    await field.fill("fixture-private-form-value");
    const formGrid = page.locator('[data-slot="form-grid"]').filter({ has: field });
    await page.locator(overlay).getByRole("button", { name: "Feedback", exact: true }).click();
    await formGrid.scrollIntoViewIfNeeded();
    await formGrid.dispatchEvent("click");
    const { submission, body } = await captureSubmission(page, "Adjust the form layout.");
    expect(elementsOf(submission)[0]).toMatchObject({ tag: "div", accessibleName: "", text: "" });
    expect(body).not.toContain("fixture-private-form-value");
  });

  test("captures rendered text and omits hidden descendants", async ({ page }) => {
    await session(page, true);
    await page.goto(dashboard);
    const heading = page.locator("#main h1");
    await heading.evaluate((element) => {
      const hidden = document.createElement("span");
      hidden.style.display = "none";
      hidden.textContent = "fixture-hidden-text";
      element.style.textTransform = "uppercase";
      element.replaceChildren("Visible title", hidden);
    });
    await page.locator(overlay).getByRole("button", { name: "Feedback", exact: true }).click();
    await heading.dispatchEvent("click");
    const { submission, body } = await captureSubmission(page, "Adjust the title.");
    expect(elementsOf(submission)[0]).toMatchObject({
      tag: "h1",
      accessibleName: "VISIBLE TITLE",
      text: "VISIBLE TITLE",
    });
    expect(body).not.toMatch(hiddenTextPattern);
  });

  test("disposes the picker when the app signs out", async ({ page }) => {
    await session(page, true);
    await page.goto("/legal/terms");
    const picker = page.locator(overlay);
    await expect(picker).toBeAttached();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(signInPathPattern);
    await expect(picker).toHaveCount(0);
    expect(
      await page.evaluate(() => {
        // Return to the former path without remounting so a leaked listener would handle f.
        const signedOutUrl = location.href;
        history.replaceState(history.state, "", "/legal/terms");
        const unhandled = document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true }),
        );
        history.replaceState(history.state, "", signedOutUrl);
        return unhandled;
      }),
    ).toBe(true);
  });

  test("restores diagnostic handlers if the picker fails to mount", async ({ page }) => {
    await session(page, true);
    await page.addInitScript(() => {
      const browserConsole = globalThis.console;
      const { warn, error } = browserConsole;
      const append = Element.prototype.append;
      Element.prototype.append = function (this: Element, ...nodes: Array<Node | string>) {
        let containsOverlay = false;
        for (const node of nodes) {
          if (node instanceof HTMLElement && node.hasAttribute("data-kb-visual-feedback")) {
            containsOverlay = true;
            break;
          }
        }
        if (this === document.body && containsOverlay) {
          const attached = browserConsole.warn !== warn && browserConsole.error !== error;
          Element.prototype.append = append;
          queueMicrotask(() => {
            document.documentElement.dataset["feedbackMountCleaned"] = String(
              attached && browserConsole.warn === warn && browserConsole.error === error,
            );
          });
          throw new Error("Fixture picker mount failure");
        }
        append.apply(this, nodes);
      };
    });
    await page.goto(dashboard);
    await expect(page.locator("html")).toHaveAttribute("data-feedback-mount-cleaned", "true");
    await expect(page.locator("#main h1")).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
  });

  test("pins elements inside an open modal dialog and captures it in area screenshots", async ({
    page,
  }) => {
    await session(page, true);
    await page.goto(`${dashboard}/reports/revenue?period=2026`);
    await page.getByRole("button", { name: "Export" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.evaluate((element) => {
      if (element instanceof HTMLElement) element.style.backgroundColor = "rgb(255, 0, 128)";
    });

    const picker = page.locator(overlay);
    await picker.getByRole("button", { name: "Visual feedback", exact: true }).click();
    await expect(dialog).toBeVisible();

    const dialogTitle = dialog.locator("ui-dialog-title");
    await dialogTitle.click();
    await expect(dialog).toBeVisible();
    await expect(picker.getByRole("textbox", { name: "What should change?" })).toBeVisible();

    await picker.getByRole("button", { name: "Attach area", exact: true }).click();
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    if (box === null) throw new Error("Missing dialog bounding box");
    await page.mouse.move(box.x + 12, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(
      box.x + Math.min(box.width - 12, 160),
      box.y + Math.min(box.height - 12, 120),
      {
        steps: 4,
      },
    );
    await page.mouse.up();

    const preview = picker.locator(".screenshot-image");
    await expect(preview).toBeVisible();
    const hasModalColor = await preview.evaluate((image) => {
      if (!(image instanceof HTMLImageElement)) return false;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (ctx === null) return false;
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let index = 0; index < data.length; index += 4) {
        const r = data[index] ?? 0;
        const g = data[index + 1] ?? 0;
        const b = data[index + 2] ?? 0;
        if (r > 230 && g < 30 && b > 100 && b < 155) return true;
      }
      return false;
    });
    expect(hasModalColor).toBe(true);

    const { submission } = await captureSubmission(page, "Adjust the export modal spacing.");
    expect(submission.pins).toHaveLength(1);
    expect(submission.pins[0]?.tag).toBe("ui-dialog-title");
    expect(submission.screenshot).toBeDefined();
    if (submission.screenshot === undefined) throw new Error("Missing screenshot");
    const bytes = decodeFeedbackScreenshotBytes(submission.screenshot);
    expect(bytes?.byteLength ?? 0).toBeGreaterThan(100);
  });
}
