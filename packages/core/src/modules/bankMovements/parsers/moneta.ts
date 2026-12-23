import * as Str from "effect/String";
import type { EmailParseOutcome, InboundEmailInput } from "./types";
import {
  extractPreferredLines,
  foldDiacritics,
  formatSignedAmount,
  ignoredNonPayment,
  isPositiveAmount,
  maskedAccountMatches,
  normalizeOptionalSymbol,
  normalizeSpaces,
  normalizeVariableSymbol,
  parseCzechAmount,
  parseDateToIso,
  parsedMovements,
  unparseable,
} from "./util";

const LABEL_INLINE_RE = /^([^:]+):\s*(.*)$/;
const VS_TOKEN_RE = /\bVS\s*:\s*(\d+)/gi;
const KS_TOKEN_RE = /\bKS\s*:\s*(\d+)/i;
const SS_TOKEN_RE = /\bSS\s*:\s*(\d+)/i;
const LEADING_ZEROS_RE = /^0+/;
const ACCOUNT_SPLIT_RE = /^([0-9-]+\/\d{4}|[A-Z]{2}\d{2}[A-Z0-9]{10,30})(?:\s+(.+))?$/i;

const KNOWN_MONETA_LABELS: ReadonlySet<string> = new Set([
  "ucet",
  "datum",
  "castka",
  "popis",
  "od",
  "komu",
  "na ucet",
  "protiucet",
  "disponibilni zustatek",
  "ucetni zustatek",
]);

interface ExtractedVsFromDescription {
  readonly variableSymbol: string | null;
  readonly autoMatchBlockedReason: "ambiguous_vs_in_description" | null;
}

export const parseMonetaEmail = (input: InboundEmailInput): EmailParseOutcome => {
  const lines = extractPreferredLines({ input, preferHtml: true });
  if (lines.length === 0) {
    return unparseable({
      bankProvider: "moneta",
      errorCode: "empty_body",
      detail: "Moneta email body is empty.",
    });
  }
  const { map, bodyDirection } = extractMonetaFields(lines);
  const subjDirection = detectDirectionText(foldDiacritics(input.subject));
  if (subjDirection === null && bodyDirection === null && !map.has("castka")) {
    return ignoredNonPayment({ bankProvider: "moneta", reason: "moneta_non_payment_notice" });
  }
  if (subjDirection !== null && bodyDirection !== null && subjDirection !== bodyDirection) {
    return unparseable({
      bankProvider: "moneta",
      errorCode: "direction_mismatch",
      detail: "Moneta subject direction contradicts body heading.",
    });
  }
  const direction = subjDirection ?? bodyDirection;
  if (direction === null) {
    return unparseable({
      bankProvider: "moneta",
      errorCode: "missing_direction",
      detail: "Could not determine Moneta payment direction.",
    });
  }
  return validateAndBuildMoneta(input, map, direction);
};

const stripColon = (s: string): string =>
  Str.endsWith(":")(s) ? Str.trim(Str.slice(0, -1)(s)) : s;

const isMonetaLabelLine = (line: string): boolean =>
  KNOWN_MONETA_LABELS.has(foldDiacritics(stripColon(line)));

const detectDirectionText = (folded: string): "in" | "out" | null => {
  if (Str.includes("prisly penize")(folded)) return "in";
  if (Str.includes("odesly penize")(folded)) return "out";
  return null;
};

const recordMonetaKv = (
  map: Map<string, string>,
  lines: ReadonlyArray<string>,
  index: number,
): void => {
  const line = lines[index] ?? "";
  const kv = LABEL_INLINE_RE.exec(line);
  if (kv !== null) {
    const key = foldDiacritics(kv[1] ?? "");
    const value = normalizeSpaces(kv[2] ?? "");
    if (KNOWN_MONETA_LABELS.has(key) && !map.has(key) && value.length > 0) {
      map.set(key, value);
      return;
    }
  }
  const bareKey = foldDiacritics(stripColon(line));
  if (!KNOWN_MONETA_LABELS.has(bareKey) || map.has(bareKey)) return;
  const nextLine = lines[index + 1];
  if (nextLine !== undefined && !isMonetaLabelLine(nextLine)) {
    map.set(bareKey, normalizeSpaces(nextLine));
  }
};

const extractMonetaFields = (
  lines: ReadonlyArray<string>,
): { readonly map: ReadonlyMap<string, string>; readonly bodyDirection: "in" | "out" | null } => {
  const map = new Map<string, string>();
  let bodyDirection: "in" | "out" | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (bodyDirection === null) {
      bodyDirection = detectDirectionText(foldDiacritics(line));
    }
    recordMonetaKv(map, lines, i);
  }
  return { map, bodyDirection };
};

const hasAccountHint = (input: InboundEmailInput): boolean => {
  const hint = input.accountHint;
  if (hint === undefined) return false;
  const hasAcc =
    hint.accountNumber !== null &&
    hint.accountNumber !== undefined &&
    Str.trim(hint.accountNumber).length > 0;
  const hasIban = hint.iban !== null && hint.iban !== undefined && Str.trim(hint.iban).length > 0;
  return hasAcc || hasIban;
};

