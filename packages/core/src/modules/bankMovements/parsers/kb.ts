import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { EmailParseOutcome, InboundEmailInput } from "./types";
import {
  amountsEqual,
  extractPreferredLines,
  extractSenderDomain,
  foldDiacritics,
  ignoredNonPayment,
  isPositiveAmount,
  normalizeOptionalSymbol,
  normalizeSpaces,
  normalizeVariableSymbol,
  type ParsedAmount,
  parseCzechAmount,
  parseDateToIso,
  parsedMovements,
  unparseable,
} from "./util";

const LABEL_INLINE_RE = /^([^:]+):\s*(.*)$/;
const KB_PLUS_CZ_HEADING_RE = /prijali jsme platbu\s+(.+?)\s+na vas ucet/;
const KB_PLUS_EN_HEADING_RE = /we have received the payment\s+(.+?)\s+to your account/;
const ACCOUNT_AND_NAME_RE = /^([0-9-]+\/\d{4}|[A-Z]{2}\d{2}[A-Z0-9]{10,30})(?:\s+(.+))?$/i;

const KB_PLUS_LABELS: ReadonlySet<string> = new Set([
  "z uctu",
  "na ucet",
  "zprava pro prijemce",
  "variabilni symbol",
  "konstantni symbol",
  "specificky symbol",
  "from account",
  "to account",
  "message for beneficiary",
  "variable symbol",
  "constant symbol",
  "specific symbol",
]);

const KB_PLUS_STOP_LINES: ReadonlySet<string> = new Set([
  "chcete s necim poradit?",
  "we are here to help",
  "for english scroll down",
]);

const MOJEBANKA_LABELS: ReadonlySet<string> = new Set([
  "cislo vaseho uctu",
  "your account number",
  "protiucet",
  "counter-account",
  "nazev protiuctu",
  "counter-account name",
  "castka a mena",
  "amount and currency",
  "splatnost",
  "due date",
  "datum zauctovani",
  "booking date",
  "stav platby",
  "status",
  "variabilni symbol",
  "variable symbol",
  "konstantni symbol",
  "constant symbol",
  "specificky symbol",
  "specific symbol",
  "zprava pro prijemce",
  "message for beneficiary",
  "zprava pro platce",
]);

interface KbPlusExtracted {
  readonly map: ReadonlyMap<string, string>;
  readonly czAmount: ParsedAmount | null;
  readonly enAmount: ParsedAmount | null;
  readonly czDate: string | null;
  readonly enDate: string | null;
}

export const parseKbEmail = (input: InboundEmailInput): EmailParseOutcome => {
  const lines = extractPreferredLines({ input, preferHtml: true });
  const domain = extractSenderDomain(input.fromAddress);
  const subj = foldDiacritics(input.subject);

  if (isKbPlusEmail(domain, subj, lines)) {
    return parseKbPlus(input, subj, lines);
  }
  if (lines.length === 0) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "empty_body",
      detail: "Komerční banka email body is empty.",
    });
  }
  return parseMojeBanka(input, lines);
};

const isKbPlusEmail = (
  domain: string | null,
  subj: string,
  lines: ReadonlyArray<string>,
): boolean => {
  if (domain === "kbinfo.cz" || Str.startsWith("servisni zprava:")(subj)) return true;
  return Arr.some(lines, (line) => {
    const folded = foldDiacritics(line);
    return KB_PLUS_CZ_HEADING_RE.test(folded) || KB_PLUS_EN_HEADING_RE.test(folded);
  });
};

const stripColon = (s: string): string =>
  Str.endsWith(":")(s) ? Str.trim(Str.slice(0, -1)(s)) : s;

const isKbPlusBoundary = (line: string): boolean => {
  const folded = foldDiacritics(stripColon(line));
  return (
    KB_PLUS_LABELS.has(folded) ||
    KB_PLUS_STOP_LINES.has(folded) ||
    KB_PLUS_CZ_HEADING_RE.test(folded) ||
    KB_PLUS_EN_HEADING_RE.test(folded) ||
    Str.startsWith("splatnost:")(folded) ||
    Str.startsWith("due date:")(folded)
  );
};

