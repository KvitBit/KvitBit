import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import { useEffect, useRef, useState } from "react";
import { runFeatureCallback } from "../features/shared/ui-effect";
import type { PdfPageProps } from "./pdf-page";
import { tryPlatformPromise } from "./platform-effect";

const rasterize = Effect.fn("Branding.rasterize")(function* (pdf: string) {
  const bytes = yield* Effect.fromResult(Base64.decode(pdf));
  const renderer = yield* tryPlatformPromise(() => import("./pdf-render.web"));
  return yield* renderer.renderPages(bytes);
});

export function PdfPage({ pdf, accessibilityLabel, downloadLabel }: PdfPageProps) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      runFeatureCallback({
        effect: rasterize(pdf).pipe(
          Effect.tap((pages) =>
            Effect.sync(() => {
              // A browser PDF viewer can fire load before it paints. Publish only finished pages.
              host.current?.replaceChildren(pages);
              setFailed(false);
            }),
          ),
          Effect.catch((error) =>
            Effect.logWarning("PDF page render failed", error).pipe(
              Effect.andThen(Effect.sync(() => setFailed(true))),
            ),
          ),
        ),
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