const extractVsFromPopis = (popis: string | undefined): ExtractedVsFromDescription => {
  if (popis === undefined || popis.length === 0) {
    return { variableSymbol: null, autoMatchBlockedReason: null };
  }
  const distinctCanonical = new Set<string>();
  VS_TOKEN_RE.lastIndex = 0;
  let match = VS_TOKEN_RE.exec(popis);
  while (match !== null) {
    const rawDigits = match[1] ?? "";
    const stripped = Str.replace(LEADING_ZEROS_RE, "")(rawDigits);
    if (stripped.length > 0) distinctCanonical.add(stripped);
    match = VS_TOKEN_RE.exec(popis);
  }
  if (distinctCanonical.size > 1) {
    return { variableSymbol: null, autoMatchBlockedReason: "ambiguous_vs_in_description" };
  }
  if (distinctCanonical.size === 1) {
    const only = distinctCanonical.values().next().value;
    return {
      variableSymbol: normalizeVariableSymbol(only),
      autoMatchBlockedReason: null,
    };
  }
  return { variableSymbol: null, autoMatchBlockedReason: null };
};

const splitCounterparty = (
  raw: string | undefined,
): { readonly account: string | null; readonly name: string | null } => {
  if (raw === undefined || raw.length === 0) return { account: null, name: null };
  const match = ACCOUNT_SPLIT_RE.exec(raw);
  if (match === null) return { account: raw, name: null };
  const name = match[2] !== undefined ? normalizeSpaces(match[2]) : "";
  return { account: match[1] ?? null, name: name.length > 0 ? name : null };
};

const validateAndBuildMoneta = (
  input: InboundEmailInput,
  map: ReadonlyMap<string, string>,
  direction: "in" | "out",
): EmailParseOutcome => {
  const maskedAccount = map.get("ucet");
  if (
    maskedAccount !== undefined &&
    hasAccountHint(input) &&
    !maskedAccountMatches(maskedAccount, input.accountHint?.accountNumber, input.accountHint?.iban)
  ) {
    return unparseable({
      bankProvider: "moneta",
      errorCode: "account_mask_mismatch",
      detail: "Moneta masked account does not match feed account hint.",
    });
  }
  const amountRaw = map.get("castka");
  const parsedAmount = amountRaw !== undefined ? parseCzechAmount(amountRaw) : null;
  if (
    parsedAmount === null ||
    parsedAmount.currency === null ||
    !isPositiveAmount(parsedAmount.amount)
  ) {
    return unparseable({
      bankProvider: "moneta",
      errorCode: "invalid_amount",
      detail: "Could not parse Moneta Částka.",
    });
  }
  const dateRaw = map.get("datum");
  const bookedOn =
    (dateRaw !== undefined ? parseDateToIso(dateRaw, "dmy") : null) ??
    (input.date !== null ? parseDateToIso(input.date) : null);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "moneta",
      errorCode: "missing_date",
      detail: "Could not determine Moneta booking date.",
    });
  }
  return assembleMonetaMovement({ map, direction, parsedAmount, bookedOn });
};

const assembleMonetaMovement = (args: {
  readonly map: ReadonlyMap<string, string>;
  readonly direction: "in" | "out";
  readonly parsedAmount: { readonly amount: string; readonly currency: string | null };
  readonly bookedOn: string;
}): EmailParseOutcome => {
  const popis = args.map.get("popis");
  const vsInfo = extractVsFromPopis(popis);
  const ksMatch = popis !== undefined ? KS_TOKEN_RE.exec(popis) : null;
  const ssMatch = popis !== undefined ? SS_TOKEN_RE.exec(popis) : null;
  const counterpartyRaw =
    args.map.get("od") ??
    args.map.get("komu") ??
    args.map.get("protiucet") ??
    args.map.get("na ucet");
  const counterparty = splitCounterparty(counterpartyRaw);
  const balanceRaw = args.map.get("disponibilni zustatek") ?? args.map.get("ucetni zustatek");
  const parsedBalance = balanceRaw !== undefined ? parseCzechAmount(balanceRaw) : null;
  return parsedMovements({
    bankProvider: "moneta",
    movements: [
      {
        bankProvider: "moneta",
        direction: args.direction,
        amount: args.parsedAmount.amount,
        currency: args.parsedAmount.currency ?? "CZK",
        bookedOn: args.bookedOn,
        variableSymbol: vsInfo.variableSymbol,
        constantSymbol: ksMatch !== null ? normalizeOptionalSymbol(ksMatch[1]) : null,
        specificSymbol: ssMatch !== null ? normalizeOptionalSymbol(ssMatch[1]) : null,
        counterpartyAccount: counterparty.account,
        counterpartyName: counterparty.name,
        message: popis ?? null,
        providerRef: null,
        balanceAfter: parsedBalance !== null ? formatSignedAmount(parsedBalance) : null,
        blockIndex: 0,
        autoMatchBlockedReason: vsInfo.autoMatchBlockedReason,
      },
    ],
  });
};
