import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import { useEffect, useRef, useState } from "react";
import { runFeatureCallback } from "../features/shared/ui-effect";
import type { PdfPageProps } from "./pdf-page";
import { tryPlatformPromise } from "./platform-effect";

const rasterize = Effect.fn("Branding.rasterize")(function* (pdf: string) {
  const bytes = yield* Effect.fromResult(Base64.decode(pdf));
  const renderer = yield* tryPlatformPromise(() => import("./pdf-render.web"));
  return yield* renderer.renderPage(bytes);
});

export function PdfPage({ pdf, accessibilityLabel, downloadLabel }: PdfPageProps) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      runFeatureCallback({
        effect: rasterize(pdf).pipe(
          Effect.tap((canvas) =>
            Effect.sync(() => {
              // A browser PDF viewer can fire load before it paints. Publish only a finished bitmap.
              host.current?.replaceChildren(canvas);
              setFailed(false);
            }),
          ),
          Effect.catch(() => Effect.sync(() => setFailed(true))),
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
