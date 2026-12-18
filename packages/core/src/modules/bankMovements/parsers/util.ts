import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { daysInMonth, pragueDate } from "../../../engines/calendar";
import type {
  BankProvider,
  EmailParseOutcome,
  InboundEmailInput,
  ParsedBankMovement,
} from "./types";

export interface ParsedAmount {
  readonly sign: 1 | -1;
  readonly amount: string;
  readonly currency: string | null;
}

const ZERO = BigDecimal.fromBigInt(0n);

const DIACRITIC_MARKS_RE = /[\u0300-\u036f]/g;
const SPECIAL_SPACE_RE = /[\u00A0\u2007\u2009\u202F]/g;
const HORIZONTAL_WS_RE = /[ \t]+/g;
const TRAILING_DOT_RE = /\.$/;
const UPPER_ISO3_RE = /^[A-Z]{3}$/;
const NON_DIGIT_RE = /\D/g;
const LEADING_ZEROS_RE = /^0+/;
const LEADING_ZEROS_KEEP_ONE_RE = /^0+(?=\d)/;
const ALL_ZEROS_RE = /^0+$/;
const DIGITS_ONLY_RE = /^\d+$/;
const EU_BOTH_SEP_RE = /^\d{1,3}(?:\.\d{3})+,\d+$/;
const EN_BOTH_SEP_RE = /^\d{1,3}(?:,\d{3})+\.\d+$/;
const MULTI_COMMA_THOUSANDS_RE = /^\d{1,3}(?:,\d{3})+$/;
const MULTI_DOT_THOUSANDS_RE = /^\d{1,3}(?:\.\d{3})+$/;
const PREFIX_CURRENCY_RE = /^([A-Za-z\u010C\u010D]{2,3})\s+(.+)$/;
const SUFFIX_CURRENCY_RE = /^(.+?)\s*([A-Za-z\u010C\u010D]{2,3})\.?$/;
const TZ_NUMERIC_RE = /^([+-])(\d{2}):?(\d{2})$/;
const PAREN_COMMENT_RE = /\([^)]*\)/g;
const RFC2822_DATE_RE =
  /^(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s+([+-]\d{4}|[A-Za-z]{1,4})$/;
const DOT_DATE_RE = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\b|$)/;
const SLASH_OR_DASH_DATE_RE = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})(?:\b|$)/;
const ISO_TS_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T/;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/;
const HTML_ENTITY_RE = /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g;
const LINE_BREAK_RE = /\r\n|\r|\u2028|\u2029/g;
const STYLE_TAG_RE = /<style\b[^>]*>[\s\S]*?<\/style>/gi;
const SCRIPT_TAG_RE = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const BR_TAG_RE = /<br\s*\/?>/gi;
const BLOCK_CLOSE_TAG_RE = /<\/(?:tr|p|div|li|td|th|h[1-6]|section|article|table)\s*>/gi;
const ANY_HTML_TAG_RE = /<[^>]+>/g;
const BANK_CODE_SUFFIX_RE = /\/\d{4}$/;
const WHITESPACE_ALL_RE = /\s+/g;
const MASKED_ACCOUNT_RE = /^(\d+)\*+(\d+)$/;
const ANGLE_EMAIL_RE = /<([^>]+)>/;

const RFC2822_MONTHS: ReadonlyMap<string, number> = new Map([
  ["jan", 1],
  ["feb", 2],
  ["mar", 3],
  ["apr", 4],
  ["may", 5],
  ["jun", 6],
  ["jul", 7],
  ["aug", 8],
  ["sep", 9],
  ["oct", 10],
  ["nov", 11],
  ["dec", 12],
]);

const TZ_OFFSETS_MINUTES: ReadonlyMap<string, number> = new Map([
  ["utc", 0],
  ["gmt", 0],
  ["ut", 0],
  ["z", 0],
  ["cet", 60],
  ["cest", 120],
  ["est", -300],
  ["edt", -240],
  ["cst", -360],
  ["cdt", -300],
  ["mst", -420],
  ["mdt", -360],
  ["pst", -480],
  ["pdt", -420],
]);

const NAMED_HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["nbsp", " "],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["ndash", "–"],
  ["mdash", "—"],
  ["euro", "€"],
  ["copy", "©"],
]);

