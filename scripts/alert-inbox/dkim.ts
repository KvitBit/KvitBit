/**
 * RFC 6376 / RFC 8301 / RFC 8463 cryptographic DKIM verifier for programmatic alert ingestion.
 *
 * Delegates canonicalization, tag parsing, body hashing, key validation, and signature
 * verification to `@kvitbit/alchemy/mail-auth`, adding alert-inbox domain allowlist checks,
 * single-From alignment, and verified header extraction.
 */

import { resolveTxt } from "node:dns/promises";
import {
  buildDkimSigningInput,
  type DkimAlgorithm,
  normalizeDomain,
  type ParsedDkimSignature,
  parseDkimSignatureField,
  parseRawHeaderFields,
  type RawHeaderField,
  splitRawMessage,
  verifyDkimBodyHash,
  verifyDkimSignatureAgainstTxtRecords,
} from "@kvitbit/alchemy/mail-auth";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  decodeRfc2047,
  extractAddress,
  trimAsciiWsp,
} from "../../infra/alchemy/src/mail-forwarder/mime";

export {
  canonicalizeBody,
  canonicalizeHeaderField,
  parseTagList,
} from "@kvitbit/alchemy/mail-auth";

const enotfoundEnodataNxdomainPattern = /\b(?:ENOTFOUND|ENODATA|NXDOMAIN)\b/i;

export interface DnsTxtResolverService {
  readonly resolveTxt: (hostname: string) => Effect.Effect<ReadonlyArray<string>, DnsLookupError>;
}

export class DnsLookupError extends Schema.TaggedError<
  DnsLookupError,
  { readonly brand: unique symbol }
>()("DnsLookupError", {
  hostname: Schema.String,
  reason: Schema.String,
}) {}

export class DnsTxtResolver extends Context.Service<DnsTxtResolver, DnsTxtResolverService>()(
  "kvitbit/scripts/alert-inbox/dkim/DnsTxtResolver",
) {}

export const DnsTxtResolverLive: Layer.Layer<DnsTxtResolver> = Layer.succeed(DnsTxtResolver, {
  resolveTxt: Effect.fn("DnsTxtResolver.resolveTxt")((hostname) =>
    Effect.tryPromise({
      try: () => resolveTxt(hostname),
      catch: (error) =>
        DnsLookupError.make({
          hostname,
          reason: error instanceof Error ? error.message : String(error),
        }),
    }).pipe(Effect.map(Arr.map((chunks) => Arr.join(chunks, "")))),
  ),
});

export interface DkimVerified {
  readonly _tag: "DkimVerified";
  readonly signingDomain: string;
  readonly selector: string;
  readonly algorithm: DkimAlgorithm;
  readonly fromHeader: string;
  readonly fromAddress: string;
  readonly fromDomain: string;
  readonly matchedAllowedDomain: string;
  readonly signedSubject: string | undefined;
  readonly signedDate: string | undefined;
  readonly signedMessageId: string | undefined;
  readonly signedContentType: string | undefined;
  readonly signedContentDisposition: string | undefined;
  readonly signedContentTransferEncoding: string | undefined;
  readonly signedGithubReason?: string | undefined;
  readonly verifiedBodyBytes: Uint8Array;
}

interface DkimRejected {
  readonly _tag: "DkimRejected";
  readonly reason: string;
}

interface DkimTransientError {
  readonly _tag: "DkimTransientError";
  readonly reason: string;
}

export type DkimVerificationResult = DkimVerified | DkimRejected | DkimTransientError;

interface VerifiedFromContext {
  readonly fromHeaderDecoded: string;
  readonly fromAddress: string;
  readonly fromDomain: string;
}

const matchesAllowedDomain = (
  domain: string,
  allowedDomains: ReadonlyArray<string>,
): string | undefined => {
  const normalized = normalizeDomain(domain);
  if (normalized.length === 0) return undefined;
  for (const rawAllowed of allowedDomains) {
    const allowed = normalizeDomain(rawAllowed);
    if (allowed.length === 0) continue;
    if (normalized === allowed || Str.endsWith(`.${allowed}`)(normalized)) {
      return allowed;
    }
  }
  return undefined;
};

const unfoldHeaderValueUtf8 = (rawValueLatin1: string): string =>
  trimAsciiWsp(
    Str.replace(/\r\n([ \t])/g, "$1")(Buffer.from(rawValueLatin1, "latin1").toString("utf8")),
  );

