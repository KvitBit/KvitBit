/** `branding` group handlers (http-mcp-contracts 3.5.3 & 3.4): branding settings, resolved theme, images and PDF preview. */
import {
  Api,
  BRANDING_IMAGE_MAX_BYTES,
  PayloadTooLarge,
  RequestCaller,
  type ResolvedTheme,
} from "@kvitbit/api-contract";
import {
  type ImageRef,
  Invalid,
  Unavailable,
  Workspaces,
  type WorkspaceView,
} from "@kvitbit/domain/contract";
import { resolveTheme } from "@kvitbit/theme";
import * as Effect from "effect/Effect";
import type * as Multipart from "effect/http/Multipart";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Stream from "effect/Stream";
import { downloadResponse, withRevision, withRevisionTag } from "../conventions";
import { multipartFailureKind } from "./records/multipart";

const mapMultipartError = (
  error: Multipart.MultipartError,
): Invalid | PayloadTooLarge | Unavailable => {
  switch (multipartFailureKind[error.reason._tag]) {
    case "size":
      return PayloadTooLarge.make({ limitBytes: BRANDING_IMAGE_MAX_BYTES });
    case "shape":
      return Invalid.make({ issues: [{ path: ["file"], code: "request.malformed" }] });
    case "internal":
      return Unavailable.make({ dependency: "blob_storage" });
  }
};

export const toBrandingView = Effect.fnUntraced(function* (
  view: WorkspaceView,
  preResolved?: ResolvedTheme | null,
) {
  const b = view.branding;
  let resolvedTheme: ResolvedTheme | null;
  if (preResolved !== undefined) {
    resolvedTheme = preResolved;
  } else if (b.theme === null) {
    resolvedTheme = null;
  } else {
    resolvedTheme = yield* resolveTheme(b.theme).pipe(
      Effect.catchTag("Invalid", () => Effect.succeed(null)),
    );
  }
  return {
    pdfTemplate: b.pdfTemplate,
    accentColor: b.accentColor,
    footerText: b.footerText,
    theme: b.theme,
    resolvedTheme,
    logo: b.logo,
    stamp: b.stamp,
    revision: view.revision,
  };
});

const updateBrandingHandler = (workspaces: Workspaces["Service"]) =>
  HttpApiBuilder.handler(Api, "branding", "updateBranding", ({ headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      withRevision(
        headers["if-match"],
        Effect.fnUntraced(function* (expectedRevision) {
          let preResolved: ResolvedTheme | null | undefined;
          if (payload.theme === undefined || payload.theme === null) {
            preResolved = payload.theme;
          } else {
            preResolved = yield* resolveTheme(payload.theme);
          }
          const view = yield* workspaces.updateSettings(
            caller,
            { branding: payload },
            expectedRevision,
          );
          return yield* Effect.flatMap(toBrandingView(view, preResolved), withRevisionTag);
        }),
      ),
    ),
  );

const putImageHandler = (workspaces: Workspaces["Service"]) =>
  HttpApiBuilder.handler(
    Api,
    "branding",
    "putImage",
    Effect.fnUntraced(function* ({ params, payload }) {
      const caller = yield* RequestCaller;
      let uploaded: ImageRef | undefined;
      yield* Stream.runForEach(
        payload,
        Effect.fnUntraced(function* (part) {
          if (part._tag !== "File" || part.key !== "file" || uploaded !== undefined) {
            return yield* Invalid.make({
              issues: [{ path: ["file"], code: "request.malformed" }],
            });
          }
          uploaded = yield* workspaces.setBrandingImage(caller, params.image, {
            contentType: part.contentType,
            bytes: part.content,
          });
        }),
      ).pipe(
        Effect.catchTag("MultipartError", (error) => error.pipe(mapMultipartError, Effect.fail)),
      );
      if (uploaded === undefined) {
        return yield* Invalid.make({
          issues: [{ path: ["file"], code: "request.malformed" }],
        });
      }
      return uploaded;
    }),
  );

export const BrandingGroupLive = HttpApiBuilder.group(
  Api,
  "branding",
  Effect.fnUntraced(function* (handlers) {
    const workspaces = yield* Workspaces;
    return handlers
      .handle("getBranding", () =>
        Effect.flatMap(RequestCaller, (caller) =>
          workspaces.current(caller).pipe(
            Effect.flatMap((view) => toBrandingView(view)),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      )
      .handle("updateBranding", updateBrandingHandler(workspaces))
      .handle("previewPdf", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(workspaces.previewBranding(caller, payload), (file) =>
            downloadResponse({ disposition: "inline" })(file),
          ),
        ),
      )
      .handle("putImage", putImageHandler(workspaces))
      .handle(
        "getImage",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* RequestCaller;
          const file = yield* workspaces.brandingImage(caller, params.image);
          return downloadResponse({
            etag: file.sha256 === undefined ? undefined : `"${file.sha256}"`,
            cacheControl: "private, max-age=300",
          })(file);
        }),
      )
      .handle("removeImage", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          workspaces.removeBrandingImage(caller, params.image),
        ),
      );
  }),
);
