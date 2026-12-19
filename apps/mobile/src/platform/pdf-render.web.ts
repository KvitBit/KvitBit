// Register PDF.js's in-process worker in the same lazy chunk. No external worker URL is needed.
import "pdfjs-dist/legacy/build/pdf.worker.mjs";
import * as Effect from "effect/Effect";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { tryPlatform, tryPlatformPromise } from "./platform-effect";

export const renderPage = (data: Uint8Array) =>
  Effect.acquireUseRelease(
    tryPlatform(() => getDocument({ data, isEvalSupported: false, useWasm: false })),
    Effect.fnUntraced(function* (task) {
      const pdf = yield* tryPlatformPromise(() => task.promise);
      const page = yield* tryPlatformPromise(() => pdf.getPage(1));
      const { canvas: rendered, render } = yield* tryPlatform(() => {
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 2048 / Math.max(size.width, size.height) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.className = "block w-full";
        return { canvas, render: page.render({ canvas, viewport }) };
      });
      yield* tryPlatformPromise(() => render.promise);
      return rendered;
    }),
    (task) => Effect.ignore(tryPlatformPromise(() => task.destroy())),
  );
