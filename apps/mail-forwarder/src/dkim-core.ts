/**
 * Shared RFC 6376 / RFC 8301 / RFC 8463 DKIM canonicalization, tag parsing,
 * key validation, and cryptographic signature verification engine.
 *
 * Used by both `apps/mail-forwarder/src/auth.ts` (inbound SMTP relay)
 * and `scripts/alert-inbox/dkim.ts` (programmatic alert inbox ingestion), each
 * projecting the shared verification outcome into its own domain result shape.
 */

// @effect-diagnostics-next-line nodeBuiltinImport:off -- DKIM verification requires synchronous node:crypto RSA/Ed25519/SHA-256.
import * as nodeCrypto from "node:crypto";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";

const { createHash, createPublicKey, timingSafeEqual, verify: verifyCryptoSignature } = nodeCrypto;
type KeyObject = nodeCrypto.KeyObject;

export type DkimAlgorithm = "rsa-sha256" | "ed25519-sha256";
export type DkimCanonMode = "simple" | "relaxed";

export interface RawHeaderField {
  readonly raw: string;
  readonly name: string;
  readonly nameLower: string;
  readonly rawValue: string;
}

export interface ParsedDkimSignature {
  readonly algorithm: DkimAlgorithm;
  readonly domain: string;
  readonly selector: string;
  readonly identityDomain: string;
  readonly headerCanon: DkimCanonMode;
  readonly bodyCanon: DkimCanonMode;
  readonly signedHeaders: ReadonlyArray<string>;
  readonly bodyHash: Buffer;
  readonly signature: Buffer;
}

export type DkimSigParseFailureCode =
  | "malformed_tag_list"
  | "unsupported_version"
  | "body_length_tag_rejected"
  | "rsa_sha1_rejected"
  | "unsupported_algorithm"
  | "missing_required_tag"
  | "invalid_identity"
  | "invalid_expiration"
  | "signature_expired"
  | "invalid_timestamp"
  | "timestamp_after_expiration"
  | "invalid_canonicalization"
  | "missing_from_in_h";

export interface DkimSigParseFailure {
  readonly ok: false;
  readonly code: DkimSigParseFailureCode;
  readonly status: "fail" | "permerror";
  readonly domain: string;
  readonly selector: string;
  readonly detail: string;
}

export type DkimSigParseOutcome =
  | { readonly ok: true; readonly sig: ParsedDkimSignature }
  | DkimSigParseFailure;

export type DkimKeyFailureCode =
  | "malformed_key_record"
  | "invalid_key_version"
  | "key_type_mismatch"
  | "service_type_mismatch"
  | "hash_algorithm_mismatch"
  | "testing_key_rejected"
  | "strict_identity_mismatch"
  | "revoked_key"
  | "weak_rsa_key"
  | "invalid_public_key"
  | "signature_mismatch";

export type DkimKeyVerifyOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: DkimKeyFailureCode;
      readonly status: "fail" | "permerror";
      readonly reasons: ReadonlyArray<string>;
    };

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MIN_RSA_MODULUS_BITS = 1024;
// RFC 6376 §3.2: tag-name = ALPHA *ALNUMPUNC ; ALNUMPUNC = ALPHA / DIGIT / "_"
const RFC6376_TAG_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const trailingDotPattern = /\.$/;
const digitsOnlyPattern = /^\d+$/;
const bTagPattern = /(^|;)([\r\n \t]*b[\r\n \t]*=)([^;]*)/;

export const normalizeDomain = (raw: string): string =>
  Str.replace(trailingDotPattern, "")(Str.toLowerCase(Str.trim(raw)));

export const stripFws = (value: string): string => Str.replace(/[\r\n \t]+/g, "")(value);

/**
 * Bun's `node:dns/promises` `resolveTxt` splits multi-chunk TXT RRs into separate outer array
 * entries instead of chunks within one entry; include their concatenation as a fallback candidate
 * so 2048-bit+ RSA DKIM keys verify under Bun as well as Node.
 */
export const expandTxtCandidates = (records: ReadonlyArray<string>): ReadonlyArray<string> =>
  records.length > 1 ? [...records, Arr.join(records, "")] : records;

