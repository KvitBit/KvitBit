import type { Page } from "@playwright/test";

interface RenderedElement {
  readonly localName: string;
}
interface ElementScan {
  querySelectorAll: (selectors: string) => ArrayLike<RenderedElement>;
}

/**
 * True once the page renders a UI SDK element and every one it renders is defined. registerUiSdk
 * (apps/web/src/ui/sdk.ts) loads a family only when the page renders one of its elements, so a
 * fixed tag list hangs on any page that never renders one of those families.
 * Self-contained: Playwright serializes it into the page, where the defaults resolve.
 */
export const renderedUiSdkDefined = (root: ElementScan = document): boolean => {
  const uiTag = (element: RenderedElement) => element.localName.startsWith("ui-");
  return (
    Array.from(root.querySelectorAll("*")).some(uiTag) &&
    !Array.from(root.querySelectorAll(":not(:defined)")).some(uiTag)
  );
};

/** Server-rendered controls are inert until hydration defines them; wait for the rendered ones. */
export const waitForUiSdk = async (page: Page): Promise<void> => {
  // An undefined argument lets `root` default to the page's document.
  await page.waitForFunction(renderedUiSdkDefined, undefined);
};
