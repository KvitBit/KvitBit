/** Request facts the edge derives from headers and the connection (sections 1, 2.4). */

import { isIP } from "node:net";
import { type Locale, parseLocale } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import type * as HttpServerError from "effect/http/HttpServerError";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import type * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import type { HttpConfigValues } from "../config";
import { hasOriginSecret } from "./originSecret";

export type ClientIpConfig = Pick<HttpConfigValues, "trustedProxyHops" | "edge">;

/** Cloudflare supplies a single IP after origin authentication. GCP appends trusted hops to XFF. */
export const clientIp = Fn.dual<
  (config: ClientIpConfig) => (request: HttpServerRequest.HttpServerRequest) => string,
  (request: HttpServerRequest.HttpServerRequest, config: ClientIpConfig) => string
>(2, (request, config) => {
  const address =
    config.edge.provider === "cloudflare"
      ? cloudflareIp(request, config.edge.originSecret)
      : forwardedIp(request.headers["x-forwarded-for"], config.trustedProxyHops);
  return address ?? Option.getOrElse(request.peerAddress, () => "unknown");
});

const validIp = (raw: string | undefined): string | undefined =>
  raw !== undefined && isIP(raw) !== 0 && !Str.includes(raw, "%") ? raw : undefined;

const cloudflareIp = (
  request: HttpServerRequest.HttpServerRequest,
  secret: Redacted.Redacted<string> | undefined,
): string | undefined =>
  secret !== undefined && hasOriginSecret(request, secret)
    ? validIp(request.headers["cf-connecting-ip"])
    : undefined;

const forwardedIp = (forwarded: string | undefined, hops: number): string | undefined => {
  if (forwarded === undefined || !Number.isInteger(hops) || hops <= 0) return undefined;
  const candidate = Str.split(forwarded, ",").at(-hops);
  return validIp(candidate === undefined ? undefined : Str.trim(candidate));
};

interface RankedTag {
  readonly tag: string;
  readonly quality: number;
  readonly index: number;
}

const qualityOf = (params: ReadonlyArray<string>): number => {
  const quality = Option.match(
    Arr.findFirst(Arr.map(params, Fn.flow(Str.trim, Str.toLowerCase)), Str.startsWith("q=")),
    { onNone: () => 1, onSome: (q) => Number(Str.slice(2)(q)) },
  );
  return Number.isFinite(quality) ? quality : 0;
};

const rankTag = (part: string, index: number): RankedTag => {
  const [tag = "", ...params] = Str.split(Str.trim(part), ";");
  return { tag, quality: qualityOf(params), index };
};

/**
 * The most preferred Locale of an `Accept-Language` header by quality (ties in header order),
 * else undefined. Region subtags count for their language (`sk-SK` is `sk`); `*` matches none.
 */
export const acceptLanguageLocale = (header: string | undefined): Locale | undefined => {
  if (header === undefined) return undefined;
  const ranked = Arr.filter(
    Arr.map(Str.split(header, ","), rankTag),
    (entry) => entry.quality > 0,
  ).sort((a, b) => b.quality - a.quality || a.index - b.index);
  return Option.getOrUndefined(
    Arr.findFirst(ranked, (entry) => Option.fromNullishOr(parseLocale(entry.tag))),
  );
};

/** Principal locale rule (section 2.4): preference, else Accept-Language, else `cs`. */
export const resolveLocale = Fn.dual<
  (acceptLanguage: string | undefined) => (preference: Locale | null | undefined) => Locale,
  (preference: Locale | null | undefined, acceptLanguage: string | undefined) => Locale
>(2, (preference, acceptLanguage) => preference ?? acceptLanguageLocale(acceptLanguage) ?? "cs");

/** The bearer value of an `Authorization` header, if any. */
const BEARER = /^Bearer[ ]+(\S+)\s*$/i;
export const bearerToken = (authorization: string | undefined): string | undefined => {
  if (authorization === undefined) return undefined;
  const match = BEARER.exec(authorization);
  return match?.[1];
};

/** A body-less web `Request` carrying the headers of `request` (for Better Auth lookups). */
export const headersRequest = Fn.dual<
  (origin: string) => (request: HttpServerRequest.HttpServerRequest) => Request,
  (request: HttpServerRequest.HttpServerRequest, origin: string) => Request
>(2, (request, origin) => {
  const headers = new Headers();
  for (const [name, value] of EffectRecord.toEntries(request.headers)) {
    if (Predicate.isString(value)) headers.set(name, value);
  }
  return new Request(new URL(request.url, origin).toString(), { method: "GET", headers });
});

const requestParseReasons = { BodyTooLarge: true, Parse: false };

export const isRequestBodyTooLarge = ({ reason }: HttpServerError.HttpServerError): boolean =>
  reason._tag === "RequestParseError" &&
  reason.reason !== undefined &&
  requestParseReasons[reason.reason];
