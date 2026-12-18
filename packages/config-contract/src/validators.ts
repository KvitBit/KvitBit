import * as Arr from "effect/Array";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { FORBIDDEN_OPT_OUT_ENV_VARS } from "./modes";

const digitsOnlyPattern = /^\d+$/;
const trailingDotsPattern = /\.+$/;
const rootPathPattern = /^\/*$/;
const crlfPattern = /[\r\n]/;
const bracketMatchPattern = /^[^<>]*<([^<>]+)>$/;
const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IPV4_LOOPBACK_PATTERN =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV4_ADDR_PATTERN = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_HEXTET_PATTERN = /^[0-9a-f]{1,4}$/;
const EMAIL_LOCAL_ATOM = "[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+";
const EMAIL_ADDR_PATTERN = new RegExp(
  `^${EMAIL_LOCAL_ATOM}(?:\\.${EMAIL_LOCAL_ATOM})*@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\\.)+(?:[a-zA-Z]{2,63}|xn--[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,57}[a-zA-Z0-9])?)$`,
);
const FORBIDDEN_OPT_OUT_PATTERN = /^KVITBIT_(?:PREVIEW_)?DISABLE_/;
const KEY_BYTES = 32;

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
export const encodeJsonString = Fn.flow(encodeJsonValue, Result.getOrThrow);

export const trimOptional = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined;
  const trimmed = Str.trim(raw);
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseIpv6Side = (side: string, allowIpv4Tail: boolean): Array<number> | undefined => {
  if (side === "") return [];
  const parts = Str.split(side, ":");
  const words: Array<number> = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (Str.includes(".")(part)) {
      if (!allowIpv4Tail || i !== parts.length - 1 || !IPV4_ADDR_PATTERN.test(part)) {
        return undefined;
      }
      const octets = Arr.map(Str.split(part, "."), (o) => Number.parseInt(o, 10));
      words.push(((octets[0] ?? 0) << 8) | (octets[1] ?? 0));
      words.push(((octets[2] ?? 0) << 8) | (octets[3] ?? 0));
    } else {
      if (!IPV6_HEXTET_PATTERN.test(part)) return undefined;
      words.push(Number.parseInt(part, 16));
    }
  }
  return words;
};

const parseIpv6Words = (raw: string): ReadonlyArray<number> | undefined => {
  const withoutZone = Str.split(raw, "%")[0] ?? raw;
  if (!Str.includes(":")(withoutZone)) return undefined;
  const halves = Str.split(withoutZone, "::");
  if (halves.length > 2) return undefined;
  if (halves.length === 1) {
    const words = parseIpv6Side(halves[0] ?? "", true);
    return words !== undefined && words.length === 8 ? words : undefined;
  }
  const left = parseIpv6Side(halves[0] ?? "", false);
  const right = parseIpv6Side(halves[1] ?? "", true);
  if (left === undefined || right === undefined) return undefined;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return undefined;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
};

const isZeroPrefix = (words: ReadonlyArray<number>, count: number): boolean => {
  for (let i = 0; i < count; i++) {
    if ((words[i] ?? 0) !== 0) return false;
  }
  return true;
};

const isLoopbackOrUnspecifiedIpv6 = (words: ReadonlyArray<number>): boolean => {
  const w4 = words[4] ?? 0;
  const w5 = words[5] ?? 0;
  const w6 = words[6] ?? 0;
  const w7 = words[7] ?? 0;
  if (isZeroPrefix(words, 7)) return w7 === 0 || w7 === 1;
  if (!isZeroPrefix(words, 4)) return false;
  const embedded = w6 >> 8 === 127 || (w6 === 0 && w7 === 0);
  const ipv4Prefix = (w4 === 0 && (w5 === 0 || w5 === 0xffff)) || (w4 === 0xffff && w5 === 0);
  return ipv4Prefix && embedded;
};

/** Returns true if `hostname` points to localhost, loopback, or an unspecified bind address. */
export const isLocalhostHostname = (hostname: string): boolean => {
  const normalized = Str.replace(
    trailingDotsPattern,
    "",
  )(Str.toLowerCase(Str.trim(Str.replace(/^\[|\]$/g, "")(hostname))));
  if (
    normalized === "localhost" ||
    Str.endsWith(".localhost")(normalized) ||
    normalized === "localhost.localdomain" ||
    normalized === "0.0.0.0" ||
    IPV4_LOOPBACK_PATTERN.test(normalized)
  ) {
    return true;
  }
  const ipv6Words = parseIpv6Words(normalized);
  return ipv6Words !== undefined && isLoopbackOrUnspecifiedIpv6(ipv6Words);
};