const parseVerifiedFrom = (
  fields: ReadonlyArray<RawHeaderField>,
): VerifiedFromContext | DkimRejected => {
  // Reject duplicate or missing From headers to prevent RFC 6376 header-shadowing attacks.
  const fromHeaders = Arr.filter(fields, (f) => f.nameLower === "from");
  if (fromHeaders.length !== 1) {
    return {
      _tag: "DkimRejected",
      reason:
        fromHeaders.length === 0
          ? "Missing From header"
          : `Ambiguous message with ${fromHeaders.length} From headers`,
    };
  }
  const rawFromUnfolded = unfoldHeaderValueUtf8(fromHeaders[0]?.rawValue ?? "");
  const fromParsed = extractAddress(rawFromUnfolded);
  if (fromParsed.address === undefined || fromParsed.address === "") {
    return { _tag: "DkimRejected", reason: "Invalid From address" };
  }
  const atIdx = Option.getOrElse(Str.lastIndexOf("@")(fromParsed.address), () => -1);
  return {
    fromHeaderDecoded: trimAsciiWsp(decodeRfc2047(rawFromUnfolded)),
    fromAddress: fromParsed.address,
    fromDomain: normalizeDomain(Str.slice(atIdx + 1)(fromParsed.address)),
  };
};

const firstHeaderValue = (
  selectedFields: ReadonlyArray<RawHeaderField>,
  nameLower: string,
): string | undefined => {
  const match = Arr.findFirst(selectedFields, (field) => field.nameLower === nameLower);
  return Option.isSome(match) ? unfoldHeaderValueUtf8(match.value.rawValue) : undefined;
};

const buildDkimVerifiedResult = (
  sig: ParsedDkimSignature,
  from: VerifiedFromContext,
  matchedAllowedDomain: string,
  selectedFields: ReadonlyArray<RawHeaderField>,
  bodyBytes: Buffer,
): DkimVerified => {
  const rawSubject = firstHeaderValue(selectedFields, "subject");
  const rawDate = firstHeaderValue(selectedFields, "date");
  const rawMessageId = firstHeaderValue(selectedFields, "message-id");
  const rawContentType = firstHeaderValue(selectedFields, "content-type");
  const rawContentDisposition = firstHeaderValue(selectedFields, "content-disposition");
  const rawTransferEncoding = firstHeaderValue(selectedFields, "content-transfer-encoding");
  const rawGithubReason = firstHeaderValue(selectedFields, "x-github-reason");
  return {
    _tag: "DkimVerified",
    signingDomain: sig.domain,
    selector: sig.selector,
    algorithm: sig.algorithm,
    fromHeader: from.fromHeaderDecoded,
    fromAddress: from.fromAddress,
    fromDomain: from.fromDomain,
    matchedAllowedDomain,
    signedSubject: rawSubject !== undefined ? trimAsciiWsp(decodeRfc2047(rawSubject)) : undefined,
    signedDate: rawDate !== undefined ? trimAsciiWsp(rawDate) : undefined,
    signedMessageId: rawMessageId !== undefined ? trimAsciiWsp(rawMessageId) : undefined,
    signedContentType: rawContentType !== undefined ? trimAsciiWsp(rawContentType) : undefined,
    signedContentDisposition:
      rawContentDisposition !== undefined ? trimAsciiWsp(rawContentDisposition) : undefined,
    signedContentTransferEncoding:
      rawTransferEncoding !== undefined ? trimAsciiWsp(rawTransferEncoding) : undefined,
    signedGithubReason:
      rawGithubReason !== undefined ? Str.toLowerCase(trimAsciiWsp(rawGithubReason)) : undefined,
    verifiedBodyBytes: Uint8Array.from(bodyBytes),
  };
};

type CandidateAttempt =
  | { readonly kind: "verified"; readonly result: DkimVerified }
  | { readonly kind: "rejected"; readonly reasons: ReadonlyArray<string> }
  | { readonly kind: "transient"; readonly reason: string };

const checkAllowlistAlignment = (
  sig: ParsedDkimSignature,
  fromDomain: string,
  allowedDomains: ReadonlyArray<string>,
):
  | { readonly ok: true; readonly matchedAllowed: string }
  | { readonly ok: false; readonly reason: string } => {
  const matchedAllowed = matchesAllowedDomain(sig.domain, allowedDomains);
  if (matchedAllowed === undefined || matchedAllowed === "") {
    return { ok: false, reason: `Signing domain '${sig.domain}' is not in allowlist` };
  }
  if (fromDomain !== matchedAllowed && !Str.endsWith(`.${matchedAllowed}`)(fromDomain)) {
    return {
      ok: false,
      reason: `From domain '${fromDomain}' does not align with allowed domain '${matchedAllowed}'`,
    };
  }
  return { ok: true, matchedAllowed };
};

