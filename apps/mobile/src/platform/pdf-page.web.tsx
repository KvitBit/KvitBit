import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import { type RefObject, useEffect, useRef, useState } from "react";
import { runFeatureCallback } from "../features/shared/ui-effect";
import type { PdfPageProps } from "./pdf-page";
import { tryPlatformPromise } from "./platform-effect";

export function PdfPage({ pdf, accessibilityLabel, downloadLabel }: PdfPageProps) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      runFeatureCallback({
        effect: loadPdfPages(pdf, host, setFailed),
        onExit: () => undefined,
      }),
    [pdf],
  );
  return (
    <>
      <div role="img" aria-label={accessibilityLabel} ref={host} />
      {failed === true && (
        <a
          className="text-primary underline"
          href={`data:application/pdf;base64,${pdf}`}
          download="preview.pdf"
        >
          {downloadLabel}
        </a>
      )}
    </>
  );
}

function loadPdfPages(
  pdf: string,
  host: RefObject<HTMLDivElement | null>,
  setFailed: (failed: boolean) => void,
) {
  return rasterize(pdf).pipe(
    Effect.tap((pages) => publishPdfPages(host, pages, setFailed)),
    Effect.catch((error) => handlePdfRenderFailure(error, setFailed)),
  );
}

function publishPdfPages(
  host: RefObject<HTMLDivElement | null>,
  pages: DocumentFragment,
  setFailed: (failed: boolean) => void,
) {
  return Effect.sync(() => {
    // A browser PDF viewer can fire load before it paints. Publish only finished pages.
    host.current?.replaceChildren(pages);
    setFailed(false);
  });
}

function handlePdfRenderFailure<E>(error: E, setFailed: (failed: boolean) => void) {
  return Effect.logWarning("PDF page render failed", error).pipe(
    Effect.andThen(Effect.sync(() => setFailed(true))),
  );
}

const rasterize = Effect.fn("Branding.rasterize")(function* (pdf: string) {
  const bytes = yield* Effect.fromResult(Base64.decode(pdf));
  const renderer = yield* tryPlatformPromise(() => import("./pdf-render.web"));
  return yield* renderer.renderPages(bytes);
});
