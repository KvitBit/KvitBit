/**
 * Guarded egress for user-supplied URLs (design §8): https on 443/8443 only, every hop
 * resolved once and connected to the vetted IP with the original host for SNI and `Host`,
 * manual redirects (max 3) re-guarded per hop, `Authorization` dropped across origins.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { isPublicAddress } from "../egress/address";
import { CarddavRefused, CarddavUnavailable } from "./types";

export interface EgressPolicy {
  /** Host of `APP_ORIGIN`; never a valid BYO target. */
  readonly appOriginHost: string;
  readonly resolve: (host: string) => Effect.Effect<readonly string[], CarddavUnavailable>;
  readonly isAllowedAddress: (ip: string) => boolean;
  readonly allowedPorts: ReadonlySet<number>;
  /** Extra trusted CA (PEM). Tests only; production trusts the system store. */
  readonly ca?: string | undefined;
  readonly maxBytes: number;
}

export interface EgressRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly authorization: string | null;
  readonly body?: string | undefined;
}

export interface EgressResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
  readonly url: string;
}

export interface PinnedTarget {
  readonly url: URL;
  readonly host: string;
  readonly ip: string;
}

export const MAX_REDIRECTS = 3;
export const MAX_BODY_BYTES = 20 * 1024 * 1024;
const BRACKETS = /^\[|\]$/g;
const TRAILING_DOT = /\.$/;
const TLS_FAILURE = /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/i;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Guarded egress bound to one policy. */
export const makeEgress = (policy: EgressPolicy) => ({
  /** Resolves once and returns the single IP every connection of a hop uses. */
  pin: (raw: string) => pin(policy, raw),
  /** One guarded request; redirects are followed manually and re-pinned per hop. */
  request: (req: EgressRequest) => follow(policy, req, MAX_REDIRECTS),
});

export type Egress = ReturnType<typeof makeEgress>;

const follow = (
  policy: EgressPolicy,
  request: EgressRequest,
  hopsLeft: number,
): Effect.Effect<EgressResponse, CarddavUnavailable | CarddavRefused> =>
  Effect.flatMap(send(policy, request), (response) =>
    Option.match(nextHop(request, response), {
      onNone: () => Effect.succeed(response),
      onSome: (hop) =>
        hopsLeft === 0 ? Effect.fail(tooManyRedirects()) : follow(policy, hop, hopsLeft - 1),
    }),
  );

const send = Effect.fn("Egress.send")(function* (policy: EgressPolicy, req: EgressRequest) {
  const target = yield* pin(policy, req.url);
  const fetchFn = yield* FetchHttpClient.Fetch;
  const response = yield* Effect.tryPromise({
    try: (signal) => fetchFn(pinnedUrl(target), fetchInit(policy, req, target, signal)),
    catch: (error) => connectError(decodeFailure(error)),
  });
  const body = yield* readCapped(policy.maxBytes, response);
  return {
    status: response.status,
    headers: response.headers,
    body,
    url: target.url.href,
  } satisfies EgressResponse;
});

const pinnedUrl = (target: PinnedTarget): URL => {
  const pinned = new URL(target.url);
  pinned.hostname = isIP(target.ip) === 6 ? `[${target.ip}]` : target.ip;
  return pinned;
};

const fetchInit = (
  policy: EgressPolicy,
  req: EgressRequest,
  target: PinnedTarget,
  signal: AbortSignal,
): BunFetchRequestInit => {
  const headers = new Headers(req.headers);
  headers.set("host", target.url.host);
  // Credentials travel only through `req.authorization`, which redirects strip cross-origin.
  headers.delete("authorization");
  if (req.authorization !== null) headers.set("authorization", req.authorization);
  // SNI carries names only; an IP-literal host is verified against the cert's IP SANs.
  const tls: BunFetchRequestInitTLS = isIP(target.host) === 0 ? { serverName: target.host } : {};
  if (policy.ca !== undefined) tls.ca = policy.ca;
  return { method: req.method, headers, body: req.body, redirect: "manual", signal, tls };
};

const readCapped = Effect.fn("Egress.readCapped")(function* (maxBytes: number, response: Response) {
  const body = response.body;
  if (body === null) return "";
  if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
    // Release the connection instead of leaving an unread body behind.
    yield* Effect.ignore(Effect.tryPromise({ try: () => body.cancel(), catch: tooLarge }));
    return yield* tooLarge();
  }
  const collected = yield* Stream.fromReadableStream({
    evaluate: () => body,
    onError: (error) => connectError(decodeFailure(error)),
  }).pipe(Stream.runFoldEffect((): Collected => ({ size: 0, parts: [] }), collect(maxBytes)));
  return new TextDecoder().decode(Buffer.concat(collected.parts));
});

