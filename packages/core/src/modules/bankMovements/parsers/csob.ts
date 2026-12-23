import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { EmailParseOutcome, InboundEmailInput, ParsedBankMovement } from "./types";
import {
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
  signedBalanceMatches,
  unparseable,
} from "./util";

const CEB_OPENING_RE =
  /^dne\s+(\d{1,2}\.\s*\d{1,2}\.\s*\d{4})(?:\s+\d{1,2}:\d{2})?\s+byla?\s+na\s+uctu\s+\S+\s+zauctovan[ay]?\s+(.+?)\.?$/;
const LABEL_INLINE_RE = /^([^:]+):\s*(.*)$/;
const MOJE_INFO_BALANCE_RE = /^zustatek na uctu po zauctovani transakce\s*:\s*(.+?)\.?$/;
const TRAILING_DOT_RE = /\.$/;

const PAYER_CONTROLLED_LABELS: ReadonlySet<string> = new Set([
  "nazev protistrany",
  "adresa protistrany",
  "zprava prijemci",
  "zprava pro prijemce",
  "ucel platby",
  "identifikace",
  "reference platce",
]);

const CEB_STRUCTURAL_LABELS: ReadonlySet<string> = new Set([
  "nazev smlouvy",
  "cislo smlouvy",
  "majitel smlouvy",
  "ucet",
  "castka",
  "zaslana castka platby",
  "kurz",
  "ucet protistrany",
  "ucet protistrany/iban",
  "z uctu",
  "bic",
  "bic/swift",
  "kod poplatku",
  "cislo transakce csob",
  "cislo transakce",
  "variabilni symbol",
  "konstantni symbol",
  "specificky symbol",
  "zustatek na uctu po zauctovani transakce",
]);

const MOJE_INFO_LABELS: ReadonlySet<string> = new Set([
  "parametry platby",
  "ucet",
  "ucet protistrany",
  "nazev protistrany",
  "datum uctovani",
  "castka",
  "variabilni symbol",
  "konstantni symbol",
  "specificky symbol",
  "zprava pro prijemce",
  "zprava prijemci",
  "cislo transakce csob",
  "cislo transakce",
]);

interface CebBlockRaw {
  readonly openingDateRaw: string;
  readonly openingDesc: string;
  readonly lines: ReadonlyArray<string>;
}

interface CebBlockFields {
  amountCount: number;
  balanceCount: number;
  amount: ParsedAmount | null;
  balanceAfter: string | null;
  counterpartyAccount: string | null;
  counterpartyName: string | null;
  variableSymbol: string | null;
  constantSymbol: string | null;
  specificSymbol: string | null;
  message: string | null;
  providerRef: string | null;
}

export const parseCsobEmail = (input: InboundEmailInput): EmailParseOutcome => {
  const subjectFolded = foldDiacritics(input.subject);
  const preferHtml =
    Str.includes("moje info")(subjectFolded) || Str.includes("avizo")(subjectFolded);
  const lines = extractPreferredLines({ input, preferHtml });
  if (lines.length === 0) {
    return unparseable({
      bankProvider: "csob",
      errorCode: "empty_body",
      detail: "ČSOB email body is empty.",
    });
  }
  if (isMojeInfoLayout(subjectFolded, lines)) {
    return parseCsobMojeInfo(input, lines);
  }
  if (isCebLayout(subjectFolded, lines)) {
    return parseCsobCeb(lines);
  }
  return ignoredNonPayment({ bankProvider: "csob", reason: "csob_non_payment_notice" });
};

const isMojeInfoLayout = (subjectFolded: string, lines: ReadonlyArray<string>): boolean => {
  if (Str.includes("moje info")(subjectFolded) || Str.includes("avizo")(subjectFolded)) {
    return true;
  }
  return Arr.some(lines, (line) => foldDiacritics(line) === "parametry platby");
};

const isCebLayout = (subjectFolded: string, lines: ReadonlyArray<string>): boolean => {
  if (Str.includes("ceb info")(subjectFolded)) return true;
  return Arr.some(lines, (line) => CEB_OPENING_RE.test(foldDiacritics(line)));
};

const isPayerLabelLine = (line: string): boolean => {
  const kv = LABEL_INLINE_RE.exec(line);
  if (kv === null) return false;
  return PAYER_CONTROLLED_LABELS.has(foldDiacritics(kv[1] ?? ""));
};

const isStructuralLabelLine = (line: string): boolean => {
  const kv = LABEL_INLINE_RE.exec(line);
  if (kv === null) return false;
  return CEB_STRUCTURAL_LABELS.has(foldDiacritics(kv[1] ?? ""));
};

