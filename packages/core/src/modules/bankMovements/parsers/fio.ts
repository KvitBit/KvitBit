import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { EmailParseOutcome, InboundEmailInput, ParsedBankMovement } from "./types";
import {
  extractSenderAddress,
  foldDiacritics,
  formatSignedAmount,
  ignoredNonPayment,
  isPositiveAmount,
  normalizeCurrency,
  normalizeOptionalSymbol,
  normalizeSpaces,
  normalizeVariableSymbol,
  parseCzechAmount,
  parseDateToIso,
  parsedMovements,
  splitRawLinesPreserveEmpty,
  unparseable,
} from "./util";

const CZ_OPENING_RE =
  /^zustatek uctu\s+(\S+)\s+se\s+(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})(?:\s+v\s+\d{1,2}:\d{2})?\s+(zvysil|snizil)\s+o\s+(.+?)\.?$/;
const EN_OPENING_RE =
  /^the balance of account\s+(\S+)\s+has\s+(increased|decreased)\s+by\s+(.+?)\s+on\s+(\d{1,2}\/\d{1,2}\/\d{4})(?:\s+at\s+\d{1,2}:\d{2})?\.?$/;
const LEGACY_HEADER_RE = /^(prijem|vydaj)\s+(?:na konte|z konta)\s*:\s*(.+)$/;
const LABEL_LINE_RE = /^([^:]+):\s*(.*)$/;
const COUNTERPARTY_RE = /^([^\s(]+)(?:\s*\((.+)\))?$/;
const ACCOUNT_VALUE_RE = /^(?:[0-9-]+\/\d{4}|[A-Z]{2}\d{2}[A-Z0-9]{10,30})$/i;
const DIGITS_OPTIONAL_RE = /^\d*$/;
const ID_POKYNU_RE = /^\d+$/;

interface LongMutableState {
  phase: number;
  txType: string | null;
  counterpartyAccount: string | null;
  counterpartyName: string | null;
  providerRef: string | null;
  variableSymbol: string | null;
  constantSymbol: string | null;
  specificSymbol: string | null;
  userSymbol: string | null;
  message: string | null;
  hasExplicitMessage: boolean;
  balanceAfter: string | null;
}

interface LegacyMutableState {
  seenMessage: boolean;
  amountRaw: string | null;
  variableSymbol: string | null;
  message: string | null;
  balanceAfter: string | null;
  counterpartyAccount: string | null;
  specificSymbol: string | null;
  constantSymbol: string | null;
}

export const parseFioEmail = (input: InboundEmailInput): EmailParseOutcome => {
  if (isFioNonPayment(input)) {
    return ignoredNonPayment({ bankProvider: "fio", reason: "fio_non_payment_notice" });
  }
  const lines = getFioLines(input);
  if (lines.length === 0) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "empty_body",
      detail: "Fio email body is empty.",
    });
  }
  if (isLegacyFioBody(lines)) return parseFioLegacy(input, lines);
  const longCz = tryParseFioLongCz(input, lines);
  if (longCz !== null) return longCz;
  const longEn = tryParseFioLongEn(input, lines);
  if (longEn !== null) return longEn;
  if (isUnsupportedShortSubject(input.subject)) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "unsupported_fio_format",
      detail: "Fio short or one-sentence notification format is not supported.",
    });
  }
  return unparseable({
    bankProvider: "fio",
    errorCode: "unrecognized_fio_template",
    detail: "Fio email did not match long CZ, long EN, or legacy template.",
  });
};

const isFioNonPayment = (input: InboundEmailInput): boolean => {
  if (extractSenderAddress(input.fromAddress) === "noreply@fio.cz") return true;
  const subj = foldDiacritics(input.subject);
  return (
    Str.includes("zustatek na uctu")(subj) ||
    Str.includes("vyhlaseni nove dokumentace")(subj) ||
    Str.includes("account balance")(subj)
  );
};

const isUnsupportedShortSubject = (subject: string): boolean => {
  const subj = foldDiacritics(subject);
  return (
    subj === "novy prijem na uctu" ||
    subj === "novy vydaj na uctu" ||
    Str.includes("novy prijem na uctu")(subj) ||
    Str.includes("novy vydaj na uctu")(subj)
  );
};

const getFioLines = (input: InboundEmailInput): ReadonlyArray<string> => {
  if (input.textBody !== null && Str.trim(input.textBody).length > 0) {
    return splitRawLinesPreserveEmpty(input.textBody);
  }
  if (input.htmlBody !== null && Str.trim(input.htmlBody).length > 0) {
    return splitRawLinesPreserveEmpty(input.htmlBody);
  }
  return [];
};