const pin = Effect.fn("Egress.pin")(function* (policy: EgressPolicy, raw: string) {
  const target = yield* checkUrl(policy, raw);
  const addresses = isIP(target.host) === 0 ? yield* policy.resolve(target.host) : [target.host];
  // Any denied answer refuses the host: a mixed answer set is a rebinding signal.
  if (!Arr.every(addresses, policy.isAllowedAddress)) return yield* deniedAddress(target.host);
  const ip = yield* Effect.fromOption(Arr.head(addresses)).pipe(
    Effect.mapError(() => deniedAddress(target.host)),
  );
  return { url: target.url, host: target.host, ip } satisfies PinnedTarget;
});

const tooManyRedirects = () => refused("too many redirects");
const deniedAddress = (host: string) => refused(`${host} resolves to a denied address`);

const refused = (detail: string) => CarddavRefused.make({ detail });

const systemResolve = (host: string): Effect.Effect<readonly string[], CarddavUnavailable> =>
  Effect.tryPromise({
    try: () => lookup(host, { all: true, verbatim: true }),
    catch: () =>
      CarddavUnavailable.make({ reason: "network", detail: `dns lookup failed for ${host}` }),
  }).pipe(Effect.map(Arr.map((entry) => entry.address)));

const normalizeHost = (hostname: string): string =>
  Fn.pipe(hostname, Str.toLowerCase, Str.replace(BRACKETS, ""), Str.replace(TRAILING_DOT, ""));

const hostOf = (origin: string): string =>
  URL.canParse(origin) ? normalizeHost(new URL(origin).hostname) : "";

/** Production policy: public addresses only, ports 443/8443, `APP_ORIGIN` host denied. */
export const defaultPolicy = (appOrigin: string): EgressPolicy => ({
  appOriginHost: hostOf(appOrigin),
  resolve: systemResolve,
  isAllowedAddress: isPublicAddress,
  allowedPorts: new Set([443, 8443]),
  maxBytes: MAX_BODY_BYTES,
});

/** An unparsable `APP_ORIGIN` leaves `appOriginHost` empty, which fails closed. */
const deniedHost = (policy: EgressPolicy, host: string): boolean =>
  policy.appOriginHost === "" ||
  host === policy.appOriginHost ||
  host === "run.app" ||
  Str.endsWith(".run.app")(host);

const checkUrl = (
  policy: EgressPolicy,
  raw: string,
): Effect.Effect<{ url: URL; host: string }, CarddavRefused> => {
  if (!URL.canParse(raw)) return Effect.fail(refused("not a URL"));
  const url = new URL(raw);
  const port = url.port === "" ? 443 : Number(url.port);
  const host = normalizeHost(url.hostname);
  if (url.protocol !== "https:") return Effect.fail(refused("only https is allowed"));
  if (url.username !== "" || url.password !== "")
    return Effect.fail(refused("credentials in the URL"));
  if (!policy.allowedPorts.has(port)) return Effect.fail(refused(`port ${port} is not allowed`));
  if (deniedHost(policy, host)) return Effect.fail(refused(`host ${host} is not allowed`));
  return Effect.succeed({ url, host });
};

/** The fields Bun's fetch and stream errors carry (`code` such as `ERR_TLS_CERT_ALTNAME_INVALID`). */
const FetchFailure = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});
const decodeFailure = Schema.decodeUnknownOption(FetchFailure);

const connectError = (failure: Option.Option<typeof FetchFailure.Type>): CarddavUnavailable => {
  const text = Option.match(failure, {
    onNone: () => "connection failed",
    onSome: (f) => `${f.code ?? ""} ${f.message ?? ""}`,
  });
  const tls = TLS_FAILURE.test(text);
  return CarddavUnavailable.make({
    reason: tls ? "tls" : "network",
    detail: Fn.pipe(text, Str.trim, Str.slice(0, 200)),
  });
};

const tooLarge = () =>
  CarddavUnavailable.make({ reason: "too_large", detail: "response body over limit" });

/** Fold state; `parts` is appended in place so collecting stays linear in the chunk count. */
interface Collected {
  size: number;
  readonly parts: Uint8Array[];
}

const collect = (maxBytes: number) => (acc: Collected, chunk: Uint8Array) => {
  if (acc.size + chunk.byteLength > maxBytes) return Effect.fail(tooLarge());
  acc.size += chunk.byteLength;
  acc.parts.push(chunk);
  return Effect.succeed(acc);
};

const nextHop = (request: EgressRequest, response: EgressResponse) => {
  const location = response.headers.get("location");
  if (
    !REDIRECTS.has(response.status) ||
    location === null ||
    !URL.canParse(location, response.url)
  ) {
    return Option.none();
  }
  const next = new URL(location, response.url);
  const sameOrigin = next.origin === new URL(response.url).origin;
  const method = response.status === 303 ? "GET" : request.method;
  const body = response.status === 303 ? undefined : request.body;
  return Option.some({
    ...request,
    method,
    body,
    url: next.href,
    authorization: sameOrigin ? request.authorization : null,
  });
};