export const isValidDomain = (domain: string): boolean => {
  const normalized = Str.toLowerCase(Str.trim(domain));
  if (!DOMAIN_PATTERN.test(normalized) || normalized.length > 253) {
    return false;
  }
  const labels: ReadonlyArray<string> = Str.split(normalized, ".");
  if (Arr.some(labels, (label) => label.length > 63)) {
    return false;
  }
  return !digitsOnlyPattern.test(labels[labels.length - 1] ?? "");
};

export type OriginUrlResult =
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly reason: string };

const validateOriginUrlImpl = (
  raw: string | undefined,
  options: { readonly requireHttpsNonLocalhost: boolean },
): OriginUrlResult => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined) return { ok: false, reason: "must be explicitly set" };
  const parsed = URL.parse(trimmed);
  if (parsed === null) return { ok: false, reason: `invalid URL '${trimmed}'` };
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: `must use http or https protocol (got '${parsed.protocol}')` };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "must not contain credentials" };
  }
  if (parsed.search !== "" || parsed.hash !== "" || !rootPathPattern.test(parsed.pathname)) {
    return {
      ok: false,
      reason: `must be an origin without path, query, or fragment (got '${trimmed}')`,
    };
  }
  if (options.requireHttpsNonLocalhost) {
    if (parsed.protocol !== "https:") {
      return { ok: false, reason: `production origin must use https (got '${parsed.origin}')` };
    }
    if (isLocalhostHostname(parsed.hostname)) {
      return {
        ok: false,
        reason: `production origin must not point to localhost or loopback (got '${parsed.origin}')`,
      };
    }
  }
  return { ok: true, origin: parsed.origin };
};

export const validateOriginUrl: {
  (options: {
    readonly requireHttpsNonLocalhost: boolean;
  }): (raw: string | undefined) => OriginUrlResult;
  (
    raw: string | undefined,
    options: { readonly requireHttpsNonLocalhost: boolean },
  ): OriginUrlResult;
} = Fn.dual(2, validateOriginUrlImpl);

/** Validates an explicit `EMAIL_FROM` value (`user@domain.tld` or `Name <user@domain.tld>`). */
export const isValidEmailFrom = (raw: string | undefined): boolean => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined || crlfPattern.test(trimmed)) return false;
  const bracketMatch = bracketMatchPattern.exec(trimmed);
  const address = Str.trim(bracketMatch?.[1] ?? trimmed);
  if (address.length > 254) return false;
  const atIndex = Option.getOrElse(Str.indexOf("@")(address), () => -1);
  if (atIndex <= 0 || atIndex > 64) return false;
  const domain = Str.slice(atIndex + 1)(address);
  if (domain.length > 253) return false;
  const labels = Str.split(domain, ".");
  if (labels.length < 2 || Arr.some(labels, (label) => label.length === 0 || label.length > 63)) {
    return false;
  }
  return EMAIL_ADDR_PATTERN.test(address);
};

/** Validates an `smtp://` or `smtps://` transport URL. */
export const isValidSmtpUrl = (raw: string | undefined): boolean => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined) return false;
  const url = URL.parse(trimmed);
  if (url === null || (url.protocol !== "smtp:" && url.protocol !== "smtps:")) return false;
  if (Str.trim(url.hostname).length === 0) return false;
  if (url.port !== "") {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
};