export const stripBom = (s: string): string => Str.replaceAll("\uFEFF", "")(s);

export const foldDiacritics = (s: string): string =>
  Fn.pipe(s, Str.normalize("NFD"), Str.replace(DIACRITIC_MARKS_RE, ""), Str.toLowerCase);

export const normalizeSpaces = (s: string): string =>
  Fn.pipe(
    stripBom(s),
    Str.replace(SPECIAL_SPACE_RE, " "),
    Str.replaceAll("\u034F", ""),
    Str.replace(HORIZONTAL_WS_RE, " "),
    Str.trim,
  );

export const normalizeCurrency = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined) return null;
  const cleaned = Str.replace(TRAILING_DOT_RE, "")(normalizeSpaces(raw));
  if (cleaned.length === 0) return null;
  if (foldDiacritics(cleaned) === "kc") return "CZK";
  const upper = Str.toUpperCase(cleaned);
  return UPPER_ISO3_RE.test(upper) ? upper : null;
};

export const normalizeVariableSymbol = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined) return null;
  const digits = Str.replace(NON_DIGIT_RE, "")(raw);
  if (digits.length === 0) return null;
  const stripped = Str.replace(LEADING_ZEROS_RE, "")(digits);
  if (stripped.length === 0 || stripped.length > 10) return null;
  return stripped;
};

export const normalizeOptionalSymbol = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined) return null;
  const digits = Str.replace(NON_DIGIT_RE, "")(raw);
  if (digits.length === 0 || ALL_ZEROS_RE.test(digits) || digits.length > 10) return null;
  return digits;
};

const padTwoDecimals = (intPart: string, fracPart: string): string => {
  const cleanInt = Str.replace(LEADING_ZEROS_KEEP_ONE_RE, "")(intPart);
  const normalizedInt = cleanInt.length === 0 ? "0" : cleanInt;
  if (fracPart.length === 0) return `${normalizedInt}.00`;
  if (fracPart.length === 1) return `${normalizedInt}.${fracPart}0`;
  return `${normalizedInt}.${fracPart}`;
};

const parseNumericBothSeparators = (compact: string): string | null => {
  const lastComma = Option.getOrElse(Str.lastIndexOf(",")(compact), () => -1);
  const lastDot = Option.getOrElse(Str.lastIndexOf(".")(compact), () => -1);
  if (lastComma > lastDot) {
    if (!EU_BOTH_SEP_RE.test(compact)) return null;
    const parts = Str.split(",")(Str.replaceAll(".", "")(compact));
    return padTwoDecimals(parts[0] ?? "", parts[1] ?? "");
  }
  if (!EN_BOTH_SEP_RE.test(compact)) return null;
  const parts = Str.split(".")(Str.replaceAll(",", "")(compact));
  return padTwoDecimals(parts[0] ?? "", parts[1] ?? "");
};

const parseNumericSingleSeparator = (
  compact: string,
  sep: "," | ".",
  hadSpaces: boolean,
): string | null => {
  const parts = Str.split(sep)(compact);
  if (parts.length > 2) {
    const pattern = sep === "," ? MULTI_COMMA_THOUSANDS_RE : MULTI_DOT_THOUSANDS_RE;
    return pattern.test(compact) ? padTwoDecimals(Str.replaceAll(sep, "")(compact), "") : null;
  }
  const intPart = parts[0] ?? "";
  const fracPart = parts[1] ?? "";
  if (!(DIGITS_ONLY_RE.test(intPart) && DIGITS_ONLY_RE.test(fracPart))) return null;
  const isThousands =
    !hadSpaces && fracPart.length === 3 && intPart.length <= 3 && !Str.startsWith("0")(intPart);
  if (isThousands) return padTwoDecimals(`${intPart}${fracPart}`, "");
  return padTwoDecimals(intPart, fracPart);
};

