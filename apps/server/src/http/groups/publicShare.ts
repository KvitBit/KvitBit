import { Api, RequestCaller } from "@kvitbit/api-contract";
import { ShareVisitorDevice } from "@kvitbit/core";
import { type Caller, PublicShareLinks } from "@kvitbit/domain/contract";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { Analytics } from "../../runtime/analytics";
import { compact, downloadResponse, fileDownload } from "../conventions";
import { jsonizeSharedDocumentView } from "./documents/jsonize";

type ShareDevice = "desktop" | "mobile" | "tablet" | "unknown";
const TABLET_UA = /ipad|tablet|playbook|silk|kindle/i;
const ANDROID_UA = /android/i;
const MOBILE_MARKER = /mobile/i;
const MOBILE_UA = /mobi|iphone|ipod|android.*mobile|windows phone|blackberry|opera mini|iemobile/i;
const DESKTOP_UA = /windows nt|macintosh|mac os x|linux|x11|cros|ubuntu|fedora/i;

/** Coarse device class from User-Agent for `ShareVisitorDevice` (no raw UA stored in core). */
export const deviceFromUserAgent = (userAgent: string | undefined): ShareDevice => {
  if (userAgent === undefined) return "unknown";
  const ua = Str.trim(userAgent);
  if (ua.length === 0) return "unknown";
  if (TABLET_UA.test(ua) || (ANDROID_UA.test(ua) && !MOBILE_MARKER.test(ua))) {
    return "tablet";
  }
  if (MOBILE_UA.test(ua)) {
    return "mobile";
  }
  if (DESKTOP_UA.test(ua)) {
    return "desktop";
  }
  return "unknown";
};

const withVisitorDevice = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    Effect.provideService(
      effect,
      ShareVisitorDevice,
      deviceFromUserAgent(request.headers["user-agent"]),
    ),
  );

/**
 * Shared public-share open use case used by both the REST `publicShare.open` handler and SSR
 * preloading so visitor device detection, analytics capture, and view encoding never diverge.
 */
export const openPublicShare = Effect.fn("publicShare.open")(function* (input: {
  readonly shareLinks: Pick<Context.Service.Shape<typeof PublicShareLinks>, "open">;
  readonly analytics: Option.Option<Context.Service.Shape<typeof Analytics>>;
  readonly caller: Caller;
  readonly userAgent: string | undefined;
}) {
  const view = yield* input.shareLinks
    .open(input.caller)
    .pipe(Effect.provideService(ShareVisitorDevice, deviceFromUserAgent(input.userAgent)));
  if (Option.isSome(input.analytics) && !view.viewerIsIssuer) {
    yield* input.analytics.value.capture({ event: "share_link_opened" });
  }
  return jsonizeSharedDocumentView(view);
});

export const PublicShareGroupLive = HttpApiBuilder.group(
  Api,
  "publicShare",
  Effect.fnUntraced(function* (handlers) {
    const shareLinks = yield* PublicShareLinks;
    const analytics = yield* Analytics;
    return handlers
      .handle(
        "open",
        Effect.fnUntraced(function* () {
          const caller = yield* RequestCaller;
          const request = yield* HttpServerRequest.HttpServerRequest;
          return yield* openPublicShare({
            shareLinks,
            analytics: Option.some(analytics),
            caller,
            userAgent: request.headers["user-agent"],
          });
        }),
      )
      .handle("pdf", ({ query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          shareLinks.pdf(caller, compact(query)).pipe(
            Effect.map((file) => fileDownload(file)),
            Effect.tap(() => analytics.capture({ event: "shared_pdf_requested" })),
            withVisitorDevice,
          ),
        ),
      )
      .handle(
        "logo",
        Effect.fnUntraced(function* () {
          const caller = yield* RequestCaller;
          const file = yield* shareLinks.logo(caller);
          return downloadResponse({
            etag: file.sha256 === undefined ? undefined : `"${file.sha256}"`,
            cacheControl: "private, max-age=300",
          })(file);
        }),
      );
  }),
);