/** Returns true when `value` is a direct (non-Neon-pooler) `postgres://` or `postgresql://` URL. */
export const isDirectPostgresUrl = (value: string | undefined): boolean => {
  const direct = URL.parse(trimOptional(value) ?? "");
  return (
    direct !== null &&
    direct.hostname !== "" &&
    (direct.protocol === "postgres:" || direct.protocol === "postgresql:") &&
    !Str.includes("-pooler.")(direct.hostname)
  );
};

export type OptionalBooleanResult =
  | { readonly ok: true; readonly value: boolean }
  | { readonly ok: false; readonly reason: string };

const parseOptionalBooleanImpl = (
  raw: string | undefined,
  defaultValue: boolean,
): OptionalBooleanResult => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined) return { ok: true, value: defaultValue };
  const normalized = Str.toLowerCase(trimmed);
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return { ok: true, value: true };
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return { ok: true, value: false };
  }
  return {
    ok: false,
    reason: `expected boolean ('true'/'1'/'yes'/'on' or 'false'/'0'/'no'/'off'), got '${raw ?? ""}'`,
  };
};

export const parseOptionalBoolean: {
  (defaultValue: boolean): (raw: string | undefined) => OptionalBooleanResult;
  (raw: string | undefined, defaultValue: boolean): OptionalBooleanResult;
} = Fn.dual(2, parseOptionalBooleanImpl);

export const parseCsvDomainList = (raw: string | undefined): ReadonlyArray<string> => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined) return [];
  return Arr.filter(
    Arr.map(Str.split(trimmed, ","), (part) => Str.toLowerCase(Str.trim(part))),
    (part) => part.length > 0,
  );
};

export const isForbiddenOptOutPrefixKey = (key: string): boolean =>
  FORBIDDEN_OPT_OUT_PATTERN.test(key);

export const isForbiddenOptOutKey = (key: string): boolean =>
  isForbiddenOptOutPrefixKey(key) || Arr.some(FORBIDDEN_OPT_OUT_ENV_VARS, (flag) => flag === key);

/** Finds any forbidden opt-out flag in `env`, preferring non-empty values over empty keys. */
export const findForbiddenOptOutFlag = (
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  for (const [key, value] of EffectRecord.toEntries(env)) {
    if (isForbiddenOptOutKey(key) && trimOptional(value) !== undefined) return key;
  }
  for (const [key, value] of EffectRecord.toEntries(env)) {
    if (isForbiddenOptOutKey(key) && value !== undefined) return key;
  }
  return undefined;
};

/** Validates that `raw` decodes to a 32-byte AES-256 base64 key. */
export const isValidBase64Key32 = (raw: string): boolean =>
  Base64.decode(Str.trim(raw)).pipe(
    Result.getSuccess,
    Option.map((bytes) => bytes.byteLength === KEY_BYTES),
    Option.getOrElse(() => false),
  );

export const base64UrlByteLength = (raw: string): number =>
  Result.match(Base64Url.decode(raw), { onFailure: () => -1, onSuccess: (b) => b.byteLength });

export const FcmServiceAccountSchema = Schema.Struct({
  project_id: Schema.optional(Schema.String),
  client_email: Schema.String,
  private_key: Schema.String,
  token_uri: Schema.optional(Schema.String),
});
export type FcmServiceAccount = typeof FcmServiceAccountSchema.Type;

const decodeFcmServiceAccount = Schema.decodeUnknownOption(
  Schema.fromJsonString(FcmServiceAccountSchema),
);

/** Parses `KVITBIT_FCM_SERVICE_ACCOUNT_JSON`; `None` when JSON or required fields are invalid. */
export const parseFcmServiceAccount = (json: string): Option.Option<FcmServiceAccount> =>
  decodeFcmServiceAccount(json);
