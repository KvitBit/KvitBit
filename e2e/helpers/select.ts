import { expect, type Locator } from "@playwright/test";

/** The web select is a custom `ui-select`: open its trigger, then pick the item by value. */
export const selectUiOption = async (selectRoot: Locator, value: string) => {
  // The SSR trigger is inert until hydration, after which registerUiSdk defines ui-select.
  await selectRoot.page().evaluate(() => customElements.whenDefined("ui-select"));
  const trigger = selectRoot.locator("ui-select-trigger button");
  const item = selectRoot.locator(`ui-select-item[value="${value}"]`);
  // A render can replace the open select with a closed one between clicks.
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await item.click({ timeout: 5_000 });
  }).toPass();
};