const verifyAlertSignatureCandidate = Effect.fn(function* (params: {
  readonly resolver: DnsTxtResolverService;
  readonly fields: ReadonlyArray<RawHeaderField>;
  readonly bodyBytes: Buffer;
  readonly dkimField: RawHeaderField;
  readonly from: VerifiedFromContext;
  readonly allowedDomains: ReadonlyArray<string>;
  readonly nowSec: number;
}): Effect.fn.Return<CandidateAttempt> {
  const parsed = parseDkimSignatureField({ field: params.dkimField, nowSec: params.nowSec });
  if (!parsed.ok) return { kind: "rejected", reasons: [parsed.detail] };
  const { sig } = parsed;

  const alignment = checkAllowlistAlignment(sig, params.from.fromDomain, params.allowedDomains);
  if (!alignment.ok) return { kind: "rejected", reasons: [alignment.reason] };

  if (
    !verifyDkimBodyHash({
      bodyBytes: params.bodyBytes,
      bodyCanon: sig.bodyCanon,
      expectedBh: sig.bodyHash,
    })
  ) {
    return { kind: "rejected", reasons: [`Body hash mismatch for d=${sig.domain}`] };
  }

  const built = buildDkimSigningInput({
    fields: params.fields,
    sigField: params.dkimField,
    signedHeaders: sig.signedHeaders,
    headerCanon: sig.headerCanon,
  });
  if (built === undefined) {
    return { kind: "rejected", reasons: ["Unable to strip b= from DKIM-Signature header"] };
  }

  const dnsHost = `${sig.selector}._domainkey.${sig.domain}`;
  const txtResult = yield* Effect.result(params.resolver.resolveTxt(dnsHost));
  if (txtResult._tag === "Failure") {
    const msg = `DNS lookup failed for ${dnsHost}: ${txtResult.failure.reason}`;
    return enotfoundEnodataNxdomainPattern.test(txtResult.failure.reason)
      ? { kind: "rejected", reasons: [msg] }
      : { kind: "transient", reason: msg };
  }

  const keyOutcome = yield* verifyDkimSignatureAgainstTxtRecords({
    algorithm: sig.algorithm,
    signingDomain: sig.domain,
    identityDomain: sig.identityDomain,
    dnsHost,
    signingInput: built.signingInput,
    signature: sig.signature,
    txtRecords: txtResult.success,
    rejectTestingKey: false,
  });
  if (!keyOutcome.ok) return { kind: "rejected", reasons: keyOutcome.reasons };

  return {
    kind: "verified",
    result: buildDkimVerifiedResult(
      sig,
      params.from,
      alignment.matchedAllowed,
      built.selectedFields,
      params.bodyBytes,
    ),
  };
});

const verifyAlertDkimImpl = (
  rawBytes: Uint8Array,
  allowedDomains: ReadonlyArray<string>,
): Effect.Effect<DkimVerificationResult, never, DnsTxtResolver> =>
  Effect.gen(function* () {
    const resolver = yield* DnsTxtResolver;
    const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const { headerRaw, bodyBytes } = splitRawMessage(rawBytes);
    const fields = parseRawHeaderFields(headerRaw);

    const from = parseVerifiedFrom(fields);
    if ("_tag" in from) return from;

    const dkimHeaders = Arr.filter(fields, (f) => f.nameLower === "dkim-signature");
    if (dkimHeaders.length === 0) {
      return { _tag: "DkimRejected", reason: "No DKIM-Signature header present" };
    }

    const failureReasons: Array<string> = [];
    const transientReasons: Array<string> = [];

    for (const dkimField of dkimHeaders) {
      const attempt = yield* verifyAlertSignatureCandidate({
        resolver,
        fields,
        bodyBytes,
        dkimField,
        from,
        allowedDomains,
        nowSec,
      });
      if (attempt.kind === "verified") return attempt.result;
      if (attempt.kind === "transient") {
        transientReasons.push(attempt.reason);
      } else {
        failureReasons.push(...attempt.reasons);
      }
    }

    if (transientReasons.length > 0) {
      return { _tag: "DkimTransientError", reason: Arr.join(transientReasons, "; ") };
    }
    return {
      _tag: "DkimRejected",
      reason: Arr.join(failureReasons, "; ") || "No valid allowlisted DKIM signature found",
    };
  });

export const verifyAlertDkim: {
  (
    allowedDomains: ReadonlyArray<string>,
  ): (rawBytes: Uint8Array) => Effect.Effect<DkimVerificationResult, never, DnsTxtResolver>;
  (
    rawBytes: Uint8Array,
    allowedDomains: ReadonlyArray<string>,
  ): Effect.Effect<DkimVerificationResult, never, DnsTxtResolver>;
} = Fn.dual(2, verifyAlertDkimImpl);