export const splitRawMessage = (
  raw: Uint8Array,
): { readonly headerRaw: string; readonly bodyBytes: Buffer; readonly headerEnd: number } => {
  const buf = Buffer.from(raw);
  const crlfIdx = buf.indexOf("\r\n\r\n");
  const lfIdx = buf.indexOf("\n\n");
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
    return {
      headerRaw: buf.subarray(0, crlfIdx).toString("latin1"),
      bodyBytes: buf.subarray(crlfIdx + 4),
      headerEnd: crlfIdx,
    };
  }
  if (lfIdx !== -1) {
    return {
      headerRaw: buf.subarray(0, lfIdx).toString("latin1"),
      bodyBytes: buf.subarray(lfIdx + 2),
      headerEnd: lfIdx,
    };
  }
  return {
    headerRaw: buf.toString("latin1"),
    bodyBytes: Buffer.alloc(0),
    headerEnd: buf.length,
  };
};

export const parseRawHeaderFields = (headerRaw: string): ReadonlyArray<RawHeaderField> => {
  if (headerRaw.length === 0) return [];
  const normalized = Str.replace(/\r?\n/g, "\r\n")(headerRaw);
  const lines = Str.split(normalized, "\r\n");
  const fields: Array<RawHeaderField> = [];
  let current = "";

  const flush = () => {
    if (current.length === 0) return;
    const colon = Option.getOrElse(Str.indexOf(":")(current), () => -1);
    if (colon > 0) {
      const name = Str.slice(0, colon)(current);
      fields.push({
        raw: current,
        name,
        nameLower: Str.toLowerCase(Str.trim(name)),
        rawValue: Str.slice(colon + 1)(current),
      });
    }
    current = "";
  };

  for (const line of lines) {
    if ((Str.startsWith(" ")(line) || Str.startsWith("\t")(line)) && current.length > 0) {
      current += `\r\n${line}`;
    } else {
      flush();
      current = line;
    }
  }
  flush();
  return fields;
};

/**
 * Parses an RFC 6376 §3.2 tag=value list, preserving case-sensitive tag names,
 * validating tag-name grammar (`ALPHA *(ALPHA / DIGIT / "_")`), and rejecting
 * exact duplicate tag names and malformed entries.
 */
export const parseTagList = (raw: string): Map<string, string> | undefined => {
  const tags = new Map<string, string>();
  const parts = Str.split(raw, ";");
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    const trimmed = Str.trim(part);
    if (trimmed.length === 0) {
      // A single trailing semicolon is permitted per RFC 6376 §3.2; empty interior entries are invalid.
      if (i === parts.length - 1) continue;
      return undefined;
    }
    const eq = Option.getOrElse(Str.indexOf("=")(trimmed), () => -1);
    if (eq <= 0) return undefined;
    const key = Str.trim(Str.slice(0, eq)(trimmed));
    const value = Str.trim(Str.slice(eq + 1)(trimmed));
    if (!RFC6376_TAG_NAME.test(key) || tags.has(key)) {
      return undefined;
    }
    tags.set(key, value);
  }
  return tags;
};

const canonicalizeBodyImpl = (bodyBytes: Uint8Array, mode: DkimCanonMode): Buffer => {
  const rawStr = Str.replace(/\r?\n/g, "\r\n")(Buffer.from(bodyBytes).toString("latin1"));
  if (mode === "simple") {
    let end = rawStr.length;
    while (
      end >= 2 &&
      Option.getOrElse(Str.charCodeAt(rawStr, end - 2), () => Number.NaN) === 13 &&
      Option.getOrElse(Str.charCodeAt(rawStr, end - 1), () => Number.NaN) === 10
    ) {
      end -= 2;
    }
    if (end === 0) return Buffer.from("\r\n", "latin1");
    return Buffer.from(`${Str.slice(0, end)(rawStr)}\r\n`, "latin1");
  }

  const lines = Str.split(rawStr, "\r\n");
  const canonicalLines = Arr.map(lines, (line) =>
    Str.replace(/[ \t]+/g, " ")(Str.replace(/[ \t]+$/g, "")(line)),
  );
  while (canonicalLines.length > 0 && canonicalLines.at(-1) === "") {
    canonicalLines.pop();
  }
  if (canonicalLines.length === 0) return Buffer.alloc(0);
  return Buffer.from(`${Arr.join(canonicalLines, "\r\n")}\r\n`, "latin1");
};