const subjectExpectedDirection = (subject: string): "in" | "out" | null => {
  const subj = foldDiacritics(subject);
  if (Str.includes("prijem")(subj) || Str.includes("new income")(subj)) return "in";
  if (Str.includes("vydaj")(subj) || Str.includes("new expense")(subj)) return "out";
  return null;
};

const isCardPaymentType = (txType: string | null): boolean => {
  if (txType === null) return false;
  const folded = foldDiacritics(txType);
  return folded === "platba kartou" || folded === "card payment";
};

const parseCounterparty = (
  raw: string,
): { readonly account: string | null; readonly name: string | null } => {
  const clean = normalizeSpaces(raw);
  if (clean.length === 0) return { account: null, name: null };
  const match = COUNTERPARTY_RE.exec(clean);
  if (match === null) return { account: clean, name: null };
  const account = normalizeSpaces(match[1] ?? "");
  const name = match[2] !== undefined ? normalizeSpaces(match[2]) : "";
  return {
    account: account.length > 0 ? account : null,
    name: name.length > 0 ? name : null,
  };
};

const emptyLongState = (): LongMutableState => ({
  phase: 0,
  txType: null,
  counterpartyAccount: null,
  counterpartyName: null,
  providerRef: null,
  variableSymbol: null,
  constantSymbol: null,
  specificSymbol: null,
  userSymbol: null,
  message: null,
  hasExplicitMessage: false,
  balanceAfter: null,
});

const applyLongBalance = (state: LongMutableState, value: string): void => {
  if (state.phase >= 6) return;
  const parsed = parseCzechAmount(value);
  if (parsed !== null) {
    state.balanceAfter = formatSignedAmount(parsed);
    state.phase = 6;
  }
};

const applyPreMessageField = (state: LongMutableState, label: string, value: string): boolean => {
  if (state.phase >= 5) return false;
  if ((label === "typ pohybu" || label === "transaction type") && state.phase <= 1) {
    state.txType = value.length > 0 ? value : null;
    state.phase = 1;
    return true;
  }
  if ((label === "protistrana" || label === "counterparty") && state.phase <= 2) {
    const parsed = parseCounterparty(value);
    state.counterpartyAccount = parsed.account;
    state.counterpartyName = parsed.name;
    state.phase = 2;
    return true;
  }
  if ((label === "id pokynu" || label === "instruction id") && state.phase <= 3) {
    state.providerRef = ID_POKYNU_RE.test(value) ? value : null;
    state.phase = 3;
    return true;
  }
  return applySymbolField(state, label, value);
};

const applySymbolField = (state: LongMutableState, label: string, value: string): boolean => {
  if (state.phase > 4) return false;
  if (label === "variabilni symbol" || label === "variable symbol") {
    if (state.variableSymbol === null) state.variableSymbol = normalizeVariableSymbol(value);
    state.phase = 4;
    return true;
  }
  if (label === "konstantni symbol" || label === "constant symbol") {
    if (state.constantSymbol === null) state.constantSymbol = normalizeOptionalSymbol(value);
    state.phase = 4;
    return true;
  }
  if (label === "specificky symbol" || label === "specific symbol") {
    if (state.specificSymbol === null) state.specificSymbol = normalizeOptionalSymbol(value);
    state.phase = 4;
    return true;
  }
  return false;
};

const applyPayerField = (state: LongMutableState, label: string, value: string): boolean => {
  if (state.phase >= 6) return false;
  if (label === "uzivatelsky symbol" || label === "user identification") {
    if (state.userSymbol === null && !state.hasExplicitMessage) {
      state.userSymbol = value.length > 0 ? value : null;
      state.phase = 5;
      return true;
    }
    return false;
  }
  if (label === "zprava pro prijemce" || label === "message for beneficiary") {
    if (!state.hasExplicitMessage) {
      state.message = value.length > 0 ? value : null;
      state.hasExplicitMessage = true;
      state.phase = 5;
      return true;
    }
    return false;
  }
  return false;
};

const isFioFooterLine = (folded: string): boolean =>
  Str.startsWith("pokud si jiz neprejete")(folded) ||
  Str.startsWith("if you no longer wish")(folded) ||
  folded === "fio banka";

const stepLongLine = (state: LongMutableState, line: string): void => {
  if (line.length === 0 || state.phase >= 7) return;
  const folded = foldDiacritics(line);
  if (isFioFooterLine(folded)) {
    state.phase = 7;
    return;
  }
  const kv = LABEL_LINE_RE.exec(line);
  if (kv === null) return;
  const label = foldDiacritics(kv[1] ?? "");
  const value = normalizeSpaces(kv[2] ?? "");
  if (label === "aktualni zustatek" || label === "current balance") {
    applyLongBalance(state, value);
    return;
  }
  if (applyPreMessageField(state, label, value)) return;
  applyPayerField(state, label, value);
};

