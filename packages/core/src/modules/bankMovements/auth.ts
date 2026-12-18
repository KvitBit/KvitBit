/**
 * Inbound bank email SPF/DKIM authentication policy (ADR-0015 §2).
 *
 * - Default (`allowForwarded = false`): requires DKIM pass aligned with a known Czech bank
 *   domain, OR direct SPF pass for that bank domain when the From header matches that bank.
 * - Forwarded (`allowForwarded = true`): also accepts valid SPF or DKIM for the forwarding
 *   sender's domain (filtered by optional `allowedSenders`), plus DKIM-verified Gmail forwarding
 *   confirmations (`forwarding-noreply@google.com`, `d=google.com`).
 */

import type { BankMailWebhookEnvelope } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { BANK_PROVIDERS, type BankProvider, KNOWN_BANK_DOMAINS } from "./parsers/types";

const normalizeDomain = (value: string): string => {
  const lowered = Str.toLowerCase(Str.trim(value));
  return Str.endsWith(".")(lowered) ? Str.slice(0, -1)(lowered) : lowered;
};

const domainMatches = (candidate: string, allowed: string): boolean => {
  const c = normalizeDomain(candidate);
  const a = normalizeDomain(allowed);
  return c === a || Str.endsWith(`.${a}`)(c);
};

const bankProviderForAuthDomain = (domain: string): BankProvider | null => {
  const normalized = normalizeDomain(domain);
  for (const provider of BANK_PROVIDERS) {
    for (const bankDomain of KNOWN_BANK_DOMAINS[provider]) {
      if (domainMatches(normalized, bankDomain)) return provider;
    }
  }
  return null;
};

export const isKnownBankAuthDomain = (domain: string): boolean =>
  bankProviderForAuthDomain(domain) !== null;

const TRAILING_ANGLE_RE = />.*$/;
const ANGLE_EMAIL_RE = /<([^<>]+)>/;

export const extractEmailDomain = (address: string): string | null => {
  const trimmed = Str.toLowerCase(Str.trim(address));
  const at = Str.lastIndexOf("@")(trimmed);
  if (Option.isNone(at) || at.value <= 0 || at.value === trimmed.length - 1) return null;
  const domain = Fn.pipe(trimmed, Str.slice(at.value + 1), Str.replace(TRAILING_ANGLE_RE, ""));
  return domain === "" ? null : domain;
};

const extractEmailAddress = (raw: string): string => {
  const angle = ANGLE_EMAIL_RE.exec(raw);
  const candidate = angle?.[1] ?? raw;
  return Str.toLowerCase(Str.trim(candidate));
};

const matchesAllowedSender = (
  entry: string,
  senderEmail: string,
  senderDomain: string | null,
): boolean => {
  const rule = Str.toLowerCase(Str.trim(entry));
  if (rule === "") return false;
  if (Str.includes("@")(rule)) {
    const clean = Str.startsWith("@")(rule) ? Str.slice(1)(rule) : rule;
    return Str.startsWith("@")(rule)
      ? senderDomain !== null && domainMatches(senderDomain, clean)
      : senderEmail === rule;
  }
  return senderDomain !== null && domainMatches(senderDomain, rule);
};

const allowedByList = (
  allowedSenders: ReadonlyArray<string>,
  mailFrom: string,
  fromAddress: string,
): boolean => {
  if (allowedSenders.length === 0) return true;
  const envelopeEmail = extractEmailAddress(mailFrom);
  const envelopeDomain = extractEmailDomain(envelopeEmail);
  const headerEmail = extractEmailAddress(fromAddress);
  const headerDomain = extractEmailDomain(headerEmail);
  return EffectArray.some(
    allowedSenders,
    (rule) =>
      matchesAllowedSender(rule, envelopeEmail, envelopeDomain) ||
      matchesAllowedSender(rule, headerEmail, headerDomain),
  );
};

export interface AuthEvaluation {
  readonly passed: boolean;
  readonly detail: string;
  readonly isGmailForwardingConfirm: boolean;
}