export const canonicalizeBody: {
  (mode: DkimCanonMode): (bodyBytes: Uint8Array) => Buffer;
  (bodyBytes: Uint8Array, mode: DkimCanonMode): Buffer;
} = Fn.dual(2, canonicalizeBodyImpl);

const canonicalizeHeaderFieldImpl = (field: RawHeaderField, mode: DkimCanonMode): string => {
  if (mode === "simple") return field.raw;
  const name = Str.toLowerCase(Str.trim(field.name));
  const value = Str.replace(
    /^[ \t]+|[ \t]+$/g,
    "",
  )(Str.replace(/[ \t]+/g, " ")(Str.replace(/\r\n[ \t]+/g, " ")(field.rawValue)));
  return `${name}:${value}`;
};

export const canonicalizeHeaderField: {
  (mode: DkimCanonMode): (field: RawHeaderField) => string;
  (field: RawHeaderField, mode: DkimCanonMode): string;
} = Fn.dual(2, canonicalizeHeaderFieldImpl);

export const emptyDkimSignatureBTag = (rawHeader: string): string | undefined => {
  const colon = Option.getOrElse(Str.indexOf(":")(rawHeader), () => -1);
  if (colon <= 0) return undefined;
  const namePart = Str.slice(0, colon + 1)(rawHeader);
  const valuePart = Str.slice(colon + 1)(rawHeader);
  // Tag names are case-sensitive per RFC 6376 §3.2.
  if (!bTagPattern.test(valuePart)) return undefined;
  return namePart + Str.replace(bTagPattern, "$1$2")(valuePart);
};

export const parseCanonicalization = (
  raw: string | undefined,
): { readonly header: DkimCanonMode; readonly body: DkimCanonMode } | undefined => {
  const value = Str.toLowerCase(Str.trim(raw ?? "simple/simple"));
  const parts = Str.split(value, "/");
  if (parts.length > 2) return undefined;
  const headerRaw = parts[0] ?? "simple";
  const bodyRaw = parts[1] ?? "simple";
  if (
    (headerRaw !== "simple" && headerRaw !== "relaxed") ||
    (bodyRaw !== "simple" && bodyRaw !== "relaxed")
  ) {
    return undefined;
  }
  return { header: headerRaw, body: bodyRaw };
};

const parseIdentityDomain = (
  rawI: string | undefined,
  signingDomain: string,
): string | undefined => {
  if (rawI === undefined) return signingDomain;
  const cleaned = stripFws(rawI);
  const atIdx = Option.getOrElse(Str.lastIndexOf("@")(cleaned), () => -1);
  if (atIdx === -1 || atIdx === cleaned.length - 1) return undefined;
  const iDomain = normalizeDomain(Str.slice(atIdx + 1)(cleaned));
  if (iDomain !== signingDomain && !Str.endsWith(`.${signingDomain}`)(iDomain)) {
    return undefined;
  }
  return iDomain;
};

const failSig = (
  domain: string,
  selector: string,
  status: "fail" | "permerror",
  code: DkimSigParseFailureCode,
  detail: string,
): DkimSigParseFailure => ({ ok: false, domain, selector, status, code, detail });

const checkTimestamps = (
  tags: ReadonlyMap<string, string>,
  nowSec: number,
  domain: string,
  selector: string,
): DkimSigParseFailure | undefined => {
  const xRaw = tags.get("x");
  let expiresAt: number | undefined;
  if (xRaw !== undefined) {
    const xClean = stripFws(xRaw);
    if (!digitsOnlyPattern.test(xClean)) {
      return failSig(
        domain,
        selector,
        "permerror",
        "invalid_expiration",
        "Invalid DKIM expiration tag (x=)",
      );
    }
    expiresAt = Number.parseInt(xClean, 10);
    if (nowSec > expiresAt) {
      return failSig(domain, selector, "fail", "signature_expired", "DKIM signature expired");
    }
  }
  const tRaw = tags.get("t");
  if (tRaw !== undefined) {
    const tClean = stripFws(tRaw);
    if (!digitsOnlyPattern.test(tClean)) {
      return failSig(
        domain,
        selector,
        "permerror",
        "invalid_timestamp",
        "Invalid DKIM timestamp tag (t=)",
      );
    }
    if (expiresAt !== undefined && Number.parseInt(tClean, 10) >= expiresAt) {
      return failSig(
        domain,
        selector,
        "fail",
        "timestamp_after_expiration",
        "DKIM timestamp t= >= x=",
      );
    }
  }
  return undefined;
};

