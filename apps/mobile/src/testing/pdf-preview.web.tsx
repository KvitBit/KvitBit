import { createRoot } from "react-dom/client";
import { PdfPage } from "../platform/pdf-page.web";

const root = createRoot(document.body);
globalThis.addEventListener("sample", () => {
  root.render(
    <PdfPage
      pdf={document.body.getAttribute("data-pdf") ?? ""}
      accessibilityLabel="Invoice"
      downloadLabel="Download PDF"
      onRenderError={() => undefined}
    />,
  );
});
