import * as Str from "effect/String";
import { parseAirBankEmail } from "./airbank";
import { parseCsasEmail } from "./csas";
import { parseCsobEmail } from "./csob";
import { parseFioEmail } from "./fio";
import { parseForwardingConfirmation } from "./forwarding";
import { parseKbEmail } from "./kb";
import { parseMonetaEmail } from "./moneta";
import { parseRbEmail } from "./rb";
import {
  type BankProvider,
  bankProviderForDomain,
  type EmailParseOutcome,
  type InboundEmailInput,
} from "./types";
import { extractSenderDomain, foldDiacritics, unparseable } from "./util";

export { parseAirBankEmail } from "./airbank";
export { parseCsasEmail } from "./csas";
export { parseCsobEmail } from "./csob";
export { parseFioEmail } from "./fio";
export { parseForwardingConfirmation } from "./forwarding";
export { parseKbEmail } from "./kb";
export { parseMonetaEmail } from "./moneta";
export { parseRbEmail } from "./rb";
export type {
  BankProvider,
  EmailParseOutcome,
  InboundEmailInput,
  ParsedBankMovement,
  ParsedForwardingConfirmation,
} from "./types";
export {
  BANK_PROVIDERS,
  bankProviderForDomain,
  isKnownBankDomain,
  KNOWN_BANK_DOMAINS,
} from "./types";
export type { ParsedAmount } from "./util";
export {
  htmlToPlainLines,
  maskedAccountMatches,
  normalizeVariableSymbol,
  parseCzechAmount,
  parseDateToIso,
  stripBom,
} from "./util";

const dispatchProvider = (provider: BankProvider, input: InboundEmailInput): EmailParseOutcome => {
  switch (provider) {
    case "fio":
      return parseFioEmail(input);
    case "airbank":
      return parseAirBankEmail(input);
    case "csas":
      return parseCsasEmail(input);
    case "csob":
      return parseCsobEmail(input);
    case "kb":
      return parseKbEmail(input);
    case "rb":
      return parseRbEmail(input);
    case "moneta":
      return parseMonetaEmail(input);
  }
};

const detectBySubject = (subj: string): BankProvider | null => {
  if (
    Str.includes("fio banka")(subj) ||
    Str.includes("prijem na konte")(subj) ||
    Str.includes("vydaj na konte")(subj)
  ) {
    return "fio";
  }
  if (Str.includes("zvyseni zustatku")(subj) || Str.includes("snizeni zustatku")(subj)) {
    return "airbank";
  }
  if (Str.includes("ceb info")(subj) || Str.includes("moje info - avizo")(subj)) {
    return "csob";
  }
  if (Str.includes("servisni zprava:")(subj) || Str.includes("oznameni o platbach")(subj)) {
    return "kb";
  }
  if (Str.includes("pohyb na ucte")(subj)) return "rb";
  if (Str.includes("prisly penize")(subj) || Str.includes("odesly penize")(subj)) return "moneta";
  if (Str.includes("prisla platba")(subj) || Str.includes("odesla platba")(subj)) return "csas";
  return null;
};

const detectByBody = (body: string): BankProvider | null => {
  if (Str.includes("fio banka")(body) || Str.includes("id pokynu:")(body)) return "fio";
  if (Str.includes("/3030")(body) && Str.includes("kod transakce:")(body)) return "airbank";
  if (Str.includes("vase ceska sporitelna")(body)) return "csas";
  if (Str.includes("csob ceb")(body) || Str.includes("vase csob")(body)) return "csob";
  if (Str.includes("komercni banka")(body) || Str.includes("prijali jsme platbu")(body))
    return "kb";
  if (Str.includes("/5500")(body) && Str.includes("castka v mene uctu")(body)) return "rb";
  if (Str.includes("moneta")(body) && Str.includes("disponibilni zustatek")(body)) return "moneta";
  return null;
};

const detectHeuristicProvider = (input: InboundEmailInput): BankProvider | null => {
  const bySubject = detectBySubject(foldDiacritics(input.subject));
  if (bySubject !== null) return bySubject;
  const rawBody = `${input.textBody ?? ""}\n${input.htmlBody ?? ""}`;
  return detectByBody(foldDiacritics(rawBody));
};

export const parseBankEmail = (input: InboundEmailInput): EmailParseOutcome => {
  const forwarding = parseForwardingConfirmation(input);
  if (forwarding !== null) return forwarding;

  const domain = extractSenderDomain(input.fromAddress);
  if (domain !== null) {
    const provider = bankProviderForDomain(domain);
    if (provider !== null) return dispatchProvider(provider, input);
  }

  const heuristic = detectHeuristicProvider(input);
  if (heuristic !== null) return dispatchProvider(heuristic, input);

  return unparseable({
    bankProvider: null,
    errorCode: "unknown_bank",
    detail: "Email sender, subject, and body did not match any supported Czech bank.",
  });
};