const isCebFooterLine = (folded: string): boolean =>
  Str.startsWith("s pranim krasneho dne")(folded) ||
  Str.startsWith("prejeme prijemny den")(folded) ||
  folded === "vase csob";

const blankPayerTextAndSplitBlocks = (lines: ReadonlyArray<string>): ReadonlyArray<CebBlockRaw> => {
  const blocks: Array<CebBlockRaw> = [];
  let current: { openingDateRaw: string; openingDesc: string; lines: Array<string> } | null = null;
  let inPayerContinuation = false;

  for (const line of lines) {
    const folded = foldDiacritics(line);
    if (isCebFooterLine(folded)) break;
    if (isPayerLabelLine(line)) {
      inPayerContinuation = true;
      if (current !== null) current.lines.push(line);
      continue;
    }
    if (isStructuralLabelLine(line)) {
      inPayerContinuation = false;
      if (current !== null) current.lines.push(line);
      continue;
    }
    const openMatch = !inPayerContinuation ? CEB_OPENING_RE.exec(folded) : null;
    if (openMatch !== null) {
      current = {
        openingDateRaw: openMatch[1] ?? "",
        openingDesc: openMatch[2] ?? "",
        lines: [],
      };
      blocks.push(current);
      continue;
    }
    if (current !== null) current.lines.push(line);
  }
  return blocks;
};

const emptyCebFields = (): CebBlockFields => ({
  amountCount: 0,
  balanceCount: 0,
  amount: null,
  balanceAfter: null,
  counterpartyAccount: null,
  counterpartyName: null,
  variableSymbol: null,
  constantSymbol: null,
  specificSymbol: null,
  message: null,
  providerRef: null,
});

const applyCebPrimaryKv = (fields: CebBlockFields, label: string, value: string): boolean => {
  if (label === "castka") {
    fields.amountCount += 1;
    if (fields.amount === null) fields.amount = parseCzechAmount(value);
    return true;
  }
  if (label === "zustatek na uctu po zauctovani transakce") {
    fields.balanceCount += 1;
    const parsed = parseCzechAmount(Str.replace(TRAILING_DOT_RE, "")(value));
    if (fields.balanceAfter === null && parsed !== null) {
      fields.balanceAfter = formatSignedAmount(parsed);
    }
    return true;
  }
  if (label === "ucet protistrany" || label === "ucet protistrany/iban") {
    if (fields.counterpartyAccount === null && value.length > 0 && value !== "/") {
      fields.counterpartyAccount = value;
    }
    return true;
  }
  if (label === "cislo transakce csob" || label === "cislo transakce") {
    if (fields.providerRef === null && value.length > 0) fields.providerRef = value;
    return true;
  }
  return false;
};

const applyCebSecondaryKv = (fields: CebBlockFields, label: string, value: string): void => {
  if (label === "nazev protistrany" && fields.counterpartyName === null && value.length > 0) {
    fields.counterpartyName = value;
    return;
  }
  if (label === "variabilni symbol" && fields.variableSymbol === null) {
    fields.variableSymbol = normalizeVariableSymbol(value);
    return;
  }
  if (label === "konstantni symbol" && fields.constantSymbol === null) {
    fields.constantSymbol = normalizeOptionalSymbol(value);
    return;
  }
  if (label === "specificky symbol" && fields.specificSymbol === null) {
    fields.specificSymbol = normalizeOptionalSymbol(value);
    return;
  }
  if (
    (label === "zprava prijemci" || label === "zprava pro prijemce" || label === "ucel platby") &&
    fields.message === null &&
    value.length > 0
  ) {
    fields.message = value;
  }
};

const descExpectedDirection = (desc: string): "in" | "out" | null => {
  if (Str.includes("prichozi")(desc) || Str.includes("dosla")(desc)) return "in";
  if (Str.includes("odchozi")(desc)) return "out";
  return null;
};

const parseCebBlock = (
  block: CebBlockRaw,
  blockIndex: number,
):
  | { readonly ok: true; readonly movement: ParsedBankMovement }
  | { readonly ok: false; readonly errorCode: string; readonly detail: string } => {
  const bookedOn = parseDateToIso(block.openingDateRaw, "dmy");
  if (bookedOn === null) {
    return { ok: false, errorCode: "invalid_date", detail: "Invalid ČSOB CEB booking date." };
  }
  const fields = emptyCebFields();
  for (const line of block.lines) {
    const kv = LABEL_INLINE_RE.exec(line);
    if (kv === null) continue;
    const label = foldDiacritics(kv[1] ?? "");
    const value = normalizeSpaces(kv[2] ?? "");
    if (!applyCebPrimaryKv(fields, label, value)) applyCebSecondaryKv(fields, label, value);
  }
  return validateCebBlock(block, fields, bookedOn, blockIndex);
};

