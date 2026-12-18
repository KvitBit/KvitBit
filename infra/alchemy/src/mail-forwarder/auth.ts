/**
 * RFC 7208 (SPF) and RFC 6376 / RFC 8301 / RFC 8463 (DKIM) verifier.
 *
 * Operates strictly on exact wire bytes using `dkim-core.ts` (`node:crypto`),
 * `node:dns/promises`, and `node:net` behind an injectable `DnsResolver` Effect service
 * so unit tests never touch live DNS.
 */

import dnsPromises from "node:dns/promises";
import net from "node:net";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  buildDkimSigningInput,
  type DkimAlgorithm,
  type DkimKeyFailureCode,
  type DkimSigParseFailureCode,
  normalizeDomain,
  type ParsedDkimSignature,
  parseDkimSignatureField,
  parseRawHeaderFields,
  type RawHeaderField,
  splitRawMessage,
  verifyDkimBodyHash,
  verifyDkimSignatureAgainstTxtRecords,
} from "./dkim-core";

export { normalizeDomain } from "./dkim-core";

const DNS_QUERY_TIMEOUT = Duration.seconds(3);
const MAX_SPF_DNS_LOOKUPS = 10;
const MAX_SPF_VOID_LOOKUPS = 2;
const MAX_SPF_MX_HOSTS = 10;
const MAX_DKIM_SIGNATURES = 10;
const MAX_DKIM_HEADER_BYTES = 64 * 1024;

const CRITICAL_DKIM_HEADERS: ReadonlyArray<string> = ["from", "subject", "date", "content-type"];

const spfVersionPattern = /^v=spf1(?:[ \t]|$)/i;
const ipv4OctetPattern = /^\d{1,3}$/;
const ipv6GroupPattern = /^[0-9a-fA-F]{1,4}$/;
const unsignedIntPattern = /^\d+$/;
const domainPattern =
  /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)+$/i;
const modifierNamePattern = /^[a-z][a-z0-9_.-]*$/i;
const spfMacroPattern = /%([%_-]|\{[a-zA-Z]\d*r?[.+,-/=_]*\})/g;
const spfWhitespacePattern = /[ \t]+/;

const DnsCauseSchema = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});

const decodeDnsCause = Schema.decodeUnknownOption(DnsCauseSchema);

export type DnsErrorKind = "notfound" | "nodata" | "temperror";

export class DnsLookupError extends Schema.TaggedError<
  DnsLookupError,
  { readonly brand: unique symbol }
>()("DnsLookupError", {
  kind: Schema.Literals(["notfound", "nodata", "temperror"] as const),
  reason: Schema.String,
}) {}

export interface MxRecord {
  readonly exchange: string;
  readonly priority: number;
}

