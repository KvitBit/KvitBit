import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { EmailParseOutcome, InboundEmailInput } from "./types";
import {
  amountsEqual,
  extractPreferredLines,
  foldDiacritics,
  formatSignedAmount,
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
const OPENING_AMOUNT_RE = /(dorazila|prisla|odesla)\s+platba\s+ve\s+vysi\s+(.+?)\.?$/;
const BALANCE_RE = /k\s+dispozici\s+(.+?)(?:\s*\(|$)/;

const KNOWN_CSAS_LABELS: ReadonlySet<string> = new Set([
  "informace o transakci",
  "datum a cas platby",
  "smer platby",
  "z uctu",
  "na ucet",
  "cislo uctu",
  "cislo uctu protistrany",
  "nazev protiuctu",
  "nazev protistrany",
  "castka v mene transakce",
  "castka v mene uctu",
  "variabilni symbol",
  "konstantni symbol",
  "specificky symbol",
  "zprava pro prijemce",
  "zprava pro platce",
]);

interface CsasFields {
  readonly map: ReadonlyMap<string, string>;
  readonly openingDirection: "in" | "out" | null;
  readonly openingAmount: ParsedAmount | null;
  readonly balanceAfter: string | null;
}

export const parseCsasEmail = (input: InboundEmailInput): EmailParseOutcome => {
  const lines = extractPreferredLines({ input, preferHtml: true });
  if (isCsasNonPayment(input.subject, lines)) {
    return ignoredNonPayment({ bankProvider: "csas", reason: "csas_card_or_balance_notice" });
  }
  if (lines.length === 0) {
    return unparseable({
      bankProvider: "csas",
      errorCode: "empty_body",
      detail: "ČS George email body is empty.",
    });
  }
  const fields = extractCsasFields(lines);
  return buildCsasOutcome(input, fields);
};

const isCsasNonPayment = (subject: string, lines: ReadonlyArray<string>): boolean => {
  const subj = foldDiacritics(subject);
  if (Str.startsWith("platba kartou")(subj) || Str.startsWith("zustatek na uctu")(subj)) {
    return true;
  }
  return Arr.some(lines, (line) => {
    const folded = foldDiacritics(line);
    return (
      Str.includes("potvrzujeme platbu kartou")(folded) ||
      Str.startsWith("aktualni zustatek na uctu")(folded)
    );
  });
};

const stripTrailingColon = (s: string): string =>
  Str.endsWith(":")(s) ? Str.trim(Str.slice(0, -1)(s)) : s;

const isKnownLabelLine = (line: string): boolean => {
  const folded = foldDiacritics(stripTrailingColon(line));
  return KNOWN_CSAS_LABELS.has(folded);
};

const extractCsasFields = (lines: ReadonlyArray<string>): CsasFields => {
  const map = new Map<string, string>();
  let openingDirection: "in" | "out" | null = null;
  let openingAmount: ParsedAmount | null = null;
  let balanceAfter: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const folded = foldDiacritics(line);
    const openMatch = OPENING_AMOUNT_RE.exec(folded);
    if (openMatch !== null && openingAmount === null) {
      openingDirection = openMatch[1] === "odesla" ? "out" : "in";
      openingAmount = parseCzechAmount(openMatch[2] ?? "");
    }
    const balMatch = BALANCE_RE.exec(folded);
    if (balMatch !== null && balanceAfter === null) {
      const parsedBal = parseCzechAmount(balMatch[1] ?? "");
      if (parsedBal !== null) balanceAfter = formatSignedAmount(parsedBal);
    }
    recordLabelValue(map, lines, i);
  }
  return { map, openingDirection, openingAmount, balanceAfter };
};

const recordLabelValue = (
  map: Map<string, string>,
  lines: ReadonlyArray<string>,
  index: number,
): void => {
  const line = lines[index] ?? "";
  const kv = LABEL_INLINE_RE.exec(line);
  if (kv !== null) {
    const key = foldDiacritics(kv[1] ?? "");
    if (!KNOWN_CSAS_LABELS.has(key) || map.has(key)) return;
    const inlineVal = normalizeSpaces(kv[2] ?? "");
    if (inlineVal.length > 0) {
      map.set(key, inlineVal);
      return;
    }
    const nextLine = lines[index + 1];
    if (nextLine !== undefined && !isKnownLabelLine(nextLine)) {
      map.set(key, normalizeSpaces(nextLine));
    }
    return;
  }
  const bareKey = foldDiacritics(line);
  if (!KNOWN_CSAS_LABELS.has(bareKey) || map.has(bareKey)) return;
  const nextLine = lines[index + 1];
  if (nextLine !== undefined && !isKnownLabelLine(nextLine)) {
    map.set(bareKey, normalizeSpaces(nextLine));
  }
};

const parseDirectionLabel = (raw: string | undefined): "in" | "out" | null => {
  if (raw === undefined) return null;
  const folded = foldDiacritics(raw);
  if (Str.startsWith("prichozi")(folded)) return "in";
  if (Str.startsWith("odchozi")(folded)) return "out";
  return null;
};

const subjectDirection = (subject: string): "in" | "out" | null => {
  const folded = foldDiacritics(subject);
  if (Str.includes("prisla platba")(folded)) return "in";
  if (Str.includes("odesla platba")(folded)) return "out";
  return null;
};

const resolveCsasDirection = (
  input: InboundEmailInput,
  fields: CsasFields,
):
  | { readonly ok: true; readonly direction: "in" | "out" }
  | { readonly ok: false; readonly code: string } => {
  const labelDir = parseDirectionLabel(fields.map.get("smer platby"));
  const openDir = fields.openingDirection;
  const subjDir = subjectDirection(input.subject);
  if (labelDir !== null && openDir !== null && labelDir !== openDir) {
    return { ok: false, code: "direction_mismatch" };
  }
  if (labelDir !== null && subjDir !== null && labelDir !== subjDir) {
    return { ok: false, code: "direction_mismatch" };
  }
  const resolved = labelDir ?? openDir ?? subjDir;
  if (resolved === null) return { ok: false, code: "missing_direction" };
  return { ok: true, direction: resolved };
};

const resolveCounterpartyAccount = (
  map: ReadonlyMap<string, string>,
  direction: "in" | "out",
): string | null => {
  const explicit = map.get("cislo uctu protistrany");
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const directional = direction === "in" ? map.get("z uctu") : map.get("na ucet");
  return directional !== undefined && directional.length > 0 ? directional : null;
};

const resolveCsasAmount = (
  fields: CsasFields,
):
  | { readonly ok: true; readonly parsed: ParsedAmount }
  | { readonly ok: false; readonly code: string } => {
  const raw = fields.map.get("castka v mene uctu") ?? fields.map.get("castka v mene transakce");
  const detailAmount = raw !== undefined ? parseCzechAmount(raw) : null;
  const chosen = detailAmount ?? fields.openingAmount;
  if (chosen === null || chosen.currency === null || !isPositiveAmount(chosen.amount)) {
    return { ok: false, code: "invalid_amount" };
  }
  if (
    detailAmount !== null &&
    fields.openingAmount !== null &&
    detailAmount.currency === fields.openingAmount.currency &&
    !amountsEqual({ a: detailAmount.amount, b: fields.openingAmount.amount })
  ) {
    return { ok: false, code: "amount_mismatch" };
  }
  return { ok: true, parsed: chosen };
};

const buildCsasOutcome = (input: InboundEmailInput, fields: CsasFields): EmailParseOutcome => {
  const dirResult = resolveCsasDirection(input, fields);
  if (!dirResult.ok) {
    return unparseable({
      bankProvider: "csas",
      errorCode: dirResult.code,
      detail: "Could not resolve consistent direction for ČS email.",
    });
  }
  const amountResult = resolveCsasAmount(fields);
  if (!amountResult.ok || amountResult.parsed.currency === null) {
    return unparseable({
      bankProvider: "csas",
      errorCode: amountResult.ok ? "invalid_amount" : amountResult.code,
      detail: "Could not resolve valid ČS payment amount.",
    });
  }
  const dateRaw = fields.map.get("datum a cas platby");
  const bookedOn =
    (dateRaw !== undefined ? parseDateToIso(dateRaw, "dmy") : null) ??
    (input.date !== null ? parseDateToIso(input.date) : null);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "csas",
      errorCode: "missing_date",
      detail: "Could not determine ČS booking date.",
    });
  }
  const counterpartyName =
    fields.map.get("nazev protiuctu") ?? fields.map.get("nazev protistrany") ?? null;
  const message =
    fields.map.get("zprava pro prijemce") ?? fields.map.get("zprava pro platce") ?? null;
  return parsedMovements({
    bankProvider: "csas",
    movements: [
      {
        bankProvider: "csas",
        direction: dirResult.direction,
        amount: amountResult.parsed.amount,
        currency: amountResult.parsed.currency,
        bookedOn,
        variableSymbol: normalizeVariableSymbol(fields.map.get("variabilni symbol")),
        constantSymbol: normalizeOptionalSymbol(fields.map.get("konstantni symbol")),
        specificSymbol: normalizeOptionalSymbol(fields.map.get("specificky symbol")),
        counterpartyAccount: resolveCounterpartyAccount(fields.map, dirResult.direction),
        counterpartyName,
        message,
        providerRef: null,
        balanceAfter: fields.balanceAfter,
        blockIndex: 0,
        autoMatchBlockedReason: null,
      },
    ],
  });
};
