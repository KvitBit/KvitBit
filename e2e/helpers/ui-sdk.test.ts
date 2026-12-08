import { describe, expect, test } from "bun:test";
import { renderedUiSdkDefined } from "./ui-sdk";

// A document whose `:not(:defined)` query returns the rendered elements no registry entry defines.
const page = (rendered: ReadonlyArray<string>, defined: ReadonlyArray<string>) => ({
  querySelectorAll: (selectors: string) =>
    (selectors === ":not(:defined)"
      ? rendered.filter((tag) => tag.includes("-") && !defined.includes(tag))
      : rendered
    ).map((localName) => ({ localName })),
});

describe("renderedUiSdkDefined", () => {
  // PR #428 loads each family on first render, so families the page omits stay undefined forever.
  test("settles when every rendered family is defined though others never load", () => {
    expect(
      renderedUiSdkDefined(
        page(
          ["main", "ui-button", "ui-select", "ui-select-trigger"],
          ["ui-button", "ui-select", "ui-select-trigger"],
        ),
      ),
    ).toBe(true);
  });

  test("waits while a rendered element is still undefined", () => {
    expect(renderedUiSdkDefined(page(["ui-button", "ui-alert-dialog"], ["ui-button"]))).toBe(false);
  });

  test("waits until the page renders a UI SDK element", () => {
    expect(renderedUiSdkDefined(page(["html", "body", "div"], []))).toBe(false);
  });

  test("ignores undefined custom elements outside the UI SDK", () => {
    expect(renderedUiSdkDefined(page(["ui-button", "kb-widget"], ["ui-button"]))).toBe(true);
  });
});