const validateAlgorithm = (
  rawAlg: string,
  domain: string,
  selector: string,
): DkimAlgorithm | DkimSigParseFailure => {
  const alg = Str.toLowerCase(stripFws(rawAlg));
  if (alg === "rsa-sha1") {
    return failSig(
      domain,
      selector,
      "fail",
      "rsa_sha1_rejected",
      "Unsupported DKIM algorithm 'rsa-sha1'",
    );
  }
  if (alg === "rsa-sha256") return "rsa-sha256";
  if (alg === "ed25519-sha256") return "ed25519-sha256";
  return failSig(
    domain,
    selector,
    "permerror",
    "unsupported_algorithm",
    `Unsupported DKIM algorithm '${alg || "missing"}'`,
  );
};

const parseSignatureEnvelope = (
  tags: ReadonlyMap<string, string>,
  domain: string,
  selector: string,
  nowSec: number,
):
  | { readonly ok: true; readonly algorithm: DkimAlgorithm; readonly identityDomain: string }
  | DkimSigParseFailure => {
  if (stripFws(tags.get("v") ?? "") !== "1") {
    return failSig(
      domain,
      selector,
      "permerror",
      "unsupported_version",
      "Unsupported DKIM version",
    );
  }
  if (tags.has("l")) {
    return failSig(
      domain,
      selector,
      "fail",
      "body_length_tag_rejected",
      "Rejected DKIM body-length tag (l=)",
    );
  }
  const algOrErr = validateAlgorithm(tags.get("a") ?? "", domain, selector);
  if (algOrErr !== "rsa-sha256" && algOrErr !== "ed25519-sha256") return algOrErr;
  if (domain === "" || selector === "") {
    return failSig(
      domain,
      selector,
      "permerror",
      "missing_required_tag",
      "DKIM-Signature missing required tag(s)",
    );
  }
  const identityDomain = parseIdentityDomain(tags.get("i"), domain);
  if (identityDomain === undefined || identityDomain === "") {
    return failSig(domain, selector, "fail", "invalid_identity", "Invalid DKIM identity tag (i=)");
  }
  const timeErr = checkTimestamps(tags, nowSec, domain, selector);
  if (timeErr !== undefined) return timeErr;
  return { ok: true, algorithm: algOrErr, identityDomain };
};

export const parseDkimSignatureField = (params: {
  readonly field: RawHeaderField;
  readonly nowSec: number;
  readonly lowercaseSelector?: boolean;
}): DkimSigParseOutcome => {
  const tags = parseTagList(params.field.rawValue);
  if (tags === undefined) {
    return failSig(
      "",
      "",
      "permerror",
      "malformed_tag_list",
      "Malformed DKIM-Signature tag list or duplicate tag",
    );
  }
  const domain = normalizeDomain(stripFws(tags.get("d") ?? ""));
  const rawSelector = stripFws(tags.get("s") ?? "");
  const selector = params.lowercaseSelector === true ? Str.toLowerCase(rawSelector) : rawSelector;
  const envelope = parseSignatureEnvelope(tags, domain, selector, params.nowSec);
  if (!envelope.ok) return envelope;
  return parseSignatureBody(tags, {
    domain,
    selector,
    algorithm: envelope.algorithm,
    identityDomain: envelope.identityDomain,
  });
};

