/**
 * Phase 2 selective SSR data preloading for public/dynamic routes (`/android`, `/i/:token`,
 * `/invite/:token`). Runs in-process with the same rate limits, visitor hashing, and analytics
 * rules as the corresponding HTTP API handlers; any error or missing service yields `undefined`
 * so the page falls back cleanly to shell SSR + client fetch.
 */

import type { ReleaseInfo } from "@kvitbit/api-contract";
import { RATE_LIMITS } from "@kvitbit/api-contract";
import { ShareVisitorDevice } from "@kvitbit/core";
import {
  type InvitationPeek,
  InvitationToken,
  type SharedDocumentView,
  ShareToken,
  UserId,
} from "@kvitbit/domain";
import { Caller, type PublicShareLinks, type Workspaces } from "@kvitbit/domain/contract";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { Analytics } from "../../runtime/analytics";
import { visitorHash } from "../edge/middleware";
import type { RateLimiter } from "../edge/RateLimiter";
import { acceptLanguageLocale, type ClientIpConfig, clientIp } from "../edge/request";
import { jsonizeSharedDocumentView } from "../groups/documents/jsonize";
import { deviceFromUserAgent } from "../groups/publicShare";

export type SsrInitialPageData =
  | { readonly _tag: "Share"; readonly token: string; readonly doc: SharedDocumentView }
  | { readonly _tag: "AndroidRelease"; readonly release: ReleaseInfo | null }
  | { readonly _tag: "Invitation"; readonly token: string; readonly peek: InvitationPeek };

export interface SsrPreloadDeps extends ClientIpConfig {
  readonly shareLinks: Option.Option<Pick<Context.Service.Shape<typeof PublicShareLinks>, "open">>;
  readonly workspaces: Option.Option<
    Pick<Context.Service.Shape<typeof Workspaces>, "peekInvitation">
  >;
  readonly limiter: Option.Option<Context.Service.Shape<typeof RateLimiter>>;
  readonly analytics: Option.Option<Context.Service.Shape<typeof Analytics>>;
  readonly visitorSecret: Redacted.Redacted<string>;
}

const SHARE_ROUTE = /^\/(?:i|s)\/([^/]+)\/?$/;
const INVITE_ROUTE = /^\/invite\/([^/]+)\/?$/;

const decodeSegment = Option.liftThrowable(decodeURIComponent);

const extractToken = (pattern: RegExp, pathname: string): Option.Option<string> => {
  const match = pattern.exec(pathname);
  const raw = match?.[1];
  if (raw === undefined || raw === "") return Option.none();
  return decodeSegment(raw);
};

const preloadShare = Effect.fn("preloadSsrShare")(function* (
  token: string,
  today: string,
  signedInUserId: string | undefined,
  request: HttpServerRequest.HttpServerRequest,
  deps: SsrPreloadDeps,
): Effect.fn.Return<SsrInitialPageData | undefined> {
  if (Option.isNone(deps.shareLinks) || Option.isNone(deps.limiter)) return undefined;
  const ip = clientIp(request, deps);
  const decision = yield* deps.limiter.value
    .consume(`share:${ip}`, RATE_LIMITS.shareLink)
    .pipe(Effect.option);
  if (Option.isNone(decision) || !decision.value.allowed) return undefined;

  const userAgent = request.headers["user-agent"] ?? "";
  const visitor = {
    token: ShareToken.make(token),
    visitor: visitorHash({
      secret: Redacted.value(deps.visitorSecret),
      day: today,
      ip,
      userAgent,
    }),
    locale: acceptLanguageLocale(request.headers["accept-language"]) ?? "cs",
  };
  const caller = Caller.shareLinkVisitor(
    signedInUserId === undefined
      ? visitor
      : { ...visitor, signedInUser: UserId.make(signedInUserId) },
  );
  const view = yield* deps.shareLinks.value
    .open(caller)
    .pipe(Effect.provideService(ShareVisitorDevice, deviceFromUserAgent(userAgent)), Effect.option);
  if (Option.isNone(view)) return undefined;
  if (Option.isSome(deps.analytics) && !view.value.viewerIsIssuer) {
    yield* deps.analytics.value.capture({ event: "share_link_opened" });
  }
  return { _tag: "Share", token, doc: jsonizeSharedDocumentView(view.value) };
});

const preloadInvitation = Effect.fn("preloadSsrInvitation")(function* (
  token: string,
  request: HttpServerRequest.HttpServerRequest,
  deps: SsrPreloadDeps,
): Effect.fn.Return<SsrInitialPageData | undefined> {
  if (Option.isNone(deps.workspaces) || Option.isNone(deps.limiter)) return undefined;
  const ip = clientIp(request, deps);
  const decision = yield* deps.limiter.value
    .consume(`invite-peek:${ip}`, RATE_LIMITS.invitationPeek)
    .pipe(Effect.option);
  if (Option.isNone(decision) || !decision.value.allowed) return undefined;

  const caller = Caller.invitationHolder({
    token: InvitationToken.make(token),
    locale: acceptLanguageLocale(request.headers["accept-language"]) ?? "cs",
  });
  const peek = yield* deps.workspaces.value.peekInvitation(caller).pipe(Effect.option);
  return Option.isSome(peek) ? { _tag: "Invitation", token, peek: peek.value } : undefined;
});

/** Preloads public/dynamic route data for SSR when supported by the current route and services. */
export const preloadSsrPageData = Effect.fn("preloadSsrPageData")(function* (
  pathname: string,
  today: string,
  signedInUserId: string | undefined,
  request: HttpServerRequest.HttpServerRequest,
  deps: SsrPreloadDeps,
  androidRelease?: ReleaseInfo | null | undefined,
): Effect.fn.Return<SsrInitialPageData | undefined> {
  if (pathname === "/android" && androidRelease !== undefined) {
    return { _tag: "AndroidRelease", release: androidRelease };
  }
  const shareToken = extractToken(SHARE_ROUTE, pathname);
  if (Option.isSome(shareToken)) {
    return yield* preloadShare(shareToken.value, today, signedInUserId, request, deps);
  }
  const inviteToken = extractToken(INVITE_ROUTE, pathname);
  if (Option.isSome(inviteToken)) {
    return yield* preloadInvitation(inviteToken.value, request, deps);
  }
  return undefined;
});
