// @effect-diagnostics-next-line nodeBuiltinImport:off -- Use the native constant-time comparison.
import { createHash, timingSafeEqual } from "node:crypto";
import * as Fn from "effect/Function";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Redacted from "effect/Redacted";

export const ORIGIN_SECRET_HEADER = "x-origin-secret";

// Hash both inputs to fixed-length buffers before the constant-time comparison.
const digest = (value: string) => createHash("sha256").update(value).digest();

export const hasOriginSecret = Fn.dual<
  (secret: Redacted.Redacted<string>) => (request: HttpServerRequest.HttpServerRequest) => boolean,
  (request: HttpServerRequest.HttpServerRequest, secret: Redacted.Redacted<string>) => boolean
>(2, (request, secret) => {
  const provided = request.headers[ORIGIN_SECRET_HEADER];
  const expected = secret.pipe(Redacted.value, digest);
  return provided !== undefined && timingSafeEqual(digest(provided), expected);
});
