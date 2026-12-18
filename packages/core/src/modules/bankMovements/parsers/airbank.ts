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
  stripBom,
  unparseable,
} from "./util";

const OPENING_RE =
  /^zustatek na uctu .+ cislo \S+ se (zvysil|snizil) o castku (.+?)\.\s+dostupny zustatek k (\d{1,2}\.\s*\d{1,2}\.\s*\d{4})(?:\s+v\s+\d{1,2}:\d{2})?\s+je\s+(.+?)\.?$/;
const OPENING_SHORT_RE = /^zustatek na uctu .+ cislo \S+ se (zvysil|snizil) o castku (.+?)\.?$/;
const COUNTERPARTY_IN_RE =
  /^(?:Příchozí|Prichozi)\s+(?:úhrada|uhrada)\s+z\s+(?:účtu|uctu)\s+(?:(.+?)\s+)?(?:číslo|cislo)\s+(\S+)$/i;
const COUNTERPARTY_OUT_RE =
  /^(?:Odchozí|Odchozi)\s+(?:úhrada|uhrada)\s+na\s+(?:účet|ucet)\s+(?:(.+?)\s+)?(?:číslo|cislo)\s+(\S+)$/i;
const LABEL_LINE_RE = /^([^:]+):\s*(.*)$/;
const TX_CODE_RE = /^\d+$/;

interface OpeningInfo {
  readonly direction: "in" | "out";
  readonly amount: ParsedAmount;
  readonly fallbackDate: string | null;
  readonly balanceAfter: string | null;
}

interface DetailState {
  afterMessage: boolean;
  detailDirection: "in" | "out" | null;
  counterpartyAccount: string | null;
  counterpartyName: string | null;
  detailAmount: ParsedAmount | null;
  bookedOn: string | null;
  variableSymbol: string | null;
  constantSymbol: string | null;
  specificSymbol: string | null;
  message: string | null;
  providerRef: string | null;
}

export const parseAirBankEmail = (input: InboundEmailInput): EmailParseOutcome => {
  if (isAirBankNonPayment(input.subject)) {
    return ignoredNonPayment({ bankProvider: "airbank", reason: "airbank_daily_balance_notice" });
  }
  const lines = extractPreferredLines({ input, preferHtml: false });
  if (lines.length === 0) {
    return unparseable({
      bankProvider: "airbank",
      errorCode: "empty_body",
      detail: "Air Bank email body is empty.",
    });
  }
  const opening = extractOpening(lines);
  if (opening === null) {
    return unparseable({
      bankProvider: "airbank",
      errorCode: "missing_opening_line",
      detail: "Could not find Air Bank balance change sentence.",
    });
  }
  const detail = parseDetailLines(lines);
  return validateAndBuild(input, opening, detail);
};

const isAirBankNonPayment = (subject: string): boolean =>
  Str.includes("dostupny zustatek")(foldDiacritics(subject));

const subjectDirection = (subject: string): "in" | "out" | null => {
  const folded = foldDiacritics(subject);
  if (Str.includes("zvyseni zustatku")(folded)) return "in";
  if (Str.includes("snizeni zustatku")(folded)) return "out";
  return null;
};

const extractOpening = (lines: ReadonlyArray<string>): OpeningInfo | null => {
  for (const line of lines) {
    const folded = foldDiacritics(line);
    const full = OPENING_RE.exec(folded);
    if (full !== null) {
      const amount = parseCzechAmount(full[2] ?? "");
      if (amount === null || amount.currency === null) return null;
      const balance = parseCzechAmount(full[4] ?? "");
      return {
        direction: full[1] === "zvysil" ? "in" : "out",
        amount,
        fallbackDate: parseDateToIso(full[3] ?? "", "dmy"),
        balanceAfter: balance !== null ? formatSignedAmount(balance) : null,
      };
    }
    const short = OPENING_SHORT_RE.exec(folded);
    if (short !== null) {
      const amount = parseCzechAmount(short[2] ?? "");
      if (amount === null || amount.currency === null) return null;
      return {
        direction: short[1] === "zvysil" ? "in" : "out",
        amount,
        fallbackDate: null,
        balanceAfter: null,
      };
    }
  }
  return null;
};

const emptyDetailState = (): DetailState => ({
  afterMessage: false,
  detailDirection: null,
  counterpartyAccount: null,
  counterpartyName: null,
  detailAmount: null,
  bookedOn: null,
  variableSymbol: null,
  constantSymbol: null,
  specificSymbol: null,
  message: null,
  providerRef: null,
});

