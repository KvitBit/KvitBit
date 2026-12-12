import { expect, type Page } from "@playwright/test";

export const openDocumentMenu = async (page: Page) => {
  const trigger = page.locator("ui-menu-trigger:defined").getByTestId("document-more");
  await trigger.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
};