function parseSignatureBody(
  tags: ReadonlyMap<string, string>,
  meta: {
    readonly domain: string;
    readonly selector: string;
    readonly algorithm: DkimAlgorithm;
    readonly identityDomain: string;
  },
): DkimSigParseOutcome {
  const signedHeadersRaw = tags.get("h") ?? "";
  const bhRaw = stripFws(tags.get("bh") ?? "");
  const bRaw = stripFws(tags.get("b") ?? "");
  if (signedHeadersRaw === "" || bhRaw === "" || bRaw === "") {
    return failSig(
      meta.domain,
      meta.selector,
      "permerror",
      "missing_required_tag",
      "DKIM-Signature missing required tag(s)",
    );
  }
  const canon = parseCanonicalization(tags.get("c"));
  if (canon === undefined) {
    return failSig(
      meta.domain,
      meta.selector,
      "permerror",
      "invalid_canonicalization",
      `Unsupported DKIM canonicalization '${tags.get("c") ?? ""}'`,
    );
  }
  const signedHeaders = parseSignedHeaderNames(signedHeadersRaw);
  if (!signedHeaders.includes("from")) {
    return failSig(
      meta.domain,
      meta.selector,
      "fail",
      "missing_from_in_h",
      "DKIM h= does not sign From header",
    );
  }
  return {
    ok: true,
    sig: {
      algorithm: meta.algorithm,
      domain: meta.domain,
      selector: meta.selector,
      identityDomain: meta.identityDomain,
      headerCanon: canon.header,
      bodyCanon: canon.body,
      signedHeaders,
      bodyHash: Buffer.from(bhRaw, "base64"),
      signature: Buffer.from(bRaw, "base64"),
    },
  };
}

function parseSignedHeaderNames(raw: string): ReadonlyArray<string> {
  return Arr.filter(
    Arr.map(Str.split(raw, ":"), (h) => Str.toLowerCase(Str.trim(h))),
    (h) => h.length > 0,
  );
}

export const verifyDkimBodyHash = (params: {
  readonly bodyBytes: Uint8Array;
  readonly bodyCanon: DkimCanonMode;
  readonly expectedBh: Buffer;
}): boolean => {
  const canonicalBody = canonicalizeBody(params.bodyBytes, params.bodyCanon);
  const computedBh = createHash("sha256").update(canonicalBody).digest();
  return (
    computedBh.length === params.expectedBh.length && timingSafeEqual(computedBh, params.expectedBh)
  );
};

export const buildDkimSigningInput = (params: {
  readonly fields: ReadonlyArray<RawHeaderField>;
  readonly sigField: RawHeaderField;
  readonly signedHeaders: ReadonlyArray<string>;
  readonly headerCanon: DkimCanonMode;
}):
  | { readonly signingInput: Buffer; readonly selectedFields: ReadonlyArray<RawHeaderField> }
  | undefined => {
  const usedIndices = new Set<number>();
  const signedLines: Array<string> = [];
  const selectedFields: Array<RawHeaderField> = [];
  for (const targetName of params.signedHeaders) {
    for (let idx = params.fields.length - 1; idx >= 0; idx -= 1) {
      if (usedIndices.has(idx)) continue;
      const candidate = params.fields[idx];
      if (candidate !== undefined && candidate.nameLower === targetName) {
        usedIndices.add(idx);
        signedLines.push(`${canonicalizeHeaderField(candidate, params.headerCanon)}\r\n`);
        selectedFields.push(candidate);
        break;
      }
    }
  }
  const strippedRaw = emptyDkimSignatureBTag(params.sigField.raw);
  if (strippedRaw === undefined || strippedRaw === "") return undefined;
  const colon = Option.getOrElse(Str.indexOf(":")(strippedRaw), () => -1);
  if (colon <= 0) return undefined;
  const strippedField: RawHeaderField = {
    raw: strippedRaw,
    name: Str.slice(0, colon)(strippedRaw),
    nameLower: "dkim-signature",
    rawValue: Str.slice(colon + 1)(strippedRaw),
  };
  // Per RFC 6376 §3.7, the DKIM-Signature header itself has NO trailing CRLF.
  const signingInput = Buffer.from(
    Arr.join(signedLines, "") + canonicalizeHeaderField(strippedField, params.headerCanon),
    "latin1",
  );
  return { signingInput, selectedFields };
};

type ParsedKeyResult =
  | { readonly ok: true; readonly key: KeyObject }
  | { readonly ok: false; readonly code: "weak_rsa_key" | "invalid_public_key" };