const parseUnsignedNumeric = (rawNum: string): string | null => {
  const trimmed = Str.trim(rawNum);
  if (trimmed.length === 0) return null;
  const hadSpaces = Str.includes(" ")(trimmed);
  const compact = Str.replaceAll(" ", "")(trimmed);
  const hasComma = Str.includes(",")(compact);
  const hasDot = Str.includes(".")(compact);
  if (hasComma && hasDot) return parseNumericBothSeparators(compact);
  if (hasComma) return parseNumericSingleSeparator(compact, ",", hadSpaces);
  if (hasDot) return parseNumericSingleSeparator(compact, ".", hadSpaces);
  return DIGITS_ONLY_RE.test(compact) ? padTwoDecimals(compact, "") : null;
};

interface ExtractedAmountParts {
  readonly sign: 1 | -1;
  readonly numeric: string;
  readonly currency: string | null;
}

const extractPrefixCurrency = (
  text: string,
): { readonly currency: string | null; readonly rest: string } => {
  const match = PREFIX_CURRENCY_RE.exec(text);
  if (match === null) return { currency: null, rest: text };
  const currency = normalizeCurrency(match[1]);
  if (currency === null) return { currency: null, rest: text };
  return { currency, rest: Str.trim(match[2] ?? "") };
};

const extractSuffixCurrency = (
  text: string,
): { readonly currency: string | null; readonly rest: string } => {
  const match = SUFFIX_CURRENCY_RE.exec(text);
  if (match === null) return { currency: null, rest: text };
  const currency = normalizeCurrency(match[2]);
  if (currency === null) return { currency: null, rest: text };
  return { currency, rest: Str.trim(match[1] ?? "") };
};

const consumeLeadingSign = (
  text: string,
): { readonly found: boolean; readonly sign: 1 | -1; readonly rest: string } => {
  if (Str.startsWith("-")(text))
    return { found: true, sign: -1, rest: Str.trim(Str.slice(1)(text)) };
  if (Str.startsWith("+")(text))
    return { found: true, sign: 1, rest: Str.trim(Str.slice(1)(text)) };
  return { found: false, sign: 1, rest: text };
};

const extractAmountParts = (normalized: string): ExtractedAmountParts | null => {
  const firstSign = consumeLeadingSign(normalized);
  const prefix = extractPrefixCurrency(firstSign.rest);
  const secondSign = consumeLeadingSign(prefix.rest);
  if (firstSign.found && secondSign.found) return null;
  const sign = secondSign.found ? secondSign.sign : firstSign.sign;
  if (prefix.currency !== null) {
    return { sign, numeric: secondSign.rest, currency: prefix.currency };
  }
  const suffix = extractSuffixCurrency(secondSign.rest);
  return { sign, numeric: suffix.rest, currency: suffix.currency };
};

export const parseCzechAmount = (raw: string): ParsedAmount | null => {
  const normalized = normalizeSpaces(raw);
  if (normalized.length === 0) return null;
  const parts = extractAmountParts(normalized);
  if (parts === null) return null;
  const amount = parseUnsignedNumeric(parts.numeric);
  if (amount === null) return null;
  return { sign: parts.sign, amount, currency: parts.currency };
};

export const isPositiveAmount = (amount: string): boolean =>
  Option.match(BigDecimal.fromString(amount), {
    onNone: () => false,
    onSome: (value) => BigDecimal.isGreaterThan(value, ZERO),
  });

export const formatSignedAmount = (parsed: ParsedAmount): string =>
  isPositiveAmount(parsed.amount) && parsed.sign === -1 ? `-${parsed.amount}` : parsed.amount;

export const amountsEqual = (pair: { readonly a: string; readonly b: string }): boolean => {
  const left = BigDecimal.fromString(pair.a);
  const right = BigDecimal.fromString(pair.b);
  if (Option.isNone(left) || Option.isNone(right)) return false;
  return BigDecimal.equals(left.value, right.value);
};

export const signedBalanceMatches = (check: {
  readonly prevBalance: string;
  readonly direction: "in" | "out";
  readonly amount: string;
  readonly nextBalance: string;
}): boolean => {
  const prev = BigDecimal.fromString(check.prevBalance);
  const delta = BigDecimal.fromString(check.amount);
  const next = BigDecimal.fromString(check.nextBalance);
  if (Option.isNone(prev) || Option.isNone(delta) || Option.isNone(next)) return false;
  const signedDelta = check.direction === "in" ? delta.value : BigDecimal.negate(delta.value);
  return prev.value.pipe(BigDecimal.sum(signedDelta), BigDecimal.equals(next.value));
};