export interface DnsResolverService {
  readonly resolveTxt: (
    domain: string,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<string>>, DnsLookupError>;
  readonly resolve4: (domain: string) => Effect.Effect<ReadonlyArray<string>, DnsLookupError>;
  readonly resolve6: (domain: string) => Effect.Effect<ReadonlyArray<string>, DnsLookupError>;
  readonly resolveMx: (domain: string) => Effect.Effect<ReadonlyArray<MxRecord>, DnsLookupError>;
}

export class DnsResolver extends Context.Service<DnsResolver, DnsResolverService>()(
  "@kvitbit/alchemy/mail-forwarder/auth/DnsResolver",
) {}

export type SpfStatus =
  | "pass"
  | "fail"
  | "softfail"
  | "neutral"
  | "none"
  | "temperror"
  | "permerror";

export interface SpfResult {
  readonly status: SpfStatus;
  readonly domain: string;
}

export interface SpfCheckInput {
  readonly remoteIp: string;
  readonly mailFrom: string;
  readonly heloDomain: string;
}

export type DkimStatus = "pass" | "fail" | "temperror" | "permerror";

export interface DkimSignatureResult {
  readonly domain: string;
  readonly selector: string;
  readonly status: DkimStatus;
  readonly reason?: string;
}

export interface DkimVerifyOptions {
  readonly nowSeconds?: number;
  readonly dns?: DnsResolverService;
}

interface ParsedIp {
  readonly family: 4 | 6;
  readonly value: bigint;
  readonly canonical: string;
}

interface SpfEvalState {
  dnsLookups: number;
  voidLookups: number;
}

interface SpfContext {
  readonly ip: ParsedIp;
  readonly mailFrom: string;
  readonly heloDomain: string;
  readonly currentDomain: string;
}

interface ParsedMechanism {
  readonly qualifier: SpfStatus;
  readonly name: string;
  readonly arg: string;
}

interface ParsedSpfTerms {
  readonly mechanisms: ReadonlyArray<ParsedMechanism>;
  readonly redirect: string | undefined;
}

type MechanismOutcome = "match" | "nomatch" | "temperror" | "permerror";

// ---------------------------------------------------------------------------
// Public entrypoints (top-down layout for clarity and low reader load)
// ---------------------------------------------------------------------------

export const liveDnsResolver: DnsResolverService = {
  resolveTxt: (domain) => runDnsQuery(() => dnsPromises.resolveTxt(domain)),
  resolve4: (domain) => runDnsQuery(() => dnsPromises.resolve4(domain)),
  resolve6: (domain) => runDnsQuery(() => dnsPromises.resolve6(domain)),
  resolveMx: (domain) => runDnsQuery(() => dnsPromises.resolveMx(domain)),
};

export const extractHeaderFromDomain = (fromAddress: string | undefined): string | null => {
  if (fromAddress === undefined || fromAddress.length === 0) return null;
  const atIdx = Option.getOrElse(Str.lastIndexOf("@")(fromAddress), () => -1);
  if (atIdx <= 0 || atIdx === fromAddress.length - 1) return null;
  const domain = normalizeDomain(Str.slice(atIdx + 1)(fromAddress));
  return domain.length > 0 ? domain : null;
};

const verifySpfImpl = (
  input: SpfCheckInput,
  dnsOverride?: DnsResolverService,
): Effect.Effect<SpfResult> =>
  Effect.gen(function* () {
    const domain = selectSpfDomain(input.mailFrom, input.heloDomain);
    const ip = parseIp(input.remoteIp);
    if (ip === null || !domainPattern.test(domain)) {
      return { status: "none", domain };
    }
    const dnsOpt = yield* Effect.serviceOption(DnsResolver);
    const dns = dnsOverride ?? Option.getOrElse(dnsOpt, () => liveDnsResolver);
    const state: SpfEvalState = { dnsLookups: 0, voidLookups: 0 };
    const status = yield* evaluateSpfDomain(
      dns,
      {
        ip,
        mailFrom: Str.trim(input.mailFrom),
        heloDomain: normalizeDomain(input.heloDomain),
        currentDomain: domain,
      },
      state,
      new Set([domain]),
    );
    return { status, domain };
  });

export const verifySpf: {
  (dnsOverride?: DnsResolverService): (input: SpfCheckInput) => Effect.Effect<SpfResult>;
  (input: SpfCheckInput, dnsOverride?: DnsResolverService): Effect.Effect<SpfResult>;
} = Fn.dual((args) => Predicate.isObject(args[0]) && "remoteIp" in args[0], verifySpfImpl);

const verifyDkimImpl = (
  rawBytes: Uint8Array,
  options?: DkimVerifyOptions,
): Effect.Effect<ReadonlyArray<DkimSignatureResult>> =>
  Effect.gen(function* () {
    const { headerRaw, bodyBytes, headerEnd } = splitRawMessage(rawBytes);
    if (headerEnd > MAX_DKIM_HEADER_BYTES) return [];
    const headers = parseRawHeaderFields(headerRaw);
    const dkimHeaders = Arr.filter(headers, (h) => h.nameLower === "dkim-signature").slice(
      0,
      MAX_DKIM_SIGNATURES,
    );
    if (dkimHeaders.length === 0) return [];

    const dnsOpt = yield* Effect.serviceOption(DnsResolver);
    const dns = options?.dns ?? Option.getOrElse(dnsOpt, () => liveDnsResolver);
    const nowMs = yield* Clock.currentTimeMillis;
    const nowSec = options?.nowSeconds ?? Math.floor(nowMs / 1000);

    return yield* Effect.forEach(
      dkimHeaders,
      (sigEntry) => verifyOneDkimSignature(dns, headers, bodyBytes, sigEntry, nowSec),
      { concurrency: 1 },
    );
  });

export const verifyDkim: {
  (
    options?: DkimVerifyOptions,
  ): (rawBytes: Uint8Array) => Effect.Effect<ReadonlyArray<DkimSignatureResult>>;
  (
    rawBytes: Uint8Array,
    options?: DkimVerifyOptions,
  ): Effect.Effect<ReadonlyArray<DkimSignatureResult>>;
} = Fn.dual((args) => args[0] instanceof Uint8Array, verifyDkimImpl);

// ---------------------------------------------------------------------------
// DNS query wrapper
// ---------------------------------------------------------------------------

function classifyDnsCause(parsed: typeof DnsCauseSchema.Type): DnsLookupError {
  const code = Str.toUpperCase(parsed.code ?? "");
  const msg = parsed.message ?? "";
  const reason = msg.length > 0 ? msg : code.length > 0 ? code : "dns error";
  if (code === "ENOTFOUND" || code === "NXDOMAIN") {
    return DnsLookupError.make({ kind: "notfound", reason });
  }
  if (code === "ENODATA" || code === "NODATA") {
    return DnsLookupError.make({ kind: "nodata", reason });
  }
  return DnsLookupError.make({ kind: "temperror", reason });
}

function runDnsQuery<A>(query: () => Promise<A>): Effect.Effect<A, DnsLookupError> {
  return Effect.tryPromise({
    try: query,
    catch: (cause) =>
      decodeDnsCause(cause).pipe(
        Option.map(classifyDnsCause),
        Option.getOrElse(() => DnsLookupError.make({ kind: "temperror", reason: "dns error" })),
      ),
  }).pipe(
    Effect.timeoutOption(DNS_QUERY_TIMEOUT),
    Effect.flatMap((opt) =>
      Effect.fromOption(opt).pipe(
        Effect.mapError(() => DnsLookupError.make({ kind: "temperror", reason: "timeout" })),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// SPF evaluator (RFC 7208)
// ---------------------------------------------------------------------------

function evaluateSpfDomain(
  dns: DnsResolverService,
  ctx: SpfContext,
  state: SpfEvalState,
  visited: ReadonlySet<string>,
): Effect.Effect<SpfStatus> {
  return Effect.gen(function* () {
    const txtRes = yield* Effect.result(dns.resolveTxt(ctx.currentDomain));
    if (txtRes._tag === "Failure") {
      return txtRes.failure.kind === "temperror" ? "temperror" : "none";
    }
    const selected = selectSpfRecord(txtRes.success);
    if (selected.kind !== "ok") return selected.kind;
    const parsed = parseSpfTerms(selected.record);
    if (parsed === null) return "permerror";

    for (const mech of parsed.mechanisms) {
      const outcome = yield* evalMechanism(dns, mech, ctx, state, visited);
      if (outcome === "match") return mech.qualifier;
      if (outcome === "temperror" || outcome === "permerror") return outcome;
    }

    if (parsed.redirect !== undefined) {
      return yield* evalRedirectModifier(dns, ctx, parsed.redirect, state, visited);
    }
    return "neutral";
  });
}

function evalRedirectModifier(
  dns: DnsResolverService,
  ctx: SpfContext,
  rawTarget: string,
  state: SpfEvalState,
  visited: ReadonlySet<string>,
): Effect.Effect<SpfStatus> {
  return Effect.gen(function* () {
    if (!consumeDnsLookup(state)) return "permerror";
    const target = normalizeDomain(expandSpfMacros(rawTarget, ctx));
    if (!domainPattern.test(target) || visited.has(target)) return "permerror";
    const redirected = yield* evaluateSpfDomain(
      dns,
      { ...ctx, currentDomain: target },
      state,
      new Set([...visited, target]),
    );
    return redirected === "none" ? "permerror" : redirected;
  });
}

function evalMechanism(
  dns: DnsResolverService,
  mech: ParsedMechanism,
  ctx: SpfContext,
  state: SpfEvalState,
  visited: ReadonlySet<string>,
): Effect.Effect<MechanismOutcome> {
  switch (mech.name) {
    case "all":
      return Effect.succeed(mech.arg.length === 0 ? "match" : "permerror");
    case "ip4":
      return Effect.succeed(matchIpCidrMechanism(ctx.ip, 4, mech.arg));
    case "ip6":
      return Effect.succeed(matchIpCidrMechanism(ctx.ip, 6, mech.arg));
    case "a":
      return evalAMechanism(dns, ctx, mech.arg, state);
    case "mx":
      return evalMxMechanism(dns, ctx, mech.arg, state);
    case "exists":
      return evalExistsMechanism(dns, ctx, mech.arg, state);
    case "ptr":
      return Effect.succeed(consumeDnsLookup(state) ? "nomatch" : "permerror");
    case "include":
      return evalIncludeMechanism(dns, ctx, mech.arg, state, visited);
    default:
      return Effect.succeed("permerror");
  }
}

function evalIncludeMechanism(
  dns: DnsResolverService,
  ctx: SpfContext,
  arg: string,
  state: SpfEvalState,
  visited: ReadonlySet<string>,
): Effect.Effect<MechanismOutcome> {
  return Effect.gen(function* () {
    if (!consumeDnsLookup(state)) return "permerror";
    const target = normalizeDomain(expandSpfMacros(arg, ctx));
    if (!domainPattern.test(target) || visited.has(target)) return "permerror";
    const subStatus = yield* evaluateSpfDomain(
      dns,
      { ...ctx, currentDomain: target },
      state,
      new Set([...visited, target]),
    );
    if (subStatus === "pass") return "match";
    if (subStatus === "temperror") return "temperror";
    if (subStatus === "permerror" || subStatus === "none") return "permerror";
    return "nomatch";
  });
}

function evalAMechanism(
  dns: DnsResolverService,
  ctx: SpfContext,
  arg: string,
  state: SpfEvalState,
): Effect.Effect<MechanismOutcome> {
  return Effect.gen(function* () {
    if (!consumeDnsLookup(state)) return "permerror";
    const parsed = splitTargetAndPrefix(expandSpfMacros(arg, ctx), ctx.currentDomain);
    if (parsed === null || !domainPattern.test(parsed.domain)) return "permerror";
    const res = yield* Effect.result(lookupHostIps(dns, parsed.domain, ctx.ip.family));
    if (res._tag === "Failure") {
      if (res.failure.kind === "temperror") return "temperror";
      return recordVoidLookup(state) ? "nomatch" : "permerror";
    }
    if (res.success.length === 0) {
      return recordVoidLookup(state) ? "nomatch" : "permerror";
    }
    const prefix = ctx.ip.family === 4 ? parsed.v4 : parsed.v6;
    return anyAddressMatches(ctx.ip, res.success, prefix) ? "match" : "nomatch";
  });
}

function evalMxMechanism(
  dns: DnsResolverService,
  ctx: SpfContext,
  arg: string,
  state: SpfEvalState,
): Effect.Effect<MechanismOutcome> {
  return Effect.gen(function* () {
    if (!consumeDnsLookup(state)) return "permerror";
    const parsed = splitTargetAndPrefix(expandSpfMacros(arg, ctx), ctx.currentDomain);
    if (parsed === null || !domainPattern.test(parsed.domain)) return "permerror";
    const mxRes = yield* Effect.result(dns.resolveMx(parsed.domain));
    if (mxRes._tag === "Failure") {
      if (mxRes.failure.kind === "temperror") return "temperror";
      return recordVoidLookup(state) ? "nomatch" : "permerror";
    }
    if (mxRes.success.length === 0) {
      return recordVoidLookup(state) ? "nomatch" : "permerror";
    }
    if (mxRes.success.length > MAX_SPF_MX_HOSTS) return "permerror";
    const prefix = ctx.ip.family === 4 ? parsed.v4 : parsed.v6;
    return yield* matchMxHosts(dns, ctx.ip, mxRes.success, prefix);
  });
}

function matchMxHosts(
  dns: DnsResolverService,
  ip: ParsedIp,
  records: ReadonlyArray<MxRecord>,
  prefix: number,
): Effect.Effect<MechanismOutcome> {
  return Effect.gen(function* () {
    let sawTempError = false;
    for (const record of records) {
      const host = normalizeDomain(record.exchange);
      if (host.length === 0) continue;
      const ipsRes = yield* Effect.result(lookupHostIps(dns, host, ip.family));
      if (ipsRes._tag === "Failure") {
        if (ipsRes.failure.kind === "temperror") sawTempError = true;
        continue;
      }
      if (anyAddressMatches(ip, ipsRes.success, prefix)) return "match";
    }
    return sawTempError ? "temperror" : "nomatch";
  });
}

function evalExistsMechanism(
  dns: DnsResolverService,
  ctx: SpfContext,
  arg: string,
  state: SpfEvalState,
): Effect.Effect<MechanismOutcome> {
  return Effect.gen(function* () {
    if (!consumeDnsLookup(state)) return "permerror";
    const target = normalizeDomain(expandSpfMacros(arg, ctx));
    if (!domainPattern.test(target)) return "permerror";
    const res = yield* Effect.result(dns.resolve4(target));
    if (res._tag === "Failure") {
      if (res.failure.kind === "temperror") return "temperror";
      return recordVoidLookup(state) ? "nomatch" : "permerror";
    }
    if (res.success.length === 0) {
      return recordVoidLookup(state) ? "nomatch" : "permerror";
    }
    return "match";
  });
}

function selectSpfDomain(mailFrom: string, heloDomain: string): string {
  const fromDomain = extractHeaderFromDomain(mailFrom);
  return fromDomain ?? normalizeDomain(heloDomain);
}

function consumeDnsLookup(state: SpfEvalState): boolean {
  state.dnsLookups += 1;
  return state.dnsLookups <= MAX_SPF_DNS_LOOKUPS;
}

function recordVoidLookup(state: SpfEvalState): boolean {
  state.voidLookups += 1;
  return state.voidLookups <= MAX_SPF_VOID_LOOKUPS;
}

function lookupHostIps(
  dns: DnsResolverService,
  host: string,
  family: 4 | 6,
): Effect.Effect<ReadonlyArray<string>, DnsLookupError> {
  return family === 4 ? dns.resolve4(host) : dns.resolve6(host);
}

function selectSpfRecord(
  txtRecords: ReadonlyArray<ReadonlyArray<string>>,
): { readonly kind: "none" | "permerror" } | { readonly kind: "ok"; readonly record: string } {
  const joined = Arr.map(txtRecords, (chunks) => Arr.join(chunks, ""));
  const matches = Arr.filter(joined, (rec) => spfVersionPattern.test(rec));
  if (matches.length === 0) return { kind: "none" };
  if (matches.length > 1) return { kind: "permerror" };
  return { kind: "ok", record: matches[0] ?? "" };
}

function parseSpfTerms(record: string): ParsedSpfTerms | null {
  const tokens = Arr.filter(Str.split(Str.trim(record), spfWhitespacePattern), (t) => t.length > 0);
  const mechanisms: Array<ParsedMechanism> = [];
  let redirect: string | undefined;
  for (const token of tokens.slice(1)) {
    const eqIdx = Option.getOrElse(Str.indexOf("=")(token), () => -1);
    const colonIdx = Option.getOrElse(Str.indexOf(":")(token), () => -1);
    if (eqIdx > 0 && (colonIdx === -1 || eqIdx < colonIdx)) {
      const modName = Str.toLowerCase(Str.slice(0, eqIdx)(token));
      const modVal = Str.slice(eqIdx + 1)(token);
      if (!modifierNamePattern.test(modName)) return null;
      if (modName === "redirect") {
        if (redirect !== undefined || modVal.length === 0) return null;
        redirect = modVal;
      }
      continue;
    }
    const mech = parseMechanismToken(token);
    if (mech === null) return null;
    mechanisms.push(mech);
  }
  return { mechanisms, redirect };
}

function extractQualifier(token: string): { readonly qualifier: SpfStatus; readonly body: string } {
  const first = token[0] ?? "";
  switch (first) {
    case "+":
      return { qualifier: "pass", body: Str.slice(1)(token) };
    case "-":
      return { qualifier: "fail", body: Str.slice(1)(token) };
    case "~":
      return { qualifier: "softfail", body: Str.slice(1)(token) };
    case "?":
      return { qualifier: "neutral", body: Str.slice(1)(token) };
    default:
      return { qualifier: "pass", body: token };
  }
}

function parseMechanismToken(token: string): ParsedMechanism | null {
  const { qualifier, body } = extractQualifier(token);
  const colonIdx = Option.getOrElse(Str.indexOf(":")(body), () => -1);
  if (colonIdx !== -1) {
    const name = Str.toLowerCase(Str.slice(0, colonIdx)(body));
    return name.length > 0 ? { qualifier, name, arg: Str.slice(colonIdx + 1)(body) } : null;
  }
  const slashIdx = Option.getOrElse(Str.indexOf("/")(body), () => -1);
  if (slashIdx !== -1) {
    const name = Str.toLowerCase(Str.slice(0, slashIdx)(body));
    return name.length > 0 ? { qualifier, name, arg: Str.slice(slashIdx)(body) } : null;
  }
  const name = Str.toLowerCase(body);
  return name.length > 0 ? { qualifier, name, arg: "" } : null;
}

function parsePrefixPair(raw: string): { readonly v4: number; readonly v6: number } | null {
  if (raw.length === 0) return { v4: 32, v6: 128 };
  const parts = Str.split(raw, "//");
  if (parts.length > 2) return null;
  const v4Part = parts[0] ?? "";
  const v6Part = parts[1];
  const v4 = v4Part.length === 0 ? 32 : parsePrefix(v4Part, 32);
  const v6 = v6Part === undefined ? 128 : parsePrefix(v6Part, 128);
  if (v4 === null || v6 === null) return null;
  return { v4, v6 };
}

function splitTargetAndPrefix(
  arg: string,
  defaultDomain: string,
): { readonly domain: string; readonly v4: number; readonly v6: number } | null {
  if (arg.length === 0) return { domain: defaultDomain, v4: 32, v6: 128 };
  const slashIdx = Option.getOrElse(Str.indexOf("/")(arg), () => -1);
  if (slashIdx === -1) {
    return { domain: normalizeDomain(arg), v4: 32, v6: 128 };
  }
  const hostPart = Str.slice(0, slashIdx)(arg);
  const prefixes = parsePrefixPair(Str.slice(slashIdx + 1)(arg));
  if (prefixes === null) return null;
  const domain = hostPart.length === 0 ? defaultDomain : normalizeDomain(hostPart);
  return { domain, ...prefixes };
}

function expandMacroLetter(letter: string, ctx: SpfContext): string {
  const atIdx = Option.getOrElse(Str.lastIndexOf("@")(ctx.mailFrom), () => -1);
  const local = atIdx > 0 ? Str.slice(0, atIdx)(ctx.mailFrom) : "postmaster";
  const sender = ctx.mailFrom.length > 0 ? ctx.mailFrom : `postmaster@${ctx.currentDomain}`;
  switch (Str.toLowerCase(letter)) {
    case "s":
      return sender;
    case "l":
      return local;
    case "o":
      return extractHeaderFromDomain(ctx.mailFrom) ?? ctx.currentDomain;
    case "d":
      return ctx.currentDomain;
    case "i":
      return ctx.ip.canonical;
    case "v":
      return ctx.ip.family === 4 ? "in-addr" : "ip6";
    case "h":
      return ctx.heloDomain.length > 0 ? ctx.heloDomain : ctx.currentDomain;
    default:
      return "";
  }
}

function expandMacroToken(token: string, ctx: SpfContext): string {
  if (token === "%") return "%";
  if (token === "_") return " ";
  if (token === "-") return "%20";
  const inner = Str.slice(1, -1)(token);
  return expandMacroLetter(inner[0] ?? "", ctx);
}

function expandSpfMacros(raw: string, ctx: SpfContext): string {
  if (!Str.includes("%")(raw)) return raw;
  let out = "";
  let offset = 0;
  for (const match of Str.matchAll(spfMacroPattern)(raw)) {
    const whole = match[0];
    const token = match[1] ?? "";
    const index = match.index ?? offset;
    out += Str.slice(offset, index)(raw);
    out += expandMacroToken(token, ctx);
    offset = index + whole.length;
  }
  return out + Str.slice(offset)(raw);
}

// ---------------------------------------------------------------------------
// IPv4 & IPv6 CIDR helpers
// ---------------------------------------------------------------------------

function matchIpCidrMechanism(ip: ParsedIp, family: 4 | 6, arg: string): MechanismOutcome {
  if (arg.length === 0) return "permerror";
  const cidr = parseCidrArg(family, arg);
  if (cidr === null) return "permerror";
  if (ip.family !== family) return "nomatch";
  return matchesCidr(ip.value, cidr.netVal, cidr.prefix, cidr.bits) ? "match" : "nomatch";
}

function parseCidrArg(
  family: 4 | 6,
  arg: string,
): { readonly netVal: bigint; readonly prefix: number; readonly bits: 32 | 128 } | null {
  const bits: 32 | 128 = family === 4 ? 32 : 128;
  const slashIdx = Option.getOrElse(Str.indexOf("/")(arg), () => -1);
  if (slashIdx === -1) {
    const netVal = parseFamilyIp(family, arg);
    return netVal === null ? null : { netVal, prefix: bits, bits };
  }
  const netVal = parseFamilyIp(family, Str.slice(0, slashIdx)(arg));
  const prefix = parsePrefix(Str.slice(slashIdx + 1)(arg), bits);
  if (netVal === null || prefix === null) return null;
  return { netVal, prefix, bits };
}

function parseFamilyIp(family: 4 | 6, raw: string): bigint | null {
  return family === 4 ? parseIpv4ToBigInt(raw) : parseIpv6ToBigInt(raw);
}

function anyAddressMatches(
  ip: ParsedIp,
  addresses: ReadonlyArray<string>,
  prefix: number,
): boolean {
  const bits: 32 | 128 = ip.family === 4 ? 32 : 128;
  for (const addr of addresses) {
    const netVal = parseFamilyIp(ip.family, addr);
    if (netVal !== null && matchesCidr(ip.value, netVal, prefix, bits)) {
      return true;
    }
  }
  return false;
}

function normalizeRemoteIpString(raw: string): string {
  const trimmed = Str.trim(raw);
  if (Str.startsWith("::ffff:")(Str.toLowerCase(trimmed))) {
    const mapped = Str.slice(7)(trimmed);
    if (net.isIP(mapped) === 4) return mapped;
  }
  return trimmed;
}

function parseIpv4ToBigInt(ip: string): bigint | null {
  if (net.isIP(ip) !== 4) return null;
  const parts = Str.split(ip, ".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!ipv4OctetPattern.test(part)) return null;
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function replaceEmbeddedIpv4(ip: string): string | null {
  if (!Str.includes(".")(ip)) return ip;
  const lastColon = Option.getOrElse(Str.lastIndexOf(":")(ip), () => -1);
  if (lastColon === -1) return null;
  const v4 = parseIpv4ToBigInt(Str.slice(lastColon + 1)(ip));
  if (v4 === null) return null;
  const hi = Number((v4 >> 16n) & 0xffffn).toString(16);
  const lo = Number(v4 & 0xffffn).toString(16);
  return `${Str.slice(0, lastColon + 1)(ip)}${hi}:${lo}`;
}

function expandIpv6Groups(raw: string): ReadonlyArray<string> | null {
  const normalized = replaceEmbeddedIpv4(raw);
  if (normalized === null) return null;
  const halves = Str.split(normalized, "::");
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const groups = Str.split(normalized, ":");
    return groups.length === 8 ? groups : null;
  }
  const left = halves[0] === "" ? [] : Str.split(halves[0] ?? "", ":");
  const right = halves[1] === "" ? [] : Str.split(halves[1] ?? "", ":");
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Arr.replicate("0", missing), ...right];
}

function parseIpv6ToBigInt(ip: string): bigint | null {
  if (net.isIP(ip) !== 6) return null;
  const groups = expandIpv6Groups(ip);
  if (groups === null || groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) {
    if (!ipv6GroupPattern.test(group)) return null;
    value = (value << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return value;
}

function parseIp(raw: string): ParsedIp | null {
  const canonical = normalizeRemoteIpString(raw);
  const family = net.isIP(canonical);
  if (family === 4) {
    const value = parseIpv4ToBigInt(canonical);
    return value === null ? null : { family: 4, value, canonical };
  }
  if (family === 6) {
    const value = parseIpv6ToBigInt(canonical);
    return value === null ? null : { family: 6, value, canonical };
  }
  return null;
}

function parsePrefix(raw: string, maxBits: number): number | null {
  if (!unsignedIntPattern.test(raw)) return null;
  const num = Number.parseInt(raw, 10);
  return num >= 0 && num <= maxBits ? num : null;
}

function matchesCidr(ipVal: bigint, netVal: bigint, prefix: number, bits: 32 | 128): boolean {
  if (prefix === 0) return true;
  const shift = BigInt(bits - prefix);
  return ipVal >> shift === netVal >> shift;
}

// ---------------------------------------------------------------------------
// DKIM verifier (RFC 6376 / RFC 8301 / RFC 8463, delegating to dkim-core)
// ---------------------------------------------------------------------------

function mapSigParseReason(code: DkimSigParseFailureCode): string {
  return code === "unsupported_version" ? "missing_required_tag" : code;
}

function mapKeyFailureReason(code: DkimKeyFailureCode, algorithm: DkimAlgorithm): string {
  if (code === "malformed_key_record" || code === "invalid_key_version") {
    return "invalid_key_record";
  }
  if (code === "invalid_public_key") {
    return algorithm === "ed25519-sha256" ? "invalid_ed25519_key" : "invalid_rsa_key";
  }
  return code;
}

function failDkim(
  domain: string,
  selector: string,
  status: "fail" | "temperror" | "permerror",
  reason: string,
): DkimSignatureResult {
  return { domain, selector, status, reason };
}

function hasDuplicateUnoversignedCriticalHeader(
  headers: ReadonlyArray<RawHeaderField>,
  signedHeaders: ReadonlyArray<string>,
): boolean {
  for (const crit of CRITICAL_DKIM_HEADERS) {
    let actualCount = 0;
    for (const h of headers) {
      if (h.nameLower === crit) actualCount += 1;
    }
    if (actualCount <= 1) continue;
    let signedCount = 0;
    for (const sh of signedHeaders) {
      if (sh === crit) signedCount += 1;
    }
    if (signedCount <= actualCount) return true;
  }
  return false;
}

function verifyOneDkimSignature(
  dns: DnsResolverService,
  headers: ReadonlyArray<RawHeaderField>,
  body: Buffer,
  sigEntry: RawHeaderField,
  nowSec: number,
): Effect.Effect<DkimSignatureResult> {
  return Effect.gen(function* () {
    const parsed = parseDkimSignatureField({
      field: sigEntry,
      nowSec,
      lowercaseSelector: true,
    });
    if (!parsed.ok) {
      return failDkim(
        parsed.domain,
        parsed.selector,
        parsed.status,
        mapSigParseReason(parsed.code),
      );
    }
    const { sig } = parsed;

    if (hasDuplicateUnoversignedCriticalHeader(headers, sig.signedHeaders)) {
      return failDkim(sig.domain, sig.selector, "fail", "duplicate_critical_header");
    }

    if (
      !verifyDkimBodyHash({ bodyBytes: body, bodyCanon: sig.bodyCanon, expectedBh: sig.bodyHash })
    ) {
      return failDkim(sig.domain, sig.selector, "fail", "body_hash_mismatch");
    }

    return yield* verifyDkimWithDnsKey(dns, headers, sigEntry, sig);
  });
}

function verifyDkimWithDnsKey(
  dns: DnsResolverService,
  headers: ReadonlyArray<RawHeaderField>,
  sigEntry: RawHeaderField,
  sig: ParsedDkimSignature,
): Effect.Effect<DkimSignatureResult> {
  return Effect.gen(function* () {
    const keyDomain = `${sig.selector}._domainkey.${sig.domain}`;
    const txtRes = yield* Effect.result(dns.resolveTxt(keyDomain));
    if (txtRes._tag === "Failure") {
      return txtRes.failure.kind === "temperror"
        ? failDkim(sig.domain, sig.selector, "temperror", "dns_temperror")
        : failDkim(sig.domain, sig.selector, "permerror", "key_not_found");
    }

    const built = buildDkimSigningInput({
      fields: headers,
      sigField: sigEntry,
      signedHeaders: sig.signedHeaders,
      headerCanon: sig.headerCanon,
    });
    if (built === undefined) {
      return failDkim(sig.domain, sig.selector, "permerror", "missing_signature_bytes");
    }

    const outcome = yield* verifyDkimSignatureAgainstTxtRecords({
      algorithm: sig.algorithm,
      signingDomain: sig.domain,
      identityDomain: sig.identityDomain,
      dnsHost: keyDomain,
      signingInput: built.signingInput,
      signature: sig.signature,
      txtRecords: Arr.map(txtRes.success, (chunks) => Arr.join(chunks, "")),
      rejectTestingKey: true,
    });
    if (!outcome.ok) {
      return failDkim(
        sig.domain,
        sig.selector,
        outcome.status,
        mapKeyFailureReason(outcome.code, sig.algorithm),
      );
    }
    return { domain: sig.domain, selector: sig.selector, status: "pass" };
  });
}