const hasPassingDkim = (
  envelope: BankMailWebhookEnvelope,
  predicate: (domain: string) => boolean,
): string | null => {
  const hit = EffectArray.findFirst(
    envelope.auth.dkim,
    (sig) => sig.status === "pass" && predicate(sig.domain),
  );
  return hit._tag === "Some" ? hit.value.domain : null;
};

const isGmailForwardingConfirm = (envelope: BankMailWebhookEnvelope): boolean => {
  const fromEmail = extractEmailAddress(envelope.fromAddress);
  if (fromEmail !== "forwarding-noreply@google.com") return false;
  return hasPassingDkim(envelope, (d) => domainMatches(d, "google.com")) !== null;
};

const bankDirectPass = (envelope: BankMailWebhookEnvelope): string | null => {
  const headerFromDomain =
    envelope.auth.headerFromDomain ?? extractEmailDomain(extractEmailAddress(envelope.fromAddress));
  const headerBank = headerFromDomain === null ? null : bankProviderForAuthDomain(headerFromDomain);
  if (headerBank === null) return null;
  const dkimBank = hasPassingDkim(envelope, (d) => bankProviderForAuthDomain(d) === headerBank);
  if (dkimBank !== null) return `dkim:${dkimBank}`;
  const spf = envelope.auth.spf;
  if (spf.status === "pass" && bankProviderForAuthDomain(spf.domain) === headerBank) {
    return `spf:${spf.domain}`;
  }
  return null;
};

const forwardedPass = (
  envelope: BankMailWebhookEnvelope,
  allowedSenders: ReadonlyArray<string>,
): string | null => {
  const mailFromDomain = extractEmailDomain(extractEmailAddress(envelope.mailFrom));
  const headerFromDomain =
    envelope.auth.headerFromDomain ?? extractEmailDomain(extractEmailAddress(envelope.fromAddress));
  const dkimAny = hasPassingDkim(
    envelope,
    (d) =>
      (mailFromDomain !== null && domainMatches(d, mailFromDomain)) ||
      (headerFromDomain !== null && domainMatches(d, headerFromDomain)),
  );
  let authMatch: string | null = null;
  if (dkimAny !== null) authMatch = `forwarded_dkim:${dkimAny}`;
  else if (envelope.auth.spf.status === "pass") {
    authMatch = `forwarded_spf:${envelope.auth.spf.domain}`;
  }
  if (authMatch === null) return null;
  return allowedByList(allowedSenders, envelope.mailFrom, envelope.fromAddress) ? authMatch : null;
};

/** Evaluates SPF/DKIM against the feed's authentication policy. */
export const evaluateInboundAuth = (input: {
  readonly envelope: BankMailWebhookEnvelope;
  readonly allowForwarded: boolean;
  readonly allowedSenders: ReadonlyArray<string>;
}): AuthEvaluation => {
  const { envelope, allowForwarded, allowedSenders } = input;
  if (allowForwarded && isGmailForwardingConfirm(envelope)) {
    return {
      passed: true,
      detail: "dkim:google.com:forwarding_confirmation",
      isGmailForwardingConfirm: true,
    };
  }
  const direct = bankDirectPass(envelope);
  if (direct !== null) {
    return { passed: true, detail: direct, isGmailForwardingConfirm: false };
  }
  if (allowForwarded) {
    const forwarded = forwardedPass(envelope, allowedSenders);
    if (forwarded !== null) {
      return { passed: true, detail: forwarded, isGmailForwardingConfirm: false };
    }
  }
  const dkimSummary =
    envelope.auth.dkim.length === 0
      ? "none"
      : EffectArray.join(
          EffectArray.map(envelope.auth.dkim, (d) => `${d.domain}:${d.status}`),
          ",",
        );
  return {
    passed: false,
    detail: `spf=${envelope.auth.spf.status}(${envelope.auth.spf.domain});dkim=${dkimSummary}`,
    isGmailForwardingConfirm: false,
  };
};