const buildValidIsoDate = (year: number, month: number, day: number): string | null => {
  if (year < 1900 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  const yyyy = Str.padStart(4, "0")(String(year));
  const mm = Str.padStart(2, "0")(String(month));
  const dd = Str.padStart(2, "0")(String(day));
  return `${yyyy}-${mm}-${dd}`;
};

const parseIsoTimestampToPrague = (text: string): string | null => {
  const parsed = DateTime.make(text);
  if (Option.isNone(parsed)) return null;
  return parsed.value.pipe(DateTime.toEpochMillis, pragueDate);
};

const parseTzOffsetMinutes = (tzRaw: string): number | null => {
  const signMatch = TZ_NUMERIC_RE.exec(tzRaw);
  if (signMatch !== null) {
    const sign = signMatch[1] === "-" ? -1 : 1;
    const hours = Number(signMatch[2]);
    const mins = Number(signMatch[3]);
    if (hours > 23 || mins > 59) return null;
    return sign * (hours * 60 + mins);
  }
  return TZ_OFFSETS_MINUTES.get(Str.toLowerCase(tzRaw)) ?? null;
};

const parseRfc2822ToPrague = (text: string): string | null => {
  const cleaned = Str.trim(Str.replace(PAREN_COMMENT_RE, "")(text));
  const match = RFC2822_DATE_RE.exec(cleaned);
  if (match === null) return null;
  const day = Number(match[1]);
  const month = RFC2822_MONTHS.get(Str.toLowerCase(match[2] ?? ""));
  const year = Number(match[3]);
  const hours = Number(match[4]);
  const minutes = Number(match[5]);
  const seconds = match[6] !== undefined ? Number(match[6]) : 0;
  const tzMinutes = parseTzOffsetMinutes(match[7] ?? "");
  if (month === undefined || tzMinutes === null) return null;
  if (buildValidIsoDate(year, month, day) === null) return null;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const wallUtc = DateTime.make({
    year,
    month,
    day,
    hour: hours,
    minute: minutes,
    second: seconds,
  });
  if (Option.isNone(wallUtc)) return null;
  return pragueDate(DateTime.toEpochMillis(wallUtc.value) - tzMinutes * 60_000);
};

const parseDmyOrMdy = (
  text: string,
  formatHint: "dmy" | "mdy" | "iso" | undefined,
): string | null => {
  const dotMatch = DOT_DATE_RE.exec(text);
  if (dotMatch !== null) {
    return buildValidIsoDate(Number(dotMatch[3]), Number(dotMatch[2]), Number(dotMatch[1]));
  }
  const slashOrDash = SLASH_OR_DASH_DATE_RE.exec(text);
  if (slashOrDash !== null) {
    const first = Number(slashOrDash[1]);
    const second = Number(slashOrDash[3]);
    const year = Number(slashOrDash[4]);
    const isMdy = formatHint === "mdy" || (formatHint === undefined && slashOrDash[2] === "/");
    return isMdy ? buildValidIsoDate(year, first, second) : buildValidIsoDate(year, second, first);
  }
  return null;
};

export type DateFormatHint = "dmy" | "mdy" | "iso";

const parseDateToIsoImpl = (raw: string, formatHint?: DateFormatHint): string | null => {
  const text = normalizeSpaces(raw);
  if (text.length === 0) return null;
  if (ISO_TS_PREFIX_RE.test(text)) return parseIsoTimestampToPrague(text);
  const isoOnly = ISO_DATE_ONLY_RE.exec(text);
  if (isoOnly !== null) {
    return buildValidIsoDate(Number(isoOnly[1]), Number(isoOnly[2]), Number(isoOnly[3]));
  }
  if (formatHint !== "iso") {
    const parsed = parseDmyOrMdy(text, formatHint);
    if (parsed !== null) return parsed;
  }
  return parseRfc2822ToPrague(text);
};

export const parseDateToIso: {
  (formatHint?: DateFormatHint): (raw: string) => string | null;
  (raw: string, formatHint?: DateFormatHint): string | null;
} = Fn.dual(
  (args) =>
    args.length === 2 ||
    (args.length === 1 &&
      args[0] !== undefined &&
      args[0] !== "dmy" &&
      args[0] !== "mdy" &&
      args[0] !== "iso"),
  parseDateToIsoImpl,
);

const decodeNumericEntity = (rawCode: string, radix: 10 | 16): string => {
  const code = Number.parseInt(rawCode, radix);
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  return String.fromCodePoint(code);
};

const resolveEntityMatch = (match: RegExpExecArray): string => {
  const hex = match[1];
  if (hex !== undefined) return decodeNumericEntity(hex, 16);
  const dec = match[2];
  if (dec !== undefined) return decodeNumericEntity(dec, 10);
  const named = match[3];
  if (named !== undefined) {
    return NAMED_HTML_ENTITIES.get(Str.toLowerCase(named)) ?? match[0];
  }
  return match[0];
};

export const decodeHtmlEntities = (text: string): string => {
  const out: Array<string> = [];
  let cursor = 0;
  HTML_ENTITY_RE.lastIndex = 0;
  let match = HTML_ENTITY_RE.exec(text);
  while (match !== null) {
    if (match.index > cursor) out.push(Str.slice(cursor, match.index)(text));
    out.push(resolveEntityMatch(match));
    cursor = match.index + match[0].length;
    match = HTML_ENTITY_RE.exec(text);
  }
  if (cursor < text.length) out.push(Str.slice(cursor)(text));
  return Str.replaceAll("&amp;", "&")(Arr.join(out, ""));
};

export const splitPlainLines = (text: string): ReadonlyArray<string> => {
  const unified = Str.replace(LINE_BREAK_RE, "\n")(stripBom(text));
  return Fn.pipe(
    Str.split("\n")(unified),
    Arr.map(normalizeSpaces),
    Arr.filter((line) => line.length > 0),
  );
};

export const splitRawLinesPreserveEmpty = (text: string): ReadonlyArray<string> =>
  Fn.pipe(
    stripBom(text),
    Str.replace(LINE_BREAK_RE, "\n"),
    Str.split("\n"),
    Arr.map(normalizeSpaces),
  );

export const htmlToPlainLines = (html: string): ReadonlyArray<string> => {
  const withoutScripts = Fn.pipe(
    html,
    Str.replace(STYLE_TAG_RE, "\n"),
    Str.replace(SCRIPT_TAG_RE, "\n"),
    Str.replace(HTML_COMMENT_RE, ""),
  );
  const withBreaks = Fn.pipe(
    withoutScripts,
    Str.replace(BR_TAG_RE, "\n"),
    Str.replace(BLOCK_CLOSE_TAG_RE, "\n"),
    Str.replace(ANY_HTML_TAG_RE, ""),
  );
  return splitPlainLines(decodeHtmlEntities(withBreaks));
};

export const extractPreferredLines = (options: {
  readonly input: InboundEmailInput;
  readonly preferHtml: boolean;
}): ReadonlyArray<string> => {
  const { input, preferHtml } = options;
  const hasHtml = input.htmlBody !== null && Str.trim(input.htmlBody).length > 0;
  const hasText = input.textBody !== null && Str.trim(input.textBody).length > 0;
  if (preferHtml && hasHtml) return htmlToPlainLines(input.htmlBody);
  if (hasText) return splitPlainLines(input.textBody);
  if (hasHtml) return htmlToPlainLines(input.htmlBody);
  return [];
};

const accountNumberCandidates = (
  accountNumber: string | null | undefined,
): ReadonlyArray<string> => {
  if (accountNumber === null || accountNumber === undefined) return [];
  const trimmed = Str.trim(accountNumber);
  if (trimmed.length === 0) return [];
  const withoutBank = Str.replace(BANK_CODE_SUFFIX_RE, "")(trimmed);
  const fullDigits = Str.replace(NON_DIGIT_RE, "")(withoutBank);
  const candidates: Array<string> = [];
  if (fullDigits.length > 0) {
    candidates.push(fullDigits, Str.replace(LEADING_ZEROS_RE, "")(fullDigits));
  }
  const dashIdx = Str.indexOf("-")(withoutBank);
  if (Option.isSome(dashIdx)) {
    const baseDigits = Str.replace(NON_DIGIT_RE, "")(Str.slice(dashIdx.value + 1)(withoutBank));
    if (baseDigits.length > 0) {
      candidates.push(baseDigits, Str.replace(LEADING_ZEROS_RE, "")(baseDigits));
    }
  }
  return candidates;
};

const ibanCandidates = (iban: string | null | undefined): ReadonlyArray<string> => {
  if (iban === null || iban === undefined) return [];
  const compact = Str.toUpperCase(Str.replace(WHITESPACE_ALL_RE, "")(iban));
  if (compact.length < 14) return [];
  const bban = Str.replace(NON_DIGIT_RE, "")(Str.slice(8)(compact));
  if (bban.length === 0) return [];
  const baseTen = bban.length >= 10 ? Str.slice(-10)(bban) : bban;
  return [
    bban,
    Str.replace(LEADING_ZEROS_RE, "")(bban),
    baseTen,
    Str.replace(LEADING_ZEROS_RE, "")(baseTen),
  ];
};

const candidateMatchesMask = (candidate: string, prefix: string, suffix: string): boolean =>
  candidate.length >= prefix.length + suffix.length &&
  Str.startsWith(prefix)(candidate) &&
  Str.endsWith(suffix)(candidate);

export const maskedAccountMatches: {
  (
    accountNumber: string | null | undefined,
    iban: string | null | undefined,
  ): (masked: string) => boolean;
  (
    masked: string,
    accountNumber: string | null | undefined,
    iban: string | null | undefined,
  ): boolean;
} = Fn.dual(
  3,
  (
    masked: string,
    accountNumber: string | null | undefined,
    iban: string | null | undefined,
  ): boolean => {
    const cleaned = Str.replace(BANK_CODE_SUFFIX_RE, "")(normalizeSpaces(masked));
    const candidates = [...accountNumberCandidates(accountNumber), ...ibanCandidates(iban)];
    if (candidates.length === 0) return false;
    const maskMatch = MASKED_ACCOUNT_RE.exec(cleaned);
    if (maskMatch !== null) {
      const prefix = maskMatch[1] ?? "";
      const suffix = maskMatch[2] ?? "";
      return Arr.some(candidates, (candidate) => candidateMatchesMask(candidate, prefix, suffix));
    }
    const exactDigits = Str.replace(NON_DIGIT_RE, "")(cleaned);
    if (exactDigits.length === 0) return false;
    const stripped = Str.replace(LEADING_ZEROS_RE, "")(exactDigits);
    return Arr.some(candidates, (candidate) => candidate === exactDigits || candidate === stripped);
  },
);

export const extractSenderAddress = (fromAddress: string): string => {
  const angleMatch = ANGLE_EMAIL_RE.exec(fromAddress);
  const raw = angleMatch !== null ? (angleMatch[1] ?? "") : fromAddress;
  return Str.toLowerCase(Str.trim(raw));
};

export const extractSenderDomain = (fromAddress: string): string | null => {
  const address = extractSenderAddress(fromAddress);
  const atIdx = Str.lastIndexOf("@")(address);
  if (Option.isNone(atIdx) || atIdx.value <= 0 || atIdx.value === address.length - 1) return null;
  return Str.toLowerCase(Str.slice(atIdx.value + 1)(address));
};

export const unparseable = (args: {
  readonly bankProvider: BankProvider | null;
  readonly errorCode: string;
  readonly detail: string;
}): EmailParseOutcome => ({
  _tag: "Unparseable",
  bankProvider: args.bankProvider,
  errorCode: args.errorCode,
  detail: args.detail,
});

export const ignoredNonPayment = (args: {
  readonly bankProvider: BankProvider | null;
  readonly reason: string;
}): EmailParseOutcome => ({
  _tag: "IgnoredNonPayment",
  bankProvider: args.bankProvider,
  reason: args.reason,
});

export const parsedMovements = (args: {
  readonly bankProvider: BankProvider;
  readonly movements: ReadonlyArray<ParsedBankMovement>;
}): EmailParseOutcome => ({
  _tag: "ParsedMovements",
  bankProvider: args.bankProvider,
  movements: args.movements,
});