const validateCebBlock = (
  block: CebBlockRaw,
  fields: CebBlockFields,
  bookedOn: string,
  blockIndex: number,
):
  | { readonly ok: true; readonly movement: ParsedBankMovement }
  | { readonly ok: false; readonly errorCode: string; readonly detail: string } => {
  if (fields.amountCount !== 1 || fields.balanceCount > 1) {
    return {
      ok: false,
      errorCode: "duplicate_or_missing_field",
      detail: "ČSOB CEB block has missing or duplicate amount/balance fields.",
    };
  }
  if (
    fields.amount === null ||
    fields.amount.currency === null ||
    !isPositiveAmount(fields.amount.amount)
  ) {
    return { ok: false, errorCode: "invalid_amount", detail: "Invalid ČSOB CEB amount." };
  }
  const direction: "in" | "out" = fields.amount.sign === -1 ? "out" : "in";
  const descDir = descExpectedDirection(block.openingDesc);
  if (descDir !== null && descDir !== direction) {
    return {
      ok: false,
      errorCode: "direction_mismatch",
      detail: "ČSOB CEB transaction type contradicts signed amount.",
    };
  }
  return {
    ok: true,
    movement: {
      bankProvider: "csob",
      direction,
      amount: fields.amount.amount,
      currency: fields.amount.currency,
      bookedOn,
      variableSymbol: fields.variableSymbol,
      constantSymbol: fields.constantSymbol,
      specificSymbol: fields.specificSymbol,
      counterpartyAccount: fields.counterpartyAccount,
      counterpartyName: fields.counterpartyName,
      message: fields.message,
      providerRef: fields.providerRef,
      balanceAfter: fields.balanceAfter,
      blockIndex,
      autoMatchBlockedReason: null,
    },
  };
};

const verifyBalanceChain = (movements: ReadonlyArray<ParsedBankMovement>): boolean => {
  if (movements.length <= 1) return true;
  for (let i = 0; i < movements.length; i++) {
    const current = movements[i];
    if (current === undefined || current.balanceAfter === null) return false;
    if (i === 0) continue;
    const prev = movements[i - 1];
    if (prev === undefined || prev.balanceAfter === null) return false;
    if (prev.currency !== current.currency) return false;
    if (
      !signedBalanceMatches({
        prevBalance: prev.balanceAfter,
        direction: current.direction,
        amount: current.amount,
        nextBalance: current.balanceAfter,
      })
    ) {
      return false;
    }
  }
  return true;
};

const parseCsobCeb = (lines: ReadonlyArray<string>): EmailParseOutcome => {
  const blocks = blankPayerTextAndSplitBlocks(lines);
  if (blocks.length === 0) {
    return unparseable({
      bankProvider: "csob",
      errorCode: "missing_ceb_blocks",
      detail: "No ČSOB CEB transaction blocks found.",
    });
  }
  const movements: Array<ParsedBankMovement> = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block === undefined) continue;
    const result = parseCebBlock(block, i);
    if (!result.ok) {
      return unparseable({
        bankProvider: "csob",
        errorCode: result.errorCode,
        detail: result.detail,
      });
    }
    movements.push(result.movement);
  }
  if (!verifyBalanceChain(movements)) {
    return unparseable({
      bankProvider: "csob",
      errorCode: "csob_balance_chain_mismatch",
      detail: "ČSOB CEB multi-movement email failed balance chain verification.",
    });
  }
  return parsedMovements({ bankProvider: "csob", movements });
};

const stripColon = (s: string): string =>
  Str.endsWith(":")(s) ? Str.trim(Str.slice(0, -1)(s)) : s;

const isMojeInfoLabelLine = (line: string): boolean => {
  const folded = foldDiacritics(stripColon(line));
  return MOJE_INFO_LABELS.has(folded) || MOJE_INFO_BALANCE_RE.test(folded);
};

const extractMojeInfoMap = (
  lines: ReadonlyArray<string>,
): {
  readonly map: ReadonlyMap<string, string>;
  readonly openingDateRaw: string | null;
  readonly openingDesc: string | null;
  readonly balanceAfter: string | null;
} => {
  const map = new Map<string, string>();
  let openingDateRaw: string | null = null;
  let openingDesc: string | null = null;
  let balanceAfter: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const folded = foldDiacritics(line);
    const openMatch = CEB_OPENING_RE.exec(folded);
    if (openMatch !== null && openingDateRaw === null) {
      openingDateRaw = openMatch[1] ?? null;
      openingDesc = openMatch[2] ?? null;
      continue;
    }
    const balMatch = MOJE_INFO_BALANCE_RE.exec(folded);
    if (balMatch !== null && balanceAfter === null) {
      const parsedBal = parseCzechAmount(balMatch[1] ?? "");
      if (parsedBal !== null) balanceAfter = formatSignedAmount(parsedBal);
      continue;
    }
    recordMojeInfoKv(map, lines, i);
  }
  return { map, openingDateRaw, openingDesc, balanceAfter };
};