const recordLabelFromLines = (args: {
  readonly map: Map<string, string>;
  readonly lines: ReadonlyArray<string>;
  readonly index: number;
  readonly allowed: ReadonlySet<string>;
  readonly isBoundary: (line: string) => boolean;
}): void => {
  const line = args.lines[args.index] ?? "";
  const kv = LABEL_INLINE_RE.exec(line);
  if (kv !== null) {
    const key = foldDiacritics(kv[1] ?? "");
    const value = normalizeSpaces(kv[2] ?? "");
    if (args.allowed.has(key) && !args.map.has(key) && value.length > 0) {
      args.map.set(key, value);
      return;
    }
  }
  const bareKey = foldDiacritics(stripColon(line));
  if (!args.allowed.has(bareKey) || args.map.has(bareKey)) return;
  const nextLine = args.lines[args.index + 1];
  if (nextLine !== undefined && !args.isBoundary(nextLine)) {
    args.map.set(bareKey, normalizeSpaces(nextLine));
  }
};

const extractKbPlus = (lines: ReadonlyArray<string>): KbPlusExtracted => {
  const map = new Map<string, string>();
  let czAmount: ParsedAmount | null = null;
  let enAmount: ParsedAmount | null = null;
  let czDate: string | null = null;
  let enDate: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const folded = foldDiacritics(line);
    const czMatch = KB_PLUS_CZ_HEADING_RE.exec(folded);
    if (czMatch !== null && czAmount === null) {
      czAmount = parseCzechAmount(czMatch[1] ?? "");
      continue;
    }
    const enMatch = KB_PLUS_EN_HEADING_RE.exec(folded);
    if (enMatch !== null && enAmount === null) {
      enAmount = parseCzechAmount(enMatch[1] ?? "");
      continue;
    }
    if (Str.startsWith("splatnost:")(folded) && czDate === null) {
      czDate = parseDateToIso(Str.slice(10)(folded), "dmy");
      continue;
    }
    if (Str.startsWith("due date:")(folded) && enDate === null) {
      enDate = parseDateToIso(Str.slice(9)(folded), "mdy");
      continue;
    }
    recordLabelFromLines({
      map,
      lines,
      index: i,
      allowed: KB_PLUS_LABELS,
      isBoundary: isKbPlusBoundary,
    });
  }
  return { map, czAmount, enAmount, czDate, enDate };
};

const bilingualAmountsConsistent = (cz: ParsedAmount | null, en: ParsedAmount | null): boolean => {
  if (cz === null || en === null) return true;
  if (cz.currency !== en.currency) return false;
  return amountsEqual({ a: cz.amount, b: en.amount });
};

const parseKbPlus = (
  input: InboundEmailInput,
  subj: string,
  lines: ReadonlyArray<string>,
): EmailParseOutcome => {
  const extracted = extractKbPlus(lines);
  if (
    extracted.czAmount === null &&
    extracted.enAmount === null &&
    !Str.includes("prijali jsme platbu")(subj)
  ) {
    return ignoredNonPayment({ bankProvider: "kb", reason: "kb_non_payment_service_notice" });
  }
  if (!bilingualAmountsConsistent(extracted.czAmount, extracted.enAmount)) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "kb_bilingual_mismatch",
      detail: "KB+ Czech and English payment amounts disagree.",
    });
  }
  if (
    extracted.czDate !== null &&
    extracted.enDate !== null &&
    extracted.czDate !== extracted.enDate
  ) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "kb_bilingual_mismatch",
      detail: "KB+ Czech and English dates disagree.",
    });
  }
  return buildKbPlusMovement(input, extracted);
};