const parsePublicKey = Effect.fn(function* (algorithm: DkimAlgorithm, base64Key: string) {
  const keyBytes = Buffer.from(stripFws(base64Key), "base64");
  if (keyBytes.length === 0) {
    return { ok: false, code: "invalid_public_key" } satisfies ParsedKeyResult;
  }
  const keyOpt = yield* Effect.try({
    try: () =>
      algorithm === "ed25519-sha256" && keyBytes.length === 32
        ? createPublicKey({
            key: Buffer.concat([ED25519_SPKI_PREFIX, keyBytes]),
            format: "der",
            type: "spki",
          })
        : createPublicKey({ key: keyBytes, format: "der", type: "spki" }),
    catch: () => "invalid_public_key" as const,
  }).pipe(Effect.option);
  if (keyOpt._tag === "None") {
    return { ok: false, code: "invalid_public_key" } satisfies ParsedKeyResult;
  }
  const key = keyOpt.value;
  if (algorithm === "ed25519-sha256") {
    return key.asymmetricKeyType === "ed25519"
      ? ({ ok: true, key } satisfies ParsedKeyResult)
      : ({ ok: false, code: "invalid_public_key" } satisfies ParsedKeyResult);
  }
  if (key.asymmetricKeyType !== "rsa") {
    return { ok: false, code: "invalid_public_key" } satisfies ParsedKeyResult;
  }
  if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_MODULUS_BITS) {
    return { ok: false, code: "weak_rsa_key" } satisfies ParsedKeyResult;
  }
  return { ok: true, key } satisfies ParsedKeyResult;
});

type KeyTagCheck =
  | { readonly ok: true; readonly keyBase64: string }
  | {
      readonly ok: false;
      readonly code: DkimKeyFailureCode;
      readonly status: "fail" | "permerror";
      readonly reason?: string;
    };

const matchesKeyAlgorithm = (algorithm: DkimAlgorithm, keyType: string): boolean =>
  (algorithm === "rsa-sha256" && keyType === "rsa") ||
  (algorithm === "ed25519-sha256" && keyType === "ed25519");

const isEmailServiceAllowed = (rawServices: string | undefined): boolean => {
  const serviceTypes = Arr.filter(
    Arr.map(Str.split(rawServices ?? "*", ":"), (s) => Str.toLowerCase(Str.trim(s))),
    (s) => s.length > 0,
  );
  return serviceTypes.includes("*") || serviceTypes.includes("email");
};

const isSha256Allowed = (allowedHashes: string | undefined): boolean =>
  allowedHashes === undefined ||
  Arr.map(Str.split(allowedHashes, ":"), (h) => Str.toLowerCase(Str.trim(h))).includes("sha256");

const checkKeyFlags = (
  rawFlags: string | undefined,
  params: {
    readonly signingDomain: string;
    readonly identityDomain: string;
    readonly rejectTestingKey: boolean;
  },
): KeyTagCheck | undefined => {
  const keyFlags = Arr.map(Str.split(rawFlags ?? "", ":"), (flag) =>
    Str.toLowerCase(Str.trim(flag)),
  );
  if (params.rejectTestingKey && keyFlags.includes("y")) {
    return { ok: false, code: "testing_key_rejected", status: "fail" };
  }
  if (keyFlags.includes("s") && params.identityDomain !== params.signingDomain) {
    return {
      ok: false,
      code: "strict_identity_mismatch",
      status: "fail",
      reason: `Key t=s requires strict identity alignment (${params.identityDomain} != ${params.signingDomain})`,
    };
  }
  return undefined;
};

const validateKeyPolicyTags = (
  keyTags: ReadonlyMap<string, string>,
  params: {
    readonly algorithm: DkimAlgorithm;
    readonly signingDomain: string;
    readonly identityDomain: string;
    readonly dnsHost: string;
    readonly rejectTestingKey: boolean;
  },
): KeyTagCheck => {
  const keyType = Str.toLowerCase(Str.trim(keyTags.get("k") ?? "rsa"));
  if (!matchesKeyAlgorithm(params.algorithm, keyType)) {
    return { ok: false, code: "key_type_mismatch", status: "fail" };
  }
  if (!isEmailServiceAllowed(keyTags.get("s"))) {
    return {
      ok: false,
      code: "service_type_mismatch",
      status: "fail",
      reason: `DKIM key at ${params.dnsHost} is not permitted for email service`,
    };
  }
  if (!isSha256Allowed(keyTags.get("h"))) {
    return { ok: false, code: "hash_algorithm_mismatch", status: "fail" };
  }
  const flagError = checkKeyFlags(keyTags.get("t"), params);
  if (flagError !== undefined) return flagError;
  const keyBase64 = keyTags.get("p") ?? "";
  if (stripFws(keyBase64).length === 0) {
    return {
      ok: false,
      code: "revoked_key",
      status: "fail",
      reason: `DKIM key revoked at ${params.dnsHost}`,
    };
  }
  return { ok: true, keyBase64 };
};