const tryApplyCounterpartyLine = (state: DetailState, line: string): boolean => {
  if (state.afterMessage || state.detailDirection !== null) return false;
  const nfc = Str.normalize("NFC")(line);
  const inMatch = COUNTERPARTY_IN_RE.exec(nfc);
  if (inMatch !== null) {
    state.detailDirection = "in";
    const name = inMatch[1] !== undefined ? normalizeSpaces(inMatch[1]) : "";
    state.counterpartyName = name.length > 0 ? name : null;
    state.counterpartyAccount = normalizeSpaces(inMatch[2] ?? "");
    return true;
  }
  const outMatch = COUNTERPARTY_OUT_RE.exec(nfc);
  if (outMatch !== null) {
    state.detailDirection = "out";
    const name = outMatch[1] !== undefined ? normalizeSpaces(outMatch[1]) : "";
    state.counterpartyName = name.length > 0 ? name : null;
    state.counterpartyAccount = normalizeSpaces(outMatch[2] ?? "");
    return true;
  }
  return false;
};

const applyPreMessageKv = (state: DetailState, label: string, value: string): void => {
  if (label === "castka" && state.detailAmount === null) {
    state.detailAmount = parseCzechAmount(value);
    return;
  }
  if (label === "datum zauctovani" && state.bookedOn === null) {
    state.bookedOn = parseDateToIso(value, "dmy");
    return;
  }
  if (label === "variabilni symbol" && state.variableSymbol === null) {
    state.variableSymbol = normalizeVariableSymbol(value);
    return;
  }
  if (label === "konstantni symbol" && state.constantSymbol === null) {
    state.constantSymbol = normalizeOptionalSymbol(value);
    return;
  }
  if (label === "specificky symbol" && state.specificSymbol === null) {
    state.specificSymbol = normalizeOptionalSymbol(value);
  }
};

const stepDetailLine = (state: DetailState, line: string): void => {
  if (tryApplyCounterpartyLine(state, line)) return;
  const kv = LABEL_LINE_RE.exec(line);
  if (kv === null) return;
  const label = foldDiacritics(kv[1] ?? "");
  const value = normalizeSpaces(stripBom(kv[2] ?? ""));
  if (label === "kod transakce" && state.providerRef === null) {
    if (TX_CODE_RE.test(value)) state.providerRef = value;
    return;
  }
  if (label === "zprava pro prijemce" || label === "zprava pro platce") {
    if (!state.afterMessage) {
      state.afterMessage = true;
      state.message = value.length > 0 ? value : null;
    }
    return;
  }
  if (!state.afterMessage) applyPreMessageKv(state, label, value);
};

const parseDetailLines = (lines: ReadonlyArray<string>): DetailState => {
  const state = emptyDetailState();
  for (const line of lines) stepDetailLine(state, line);
  return state;
};

const directionsAgree = (
  subj: "in" | "out" | null,
  opening: "in" | "out",
  detail: "in" | "out" | null,
): boolean => {
  if (subj !== null && subj !== opening) return false;
  if (detail !== null && detail !== opening) return false;
  return true;
};

const amountsAgree = (opening: ParsedAmount, detail: ParsedAmount | null): boolean => {
  if (detail === null || detail.currency === null || opening.currency === null) return false;
  if (detail.currency !== opening.currency) return false;
  return amountsEqual({ a: opening.amount, b: detail.amount });
};

const validateAndBuild = (
  input: InboundEmailInput,
  opening: OpeningInfo,
  detail: DetailState,
): EmailParseOutcome => {
  if (
    !directionsAgree(subjectDirection(input.subject), opening.direction, detail.detailDirection)
  ) {
    return unparseable({
      bankProvider: "airbank",
      errorCode: "direction_mismatch",
      detail: "Air Bank direction signals disagree across subject, opening, and details.",
    });
  }
  if (!amountsAgree(opening.amount, detail.detailAmount)) {
    return unparseable({
      bankProvider: "airbank",
      errorCode: "amount_mismatch",
      detail: "Air Bank opening amount does not match Částka detail field.",
    });
  }
  if (!isPositiveAmount(opening.amount.amount) || opening.amount.currency === null) {
    return unparseable({
      bankProvider: "airbank",
      errorCode: "invalid_amount",
      detail: "Air Bank amount must be positive with currency.",
    });
  }
  const bookedOn =
    detail.bookedOn ??
    opening.fallbackDate ??
    (input.date !== null ? parseDateToIso(input.date) : null);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "airbank",
      errorCode: "missing_date",
      detail: "Could not determine Air Bank booking date.",
    });
  }
  return parsedMovements({
    bankProvider: "airbank",
    movements: [
      {
        bankProvider: "airbank",
        direction: opening.direction,
        amount: opening.amount.amount,
        currency: opening.amount.currency,
        bookedOn,
        variableSymbol: detail.variableSymbol,
        constantSymbol: detail.constantSymbol,
        specificSymbol: detail.specificSymbol,
        counterpartyAccount: detail.counterpartyAccount,
        counterpartyName: detail.counterpartyName,
        message: detail.message,
        providerRef: detail.providerRef,
        balanceAfter: opening.balanceAfter,
        blockIndex: 0,
        autoMatchBlockedReason: null,
      },
    ],
  });
};