const buildKbPlusMovement = (
  input: InboundEmailInput,
  extracted: KbPlusExtracted,
): EmailParseOutcome => {
  const chosen = extracted.czAmount ?? extracted.enAmount;
  if (chosen === null || chosen.currency === null || !isPositiveAmount(chosen.amount)) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "invalid_amount",
      detail: "Could not parse KB+ payment amount.",
    });
  }
  const bookedOn =
    extracted.czDate ??
    extracted.enDate ??
    (input.date !== null ? parseDateToIso(input.date) : null);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "missing_date",
      detail: "Could not determine KB+ booking date.",
    });
  }
  const czVs = normalizeVariableSymbol(extracted.map.get("variabilni symbol"));
  const enVs = normalizeVariableSymbol(extracted.map.get("variable symbol"));
  if (czVs !== null && enVs !== null && czVs !== enVs) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "kb_bilingual_mismatch",
      detail: "KB+ Czech and English variable symbols disagree.",
    });
  }
  return parsedMovements({
    bankProvider: "kb",
    movements: [
      {
        bankProvider: "kb",
        direction: "in",
        amount: chosen.amount,
        currency: chosen.currency,
        bookedOn,
        variableSymbol: czVs ?? enVs,
        constantSymbol: normalizeOptionalSymbol(
          extracted.map.get("konstantni symbol") ?? extracted.map.get("constant symbol"),
        ),
        specificSymbol: normalizeOptionalSymbol(
          extracted.map.get("specificky symbol") ?? extracted.map.get("specific symbol"),
        ),
        counterpartyAccount:
          extracted.map.get("z uctu") ?? extracted.map.get("from account") ?? null,
        counterpartyName: null,
        message:
          extracted.map.get("zprava pro prijemce") ??
          extracted.map.get("message for beneficiary") ??
          null,
        providerRef: null,
        balanceAfter: null,
        blockIndex: 0,
        autoMatchBlockedReason: null,
      },
    ],
  });
};

const isMojeBankaBoundary = (line: string): boolean => {
  const folded = foldDiacritics(stripColon(line));
  return (
    MOJEBANKA_LABELS.has(folded) ||
    folded === "prichozi platba" ||
    folded === "odchozi platba" ||
    folded === "incoming payment" ||
    folded === "outgoing payment"
  );
};

const isBookedStatus = (raw: string): boolean => {
  const folded = foldDiacritics(raw);
  if (Str.includes("neprovedeno")(folded) || Str.includes("unbooked")(folded)) return false;
  return (
    folded === "zauctovano" ||
    folded === "booked" ||
    folded === "zauctovano / booked" ||
    folded === "booked / zauctovano"
  );
};

const detectMojeBankaDirection = (
  lines: ReadonlyArray<string>,
):
  | { readonly ok: true; readonly direction: "in" | "out" }
  | { readonly ok: false; readonly code: string } => {
  let czDir: "in" | "out" | null = null;
  let enDir: "in" | "out" | null = null;
  for (const line of lines) {
    const folded = foldDiacritics(line);
    if (Str.includes("prichozi platba")(folded) && czDir === null) czDir = "in";
    if (Str.includes("odchozi platba")(folded) && czDir === null) czDir = "out";
    if (Str.includes("incoming payment")(folded) && enDir === null) enDir = "in";
    if (Str.includes("outgoing payment")(folded) && enDir === null) enDir = "out";
  }
  if (czDir !== null && enDir !== null && czDir !== enDir) {
    return { ok: false, code: "kb_bilingual_mismatch" };
  }
  const resolved = czDir ?? enDir;
  if (resolved === null) return { ok: false, code: "missing_direction" };
  return { ok: true, direction: resolved };
};

const splitCounterparty = (
  rawAccount: string | undefined,
  explicitName: string | undefined,
): { readonly account: string | null; readonly name: string | null } => {
  if (rawAccount === undefined || rawAccount.length === 0) {
    return { account: null, name: explicitName ?? null };
  }
  const match = ACCOUNT_AND_NAME_RE.exec(rawAccount);
  if (match === null) return { account: rawAccount, name: explicitName ?? null };
  const extractedName = match[2] !== undefined ? normalizeSpaces(match[2]) : "";
  return {
    account: match[1] ?? null,
    name: explicitName ?? (extractedName.length > 0 ? extractedName : null),
  };
};

