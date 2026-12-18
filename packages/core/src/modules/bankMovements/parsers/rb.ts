import * as Str from "effect/String";
import type { EmailParseOutcome, InboundEmailInput } from "./types";
import {
  extractPreferredLines,
  foldDiacritics,
  formatSignedAmount,
  ignoredNonPayment,
  isPositiveAmount,
  normalizeOptionalSymbol,
  normalizeSpaces,
  normalizeVariableSymbol,
  parseCzechAmount,
  parseDateToIso,
  parsedMovements,
  unparseable,
} from "./util";

const LABEL_INLINE_RE = /^([^:]+):\s*(.*)$/;
const RB_DOMESTIC_ACCOUNT_RE = /^([0-9-]+\/\d{4})\s*(.*)$/;
const RB_IBAN_ACCOUNT_RE = /^([A-Z]{2}\d{2}[A-Z0-9]{10,30})\s*(.*)$/i;

const KNOWN_RB_LABELS: ReadonlySet<string> = new Set([
  "datum a cas",
  "na ucet",
  "z uctu",
  "ucet",
  "debetni karta",
  "castka v mene uctu",
  "puvodni castka a mena",
  "kurz",
  "kategorie pohybu",
  "typ pohybu",
  "variabilni symbol",
  "konstantni symbol",
  "specificky symbol",
  "zprava pro prijemce",
  "zprava pro platce",
  "detaily",
  "disponibilni zustatek po pohybu",
]);

export const parseRbEmail = (input: InboundEmailInput): EmailParseOutcome => {
  const lines = extractPreferredLines({ input, preferHtml: true });
  if (lines.length === 0) {
    return unparseable({
      bankProvider: "rb",
      errorCode: "empty_body",
      detail: "Raiffeisenbank email body is empty.",
    });
  }
  const extracted = extractRbFields(lines);
  if (!extracted.map.has("castka v mene uctu") && extracted.openingDirection === null) {
    return ignoredNonPayment({ bankProvider: "rb", reason: "rb_non_payment_notice" });
  }
  return buildRbMovement(input, extracted.map, extracted.openingDirection);
};

const stripColon = (s: string): string =>
  Str.endsWith(":")(s) ? Str.trim(Str.slice(0, -1)(s)) : s;

const isRbLabelLine = (line: string): boolean =>
  KNOWN_RB_LABELS.has(foldDiacritics(stripColon(line)));

const detectOpeningDirection = (folded: string): "in" | "out" | null => {
  if (Str.includes("prichozi platba")(folded) || Str.includes("prichozi transakce")(folded)) {
    return "in";
  }
  if (
    Str.includes("odchozi platba")(folded) ||
    Str.includes("odchozi karetni transakce")(folded) ||
    Str.includes("odchozi transakce")(folded)
  ) {
    return "out";
  }
  return null;
};

const recordRbKv = (
  map: Map<string, string>,
  lines: ReadonlyArray<string>,
  index: number,
): void => {
  const line = lines[index] ?? "";
  const kv = LABEL_INLINE_RE.exec(line);
  if (kv !== null) {
    const key = foldDiacritics(kv[1] ?? "");
    const value = normalizeSpaces(kv[2] ?? "");
    if (KNOWN_RB_LABELS.has(key) && !map.has(key) && value.length > 0) {
      map.set(key, value);
      return;
    }
  }
  const bareKey = foldDiacritics(stripColon(line));
  if (!KNOWN_RB_LABELS.has(bareKey) || map.has(bareKey)) return;
  const nextLine = lines[index + 1];
  if (nextLine !== undefined && !isRbLabelLine(nextLine)) {
    map.set(bareKey, normalizeSpaces(nextLine));
  }
};

const extractRbFields = (
  lines: ReadonlyArray<string>,
): {
  readonly map: ReadonlyMap<string, string>;
  readonly openingDirection: "in" | "out" | null;
} => {
  const map = new Map<string, string>();
  let openingDirection: "in" | "out" | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (openingDirection === null) {
      openingDirection = detectOpeningDirection(foldDiacritics(line));
    }
    recordRbKv(map, lines, i);
  }
  return { map, openingDirection };
};

