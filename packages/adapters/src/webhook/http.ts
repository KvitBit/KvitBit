/**
 * HTTPS `WebhookSender` (ADR-0011). The host is resolved inside the socket's `lookup` hook and
 * every answer is checked, so DNS rebinding between validation and connect is still refused.
 * Redirects are never followed: a 3xx is `WebhookRejected` (fetch's `redirect: "error"`).
 */

import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { WEBHOOK_TIMEOUT_SECONDS } from "@kvitbit/api-contract";
import { type OutboundWebhook, WebhookNotAccepted, WebhookRejected } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { isPublicAddress } from "../egress/address";
import type { WebhookSenderService } from "./local";
import { signedHeaders } from "./sign";

const DEFAULT_TIMEOUT_MS = WEBHOOK_TIMEOUT_SECONDS * 1000;
const FORBIDDEN_ADDRESS = "forbidden address";

const rejected = (reason: string) => WebhookRejected.make({ reason });

const BRACKETS = /^\[|\]$/g;
const IP_LITERAL = /^[\d.]+$|:/;

const isLocalName = (host: string): boolean =>
  host === "localhost" || Str.endsWith(".localhost")(host) || Str.endsWith(".internal")(host);

/** Accepts only `https:` URLs without credentials whose host is not a local name or forbidden IP literal. */
export const validateWebhookUrl = Effect.fn("validateWebhookUrl")(function* (raw: string) {
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url === undefined) return yield* rejected("invalid URL");
  if (url.protocol !== "https:") return yield* rejected("only https URLs are allowed");
  if (url.username !== "" || url.password !== "") return yield* rejected("credentials in URL");
  const host = Str.toLowerCase(Str.replace(BRACKETS, "")(url.hostname));
  if (isLocalName(host)) return yield* rejected(FORBIDDEN_ADDRESS);
  if (IP_LITERAL.test(host) && !isPublicAddress(host)) {
    return yield* rejected(FORBIDDEN_ADDRESS);
  }
  return url;
});

/** Wraps `dns.lookup` so any forbidden answer fails the connection with `FORBIDDEN_ADDRESS`. */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses: Array<LookupAddress>) => {
    if (error !== null) return callback(error, []);
    if (addresses.length === 0 || Arr.some(addresses, (a) => !isPublicAddress(a.address))) {
      return callback(new Error(FORBIDDEN_ADDRESS), []);
    }
    if (options.all === true) return callback(null, addresses);
    const [first] = addresses;
    return callback(null, first?.address ?? "", first?.family ?? 4);
  });
};

type PostOutcome =
  | { readonly _tag: "status"; readonly status: number }
  | { readonly _tag: "error"; readonly error: Error };

interface PostInput {
  readonly url: URL;
  readonly body: string;
  readonly headers: Record<string, string>;
  readonly timeoutMs: number;
}

const post = ({ url, body, headers, timeoutMs }: PostInput) =>
  Effect.callback<PostOutcome>((resume) => {
    const req = request(url, {
      method: "POST",
      headers,
      lookup: guardedLookup,
      timeout: timeoutMs,
    });
    req.on("response", (res) => {
      res.resume();
      resume(Effect.succeed({ _tag: "status", status: res.statusCode ?? 0 }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error) => resume(Effect.succeed({ _tag: "error", error })));
    req.end(body);
    return Effect.sync(() => req.destroy());
  });

const classify = (outcome: PostOutcome, durationMs: number) => {
  if (outcome._tag === "error") {
    return outcome.error.message === FORBIDDEN_ADDRESS
      ? Effect.fail(WebhookRejected.make({ reason: FORBIDDEN_ADDRESS, durationMs }))
      : Effect.fail(WebhookNotAccepted.make({ durationMs, cause: outcome.error }));
  }
  const { status } = outcome;
  if (status >= 200 && status < 300) return Effect.succeed({ status, durationMs });
  if (status >= 300 && status < 400) {
    return Effect.fail(
      WebhookRejected.make({ reason: "redirects are not followed", status, durationMs }),
    );
  }
  return Effect.fail(WebhookNotAccepted.make({ status, durationMs }));
};

/** Signs and POSTs each webhook over HTTPS with the SSRF guard. */
export const makeHttpWebhookSender = (
  opts: { readonly timeoutMs?: number } = {},
): WebhookSenderService => ({
  enabled: true,
  send: Effect.fn("HttpWebhookSender.send")(function* (message: OutboundWebhook) {
    const url = yield* validateWebhookUrl(message.url);
    const startedAt = yield* Clock.currentTimeMillis;
    const timestamp = String(Math.floor(startedAt / 1000));
    const headers = yield* signedHeaders({ message, timestamp });
    const outcome = yield* post({
      url,
      body: message.body,
      headers,
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
    const finishedAt = yield* Clock.currentTimeMillis;
    const durationMs = Math.max(0, Math.round(finishedAt - startedAt));
    return yield* classify(outcome, durationMs);
  }),
});