const parseMojeBanka = (
  input: InboundEmailInput,
  lines: ReadonlyArray<string>,
): EmailParseOutcome => {
  const map = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    recordLabelFromLines({
      map,
      lines,
      index: i,
      allowed: MOJEBANKA_LABELS,
      isBoundary: isMojeBankaBoundary,
    });
  }
  const statusRaw = map.get("stav platby") ?? map.get("status");
  if (statusRaw === undefined) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "missing_payment_status",
      detail: "MojeBanka notification is missing required Stav platby / Status.",
    });
  }
  if (!isBookedStatus(statusRaw)) {
    return ignoredNonPayment({ bankProvider: "kb", reason: "kb_unbooked_status" });
  }
  return buildMojeBankaMovement(input, lines, map);
};

const resolveMojeBankaAmount = (
  map: ReadonlyMap<string, string>,
):
  | { readonly ok: true; readonly parsed: ParsedAmount }
  | { readonly ok: false; readonly code: string } => {
  const czRaw = map.get("castka a mena");
  const enRaw = map.get("amount and currency");
  const cz = czRaw !== undefined ? parseCzechAmount(czRaw) : null;
  const en = enRaw !== undefined ? parseCzechAmount(enRaw) : null;
  if (!bilingualAmountsConsistent(cz, en)) return { ok: false, code: "kb_bilingual_mismatch" };
  const chosen = cz ?? en;
  if (chosen === null || chosen.currency === null || !isPositiveAmount(chosen.amount)) {
    return { ok: false, code: "invalid_amount" };
  }
  return { ok: true, parsed: chosen };
};

const resolveMojeBankaDate = (
  input: InboundEmailInput,
  map: ReadonlyMap<string, string>,
): string | null => {
  const czDateRaw = map.get("datum zauctovani") ?? map.get("splatnost");
  const enDateRaw = map.get("booking date") ?? map.get("due date");
  const czDate = czDateRaw !== undefined ? parseDateToIso(czDateRaw, "dmy") : null;
  const enDate =
    enDateRaw !== undefined
      ? (parseDateToIso(enDateRaw, "dmy") ?? parseDateToIso(enDateRaw, "mdy"))
      : null;
  return czDate ?? enDate ?? (input.date !== null ? parseDateToIso(input.date) : null);
};

const buildMojeBankaMovement = (
  input: InboundEmailInput,
  lines: ReadonlyArray<string>,
  map: ReadonlyMap<string, string>,
): EmailParseOutcome => {
  const dir = detectMojeBankaDirection(lines);
  if (!dir.ok) {
    return unparseable({
      bankProvider: "kb",
      errorCode: dir.code,
      detail: "Could not determine consistent MojeBanka payment direction.",
    });
  }
  const amountResult = resolveMojeBankaAmount(map);
  if (!amountResult.ok || amountResult.parsed.currency === null) {
    return unparseable({
      bankProvider: "kb",
      errorCode: amountResult.ok ? "invalid_amount" : amountResult.code,
      detail: "Could not resolve valid MojeBanka payment amount.",
    });
  }
  const bookedOn = resolveMojeBankaDate(input, map);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "kb",
      errorCode: "missing_date",
      detail: "Could not determine MojeBanka booking date.",
    });
  }
  const counterparty = splitCounterparty(
    map.get("protiucet") ?? map.get("counter-account"),
    map.get("nazev protiuctu") ?? map.get("counter-account name"),
  );
  return parsedMovements({
    bankProvider: "kb",
    movements: [
      {
        bankProvider: "kb",
        direction: dir.direction,
        amount: amountResult.parsed.amount,
        currency: amountResult.parsed.currency,
        bookedOn,
        variableSymbol: normalizeVariableSymbol(
          map.get("variabilni symbol") ?? map.get("variable symbol"),
        ),
        constantSymbol: normalizeOptionalSymbol(
          map.get("konstantni symbol") ?? map.get("constant symbol"),
        ),
        specificSymbol: normalizeOptionalSymbol(
          map.get("specificky symbol") ?? map.get("specific symbol"),
        ),
        counterpartyAccount: counterparty.account,
        counterpartyName: counterparty.name,
        message:
          map.get("zprava pro prijemce") ??
          map.get("message for beneficiary") ??
          map.get("zprava pro platce") ??
          null,
        providerRef: null,
        balanceAfter: null,
        blockIndex: 0,
        autoMatchBlockedReason: null,
      },
    ],
  });
};
