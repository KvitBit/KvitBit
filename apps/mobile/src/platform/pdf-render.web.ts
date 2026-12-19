// Register PDF.js's in-process worker in the same lazy chunk. No external worker URL is needed.
import "pdfjs-dist/legacy/build/pdf.worker.mjs";
import * as Effect from "effect/Effect";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { tryPlatform, tryPlatformPromise } from "./platform-effect";

export const renderPages = (data: Uint8Array) =>
  Effect.acquireUseRelease(
    tryPlatform(() => getDocument({ data, isEvalSupported: false, useWasm: false })),
    Effect.fnUntraced(function* (task) {
      const pdf = yield* tryPlatformPromise(() => task.promise);
      const pages = document.createDocumentFragment();
      // Bound the combined bitmap area while the old and new samples coexist.
      const limit = Math.min(2048, Math.floor(3072 / Math.sqrt(pdf.numPages)));
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const page = yield* tryPlatformPromise(() => pdf.getPage(number));
        const { canvas: rendered, render } = yield* tryPlatform(() => {
          const size = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: limit / Math.max(size.width, size.height) });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          canvas.style.display = "block";
          canvas.style.width = "100%";
          return { canvas, render: page.render({ canvas, viewport }) };
        });
        yield* tryPlatformPromise(() => render.promise);
        pages.append(rendered);
      }
      return pages;
    }),
    (task) => Effect.ignore(tryPlatformPromise(() => task.destroy())),
  );