const buildLongMovement = (args: {
  readonly direction: "in" | "out";
  readonly amount: string;
  readonly currency: string;
  readonly bookedOn: string;
  readonly state: LongMutableState;
}): ParsedBankMovement => ({
  bankProvider: "fio",
  direction: args.direction,
  amount: args.amount,
  currency: args.currency,
  bookedOn: args.bookedOn,
  variableSymbol: isCardPaymentType(args.state.txType) ? null : args.state.variableSymbol,
  constantSymbol: args.state.constantSymbol,
  specificSymbol: args.state.specificSymbol,
  counterpartyAccount: args.state.counterpartyAccount,
  counterpartyName: args.state.counterpartyName,
  message: args.state.message ?? args.state.userSymbol,
  providerRef: args.state.providerRef,
  balanceAfter: args.state.balanceAfter,
  blockIndex: 0,
  autoMatchBlockedReason: null,
});

const tryParseFioLongCz = (
  input: InboundEmailInput,
  lines: ReadonlyArray<string>,
): EmailParseOutcome | null => {
  const openIdx = Arr.findFirstIndex(lines, (line) => CZ_OPENING_RE.test(foldDiacritics(line)));
  if (openIdx._tag === "None") return null;
  const openLine = lines[openIdx.value] ?? "";
  const match = CZ_OPENING_RE.exec(foldDiacritics(openLine));
  if (match === null) return null;
  const direction: "in" | "out" = match[3] === "zvysil" ? "in" : "out";
  const subjectDir = subjectExpectedDirection(input.subject);
  if (subjectDir !== null && subjectDir !== direction) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "direction_mismatch",
      detail: "Fio subject direction contradicts body verb.",
    });
  }
  return finishLongParse({
    direction,
    dateRaw: match[2] ?? "",
    dateHint: "dmy",
    amountRaw: match[4] ?? "",
    detailLines: Arr.drop(lines, openIdx.value + 1),
  });
};

const tryParseFioLongEn = (
  input: InboundEmailInput,
  lines: ReadonlyArray<string>,
): EmailParseOutcome | null => {
  const openIdx = Arr.findFirstIndex(lines, (line) => EN_OPENING_RE.test(foldDiacritics(line)));
  if (openIdx._tag === "None") return null;
  const openLine = lines[openIdx.value] ?? "";
  const match = EN_OPENING_RE.exec(foldDiacritics(openLine));
  if (match === null) return null;
  const direction: "in" | "out" = match[2] === "increased" ? "in" : "out";
  const subjectDir = subjectExpectedDirection(input.subject);
  if (subjectDir !== null && subjectDir !== direction) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "direction_mismatch",
      detail: "Fio EN subject direction contradicts body verb.",
    });
  }
  return finishLongParse({
    direction,
    dateRaw: match[4] ?? "",
    dateHint: "mdy",
    amountRaw: match[3] ?? "",
    detailLines: Arr.drop(lines, openIdx.value + 1),
  });
};

const finishLongParse = (args: {
  readonly direction: "in" | "out";
  readonly dateRaw: string;
  readonly dateHint: "dmy" | "mdy";
  readonly amountRaw: string;
  readonly detailLines: ReadonlyArray<string>;
}): EmailParseOutcome => {
  const bookedOn = parseDateToIso(args.dateRaw, args.dateHint);
  const parsedAmount = parseCzechAmount(args.amountRaw);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "invalid_date",
      detail: "Could not parse Fio booking date.",
    });
  }
  if (
    parsedAmount === null ||
    parsedAmount.currency === null ||
    !isPositiveAmount(parsedAmount.amount)
  ) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "invalid_amount",
      detail: "Could not parse Fio amount or currency.",
    });
  }
  const state = emptyLongState();
  for (const line of args.detailLines) stepLongLine(state, line);
  return parsedMovements({
    bankProvider: "fio",
    movements: [
      buildLongMovement({
        direction: args.direction,
        amount: parsedAmount.amount,
        currency: parsedAmount.currency,
        bookedOn,
        state,
      }),
    ],
  });
};

const isLegacyFioBody = (lines: ReadonlyArray<string>): boolean => {
  const firstNonEmpty = Arr.findFirst(lines, (line) => line.length > 0);
  if (firstNonEmpty._tag === "None") return false;
  return LEGACY_HEADER_RE.test(foldDiacritics(firstNonEmpty.value));
};

