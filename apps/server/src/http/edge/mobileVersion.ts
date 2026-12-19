import {
  APP_VERSION_HEADER,
  MOBILE_COMPATIBILITY_FLOOR,
  makeApiErrorBody,
} from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Types from "effect/Types";

import { apiPath } from "../apiPaths";

const appVersionPattern = /^([0-9]+)\/([0-9]+)$/;
const versionedApiPath = /^\/api\/v[0-9]+(?:\/|$)/i;
const configPath = /^\/api\/v1\/config\/?$/i;

const upgradeReason = (version: string | undefined) => {
  const match = version === undefined ? null : appVersionPattern.exec(version);
  if (match === null) return;
  if (BigInt(match[1] ?? "") < MOBILE_COMPATIBILITY_FLOOR.minSupportedVersionCode) return "native";
  if (BigInt(match[2] ?? "") < MOBILE_COMPATIBILITY_FLOOR.minSupportedJsApiVersion) return "js";
};

export const MobileVersionLive = HttpRouter.middleware(
  Effect.fn("MobileVersion.apply")(function* (
    handle: Effect.Effect<HttpServerResponse.HttpServerResponse, Types.unhandled>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const pathname = apiPath(request.url);
    if (!versionedApiPath.test(pathname) || configPath.test(pathname)) {
      return yield* handle;
    }

    const reason = upgradeReason(request.headers[APP_VERSION_HEADER]);
    if (reason === undefined) return yield* handle;

    return HttpServerResponse.jsonUnsafe(
      makeApiErrorBody(426, { _tag: "UpgradeRequired", ...MOBILE_COMPATIBILITY_FLOOR, reason }),
      { status: 426, headers: { "cache-control": "no-store" } },
    );
  }),
  { global: true },
);