const evaluateKeyCandidate = Effect.fn(function* (
  txt: string,
  params: {
    readonly algorithm: DkimAlgorithm;
    readonly signingDomain: string;
    readonly identityDomain: string;
    readonly dnsHost: string;
    readonly signingInput: Buffer;
    readonly signature: Buffer;
    readonly rejectTestingKey: boolean;
  },
): Effect.fn.Return<
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: DkimKeyFailureCode;
      readonly status: "fail" | "permerror";
      readonly reason?: string;
    }
> {
  const keyTags = parseTagList(txt);
  if (keyTags === undefined) {
    return {
      ok: false,
      code: "malformed_key_record",
      status: "permerror",
      reason: `Malformed DKIM DNS key record at ${params.dnsHost}`,
    };
  }
  const keyVersion = keyTags.get("v");
  if (keyVersion !== undefined) {
    // RFC 6376 §3.6.1: If `v=` is present in a DKIM key record, it MUST be the first tag
    // and MUST equal "DKIM1".
    const firstTagName = keyTags.keys().next().value;
    if (firstTagName !== "v" || keyVersion !== "DKIM1") {
      return {
        ok: false,
        code: "invalid_key_version",
        status: "permerror",
        reason: `Invalid DKIM key version tag at ${params.dnsHost}`,
      };
    }
  }
  if (!keyTags.has("p")) {
    return { ok: false, code: "malformed_key_record", status: "permerror" };
  }
  const checked = validateKeyPolicyTags(keyTags, params);
  if (!checked.ok) return checked;

  const parsedKey = yield* parsePublicKey(params.algorithm, checked.keyBase64);
  if (!parsedKey.ok) {
    return {
      ok: false,
      code: parsedKey.code,
      status: parsedKey.code === "weak_rsa_key" ? "fail" : "permerror",
      reason: `Invalid or too-weak DKIM public key at ${params.dnsHost}`,
    };
  }
  // RFC 8463 §3.3: Ed25519-SHA256 verifies the SHA-256 digest of the canonicalized signing input.
  const verified = yield* Effect.try({
    try: () =>
      params.algorithm === "ed25519-sha256"
        ? verifyCryptoSignature(
            null,
            createHash("sha256").update(params.signingInput).digest(),
            parsedKey.key,
            params.signature,
          )
        : verifyCryptoSignature("sha256", params.signingInput, parsedKey.key, params.signature),
    catch: () => false as const,
  }).pipe(Effect.orElseSucceed(() => false));
  return verified ? { ok: true } : { ok: false, code: "signature_mismatch", status: "fail" };
});

const isSyntaxKeyError = (code: DkimKeyFailureCode): boolean =>
  code === "malformed_key_record" || code === "invalid_key_version";

export const verifyDkimSignatureAgainstTxtRecords = Effect.fn(function* (params: {
  readonly algorithm: DkimAlgorithm;
  readonly signingDomain: string;
  readonly identityDomain: string;
  readonly dnsHost: string;
  readonly signingInput: Buffer;
  readonly signature: Buffer;
  readonly txtRecords: ReadonlyArray<string>;
  readonly rejectTestingKey?: boolean;
}): Effect.fn.Return<DkimKeyVerifyOutcome> {
  const reasons: Array<string> = [];
  let bestCode: DkimKeyFailureCode = "malformed_key_record";
  let bestStatus: "fail" | "permerror" = "permerror";
  const rejectTestingKey = params.rejectTestingKey === true;

  for (const txt of expandTxtCandidates(params.txtRecords)) {
    const outcome = yield* evaluateKeyCandidate(txt, { ...params, rejectTestingKey });
    if (outcome.ok) return { ok: true };
    if (isSyntaxKeyError(bestCode) || !isSyntaxKeyError(outcome.code)) {
      bestCode = outcome.code;
      bestStatus = outcome.status;
    }
    if (outcome.reason !== undefined) reasons.push(outcome.reason);
  }
  reasons.push(`Cryptographic signature verification failed for ${params.dnsHost}`);
  return { ok: false, code: bestCode, status: bestStatus, reasons };
});
