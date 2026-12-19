import { expect, spyOn, test } from "bun:test";
import { act } from "react";
import { clientRoot } from "../testing/client-root";
import { PdfPage } from "./pdf-page.web";

const root = clientRoot();
const show = (sample: string) =>
  root.render(
    <PdfPage
      pdf={btoa(sample)}
      accessibilityLabel="Invoice"
      downloadLabel="Download PDF"
      onRenderError={() => undefined}
    />,
  );

test("without a native Base64 decoder, keeps the displayed page until the new PDF loads", async () => {
  const decoder = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
  Reflect.deleteProperty(Uint8Array, "fromBase64");
  const create = spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:next");
  try {
    await show("first");
    const page = root.container().querySelector("object");
    if (page === null) throw new Error("Missing first page");
    await act(() => {
      page.dispatchEvent(new Event("load"));
    });
    await show("next");
    expect(root.container().querySelector("object")).toBe(page);
    expect(page.className).not.toContain("invisible");
    expect(root.container().querySelectorAll("object")).toHaveLength(2);
    const next = root.container().querySelector<HTMLObjectElement>('object[data^="blob:next"]');
    await act(() => {
      next?.dispatchEvent(new Event("load"));
    });
    expect(root.container().querySelector("object")).toBe(next);
    const blob = create.mock.calls[1]?.[0];
    expect(blob instanceof Blob ? await blob.text() : null).toBe("next");
  } finally {
    create.mockRestore();
    if (decoder !== undefined) Object.defineProperty(Uint8Array, "fromBase64", decoder);
  }
});

test("offers the latest sample for download if PDF initialization fails", async () => {
  const create = spyOn(URL, "createObjectURL").mockImplementation(() => {
    throw new Error("unavailable");
  });
  try {
    await show("failed");
    await show("latest");
    const link = root.container().querySelector("a");
    expect(link?.textContent).toBe("Download PDF");
    expect(link?.getAttribute("href")).toBe(`data:application/pdf;base64,${btoa("latest")}`);
  } finally {
    create.mockRestore();
  }
});