export const splitRbAccountAndName = (
  raw: string | undefined,
): { readonly account: string | null; readonly name: string | null } => {
  if (raw === undefined) return { account: null, name: null };
  const trimmed = normalizeSpaces(raw);
  if (trimmed.length === 0) return { account: null, name: null };
  const domestic = RB_DOMESTIC_ACCOUNT_RE.exec(trimmed);
  if (domestic !== null) {
    const name = normalizeSpaces(domestic[2] ?? "");
    return { account: domestic[1] ?? null, name: name.length > 0 ? name : null };
  }
  const iban = RB_IBAN_ACCOUNT_RE.exec(trimmed);
  if (iban !== null) {
    const name = normalizeSpaces(iban[2] ?? "");
    return { account: iban[1] ?? null, name: name.length > 0 ? name : null };
  }
  return { account: null, name: trimmed };
};

const resolveRbBookedOn = (
  input: InboundEmailInput,
  map: ReadonlyMap<string, string>,
): string | null => {
  const dateRaw = map.get("datum a cas");
  if (dateRaw !== undefined) {
    const parsed = parseDateToIso(dateRaw, "dmy");
    if (parsed !== null) return parsed;
  }
  return input.date !== null ? parseDateToIso(input.date) : null;
};

const assembleRbMovement = (args: {
  readonly map: ReadonlyMap<string, string>;
  readonly direction: "in" | "out";
  readonly amount: string;
  readonly currency: string;
  readonly bookedOn: string;
}): EmailParseOutcome => {
  const counterpartyRaw =
    args.direction === "in" ? args.map.get("z uctu") : args.map.get("na ucet");
  const counterparty = splitRbAccountAndName(counterpartyRaw);
  const balanceRaw = args.map.get("disponibilni zustatek po pohybu");
  const parsedBalance = balanceRaw !== undefined ? parseCzechAmount(balanceRaw) : null;
  const message =
    args.map.get("zprava pro prijemce") ??
    args.map.get("zprava pro platce") ??
    args.map.get("detaily") ??
    null;
  return parsedMovements({
    bankProvider: "rb",
    movements: [
      {
        bankProvider: "rb",
        direction: args.direction,
        amount: args.amount,
        currency: args.currency,
        bookedOn: args.bookedOn,
        variableSymbol: normalizeVariableSymbol(args.map.get("variabilni symbol")),
        constantSymbol: normalizeOptionalSymbol(args.map.get("konstantni symbol")),
        specificSymbol: normalizeOptionalSymbol(args.map.get("specificky symbol")),
        counterpartyAccount: counterparty.account,
        counterpartyName: counterparty.name,
        message,
        providerRef: null,
        balanceAfter: parsedBalance !== null ? formatSignedAmount(parsedBalance) : null,
        blockIndex: 0,
        autoMatchBlockedReason: null,
      },
    ],
  });
};

const buildRbMovement = (
  input: InboundEmailInput,
  map: ReadonlyMap<string, string>,
  openingDirection: "in" | "out" | null,
): EmailParseOutcome => {
  const amountRaw = map.get("castka v mene uctu");
  const parsedAmount = amountRaw !== undefined ? parseCzechAmount(amountRaw) : null;
  if (
    parsedAmount === null ||
    parsedAmount.currency === null ||
    !isPositiveAmount(parsedAmount.amount)
  ) {
    return unparseable({
      bankProvider: "rb",
      errorCode: "invalid_amount",
      detail: "Could not parse Raiffeisenbank Částka v měně účtu.",
    });
  }
  const amountDir: "in" | "out" = parsedAmount.sign === -1 ? "out" : "in";
  if (openingDirection !== null && openingDirection !== amountDir) {
    return unparseable({
      bankProvider: "rb",
      errorCode: "direction_mismatch",
      detail: "Raiffeisenbank opening direction contradicts amount sign.",
    });
  }
  const bookedOn = resolveRbBookedOn(input, map);
  if (bookedOn === null) {
    return unparseable({
      bankProvider: "rb",
      errorCode: "missing_date",
      detail: "Could not determine Raiffeisenbank booking date.",
    });
  }
  return assembleRbMovement({
    map,
    direction: amountDir,
    amount: parsedAmount.amount,
    currency: parsedAmount.currency,
    bookedOn,
  });
};