const recordMojeInfoKv = (
  map: Map<string, string>,
  lines: ReadonlyArray<string>,
  index: number,
): void => {
  const line = lines[index] ?? "";
  const kv = LABEL_INLINE_RE.exec(line);
  if (kv !== null) {
    const key = foldDiacritics(kv[1] ?? "");
    const value = normalizeSpaces(kv[2] ?? "");
    if (MOJE_INFO_LABELS.has(key) && !map.has(key) && value.length > 0) {
      map.set(key, value);
      return;
    }
  }
  const bareKey = foldDiacritics(stripColon(line));
  if (!MOJE_INFO_LABELS.has(bareKey) || map.has(bareKey)) return;
  const nextLine = lines[index + 1];
  if (nextLine !== undefined && !isMojeInfoLabelLine(nextLine)) {
    map.set(bareKey, normalizeSpaces(nextLine));
  }
};

const resolveMojeInfoBookedOn = (
  input: InboundEmailInput,
  map: ReadonlyMap<string, string>,
  openingDateRaw: string | null,
): string | null => {
  const dateRaw = map.get("datum uctovani") ?? openingDateRaw;
  if (dateRaw !== null) {
    const parsed = parseDateToIso(dateRaw, "dmy");
    if (parsed !== null) return parsed;
  }
  return input.date !== null ? parseDateToIso(input.date) : null;
};

const assembleMojeInfoMovement = (args: {
  readonly map: ReadonlyMap<string, string>;
  readonly direction: "in" | "out";
  readonly amount: string;
  readonly currency: string;
  readonly bookedOn: string;
  readonly balanceAfter: string | null;
}): ParsedBankMovement => {
  const rawAccount = args.map.get("ucet protistrany") ?? null;
  const counterpartyAccount = rawAccount === "/" ? null : rawAccount;
  const message = args.map.get("zprava pro prijemce") ?? args.map.get("zprava prijemci") ?? null;
  const providerRef =
    args.map.get("cislo transakce csob") ?? args.map.get("cislo transakce") ?? null;
  return {
    bankProvider: "csob",
    direction: args.direction,
    amount: args.amount,
    currency: args.currency,
    bookedOn: args.bookedOn,
    variableSymbol: normalizeVariableSymbol(args.map.get("variabilni symbol")),
    constantSymbol: normalizeOptionalSymbol(args.map.get("konstantni symbol")),
    specificSymbol: normalizeOptionalSymbol(args.map.get("specificky symbol")),
    counterpartyAccount,
    counterpartyName: args.map.get("nazev protistrany") ?? null,
    message,
    providerRef,
    balanceAfter: args.balanceAfter,
    blockIndex: 0,
    autoMatchBlockedReason: null,
  };
};

const parseCsobMojeInfo = (
  input: InboundEmailInput,
  lines: ReadonlyArray<string>,
): EmailParseOutcome => {
  const extracted = extractMojeInfoMap(lines);
  const amountRaw = extracted.map.get("castka");
  const parsedAmount = amountRaw !== undefined ? parseCzechAmount(amountRaw) : null;
  if (
    parsedAmount === null ||
    parsedAmount.currency === null ||
    !isPositiveAmount(parsedAmount.amount)
  ) {
    return unparseable({
      bankProvider: "csob",
      errorCode: "invalid_amount",
      detail: "Could not parse ČSOB Moje info amount.",
    });
  }
  const direction: "in" | "out" = parsedAmount.sign === -1 ? "out" : "in";
  const descDir =
    extracted.openingDesc !== null ? descExpectedDirection(extracted.openingDesc) : null;
  if (descDir !== null && descDir !== direction) {
    return unparseable({
      bankProvider: "csob",
      errorCode: "direction_mismatch",
      detail: "ČSOB Moje info opening direction contradicts signed amount.",
    });
  }
  const bookedOn = resolveMojeInfoBookedOn(input, extracted.map, extracted.openingDateRaw);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "csob",
      errorCode: "missing_date",
      detail: "Could not determine ČSOB Moje info booking date.",
    });
  }
  return parsedMovements({
    bankProvider: "csob",
    movements: [
      assembleMojeInfoMovement({
        map: extracted.map,
        direction,
        amount: parsedAmount.amount,
        currency: parsedAmount.currency,
        bookedOn,
        balanceAfter: extracted.balanceAfter,
      }),
    ],
  });
};