const emptyLegacyState = (): LegacyMutableState => ({
  seenMessage: false,
  amountRaw: null,
  variableSymbol: null,
  message: null,
  balanceAfter: null,
  counterpartyAccount: null,
  specificSymbol: null,
  constantSymbol: null,
});

const applyLegacyPostField = (state: LegacyMutableState, label: string, value: string): void => {
  if (label === "aktualni zustatek" && state.balanceAfter === null) {
    const parsed = parseCzechAmount(value);
    if (parsed !== null) state.balanceAfter = formatSignedAmount(parsed);
    return;
  }
  if (label === "protiucet" && state.counterpartyAccount === null) {
    if (ACCOUNT_VALUE_RE.test(value)) state.counterpartyAccount = value;
    return;
  }
  if (label === "ss" && state.specificSymbol === null && DIGITS_OPTIONAL_RE.test(value)) {
    state.specificSymbol = normalizeOptionalSymbol(value);
    return;
  }
  if (label === "ks" && state.constantSymbol === null && DIGITS_OPTIONAL_RE.test(value)) {
    state.constantSymbol = normalizeOptionalSymbol(value);
  }
};

const stepLegacyLine = (state: LegacyMutableState, line: string): void => {
  if (line.length === 0) return;
  const kv = LABEL_LINE_RE.exec(line);
  if (kv === null) return;
  const label = foldDiacritics(kv[1] ?? "");
  const value = normalizeSpaces(kv[2] ?? "");
  if (label === "castka" && !state.seenMessage && state.amountRaw === null) {
    state.amountRaw = value;
    return;
  }
  if (label === "vs" && !state.seenMessage && state.variableSymbol === null) {
    state.variableSymbol = normalizeVariableSymbol(value);
    return;
  }
  if (
    (label === "zprava prijemci" || label === "zprava pro prijemce" || label === "us") &&
    !state.seenMessage
  ) {
    state.seenMessage = true;
    state.message = value.length > 0 ? value : null;
    return;
  }
  applyLegacyPostField(state, label, value);
};

const parseFioLegacy = (
  input: InboundEmailInput,
  lines: ReadonlyArray<string>,
): EmailParseOutcome => {
  const firstIdx = Arr.findFirstIndex(lines, (line) => line.length > 0);
  if (firstIdx._tag === "None") {
    return unparseable({
      bankProvider: "fio",
      errorCode: "empty_body",
      detail: "Fio legacy body is empty.",
    });
  }
  const headerMatch = LEGACY_HEADER_RE.exec(foldDiacritics(lines[firstIdx.value] ?? ""));
  if (headerMatch === null) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "invalid_legacy_header",
      detail: "Fio legacy header missing.",
    });
  }
  const direction: "in" | "out" = headerMatch[1] === "prijem" ? "in" : "out";
  const subjectDir = subjectExpectedDirection(input.subject);
  if (subjectDir !== null && subjectDir !== direction) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "direction_mismatch",
      detail: "Fio legacy subject direction contradicts body header.",
    });
  }
  const state = emptyLegacyState();
  for (const line of Arr.drop(lines, firstIdx.value + 1)) stepLegacyLine(state, line);
  return finalizeLegacyMovement(input, direction, state);
};

const finalizeLegacyMovement = (
  input: InboundEmailInput,
  direction: "in" | "out",
  state: LegacyMutableState,
): EmailParseOutcome => {
  const parsedAmount = state.amountRaw !== null ? parseCzechAmount(state.amountRaw) : null;
  if (parsedAmount === null || !isPositiveAmount(parsedAmount.amount)) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "invalid_amount",
      detail: "Missing or invalid Částka in Fio legacy email.",
    });
  }
  const currency = parsedAmount.currency ?? normalizeCurrency(input.accountHint?.currency) ?? "CZK";
  const bookedOn = input.date !== null ? parseDateToIso(input.date) : null;
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "fio",
      errorCode: "missing_date",
      detail: "Fio legacy email requires valid Date header.",
    });
  }
  return parsedMovements({
    bankProvider: "fio",
    movements: [
      {
        bankProvider: "fio",
        direction,
        amount: parsedAmount.amount,
        currency,
        bookedOn,
        variableSymbol: state.variableSymbol,
        constantSymbol: state.constantSymbol,
        specificSymbol: state.specificSymbol,
        counterpartyAccount: state.counterpartyAccount,
        counterpartyName: null,
        message: state.message,
        providerRef: null,
        balanceAfter: state.balanceAfter,
        blockIndex: 0,
        autoMatchBlockedReason: null,
      },
    ],
  });
};
