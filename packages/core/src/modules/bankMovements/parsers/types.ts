import * as Arr from "effect/Array";
import * as Str from "effect/String";

export type BankProvider = "fio" | "airbank" | "csas" | "csob" | "kb" | "rb" | "moneta";

export const BANK_PROVIDERS: ReadonlyArray<BankProvider> = [
  "fio",
  "airbank",
  "csas",
  "csob",
  "kb",
  "rb",
  "moneta",
] as const;

export const KNOWN_BANK_DOMAINS: Readonly<Record<BankProvider, ReadonlyArray<string>>> = {
  fio: ["fio.cz"],
  airbank: ["airbank.cz"],
  csas: ["csas.cz"],
  csob: ["csob.cz"],
  kb: ["kb.cz", "kbinfo.cz"],
  rb: ["rb.cz"],
  moneta: ["moneta.cz"],
} as const;

const DOMAIN_TO_PROVIDER: ReadonlyMap<string, BankProvider> = new Map(
  Arr.flatMap(BANK_PROVIDERS, (provider) =>
    Arr.map(KNOWN_BANK_DOMAINS[provider], (domain) => [domain, provider] as const),
  ),
);

const normalizeDomain = (domain: string): string => {
  const lowered = Str.toLowerCase(Str.trim(domain));
  return Str.endsWith(".")(lowered) ? Str.slice(0, -1)(lowered) : lowered;
};

export const bankProviderForDomain = (domain: string): BankProvider | null =>
  DOMAIN_TO_PROVIDER.get(normalizeDomain(domain)) ?? null;

export const isKnownBankDomain = (domain: string): boolean =>
  bankProviderForDomain(domain) !== null;

export interface InboundEmailInput {
  readonly messageId: string | null;
  readonly fromAddress: string;
  readonly subject: string;
  readonly date: string | null;
  readonly textBody: string | null;
  readonly htmlBody: string | null;
  readonly accountHint?: {
    readonly accountNumber?: string | null;
    readonly iban?: string | null;
    readonly currency?: string | null;
  };
}

export interface ParsedBankMovement {
  readonly bankProvider: BankProvider;
  readonly direction: "in" | "out";
  readonly amount: string;
  readonly currency: string;
  readonly bookedOn: string;
  readonly variableSymbol: string | null;
  readonly constantSymbol: string | null;
  readonly specificSymbol: string | null;
  readonly counterpartyAccount: string | null;
  readonly counterpartyName: string | null;
  readonly message: string | null;
  readonly providerRef: string | null;
  readonly balanceAfter: string | null;
  readonly blockIndex: number;
  readonly autoMatchBlockedReason: "ambiguous_vs_in_description" | null;
}

export interface ParsedForwardingConfirmation {
  readonly provider: "gmail";
  readonly requesterEmail: string | null;
  readonly confirmationCode: string | null;
  readonly approveUrl: string | null;
}

export type EmailParseOutcome =
  | {
      readonly _tag: "ParsedMovements";
      readonly bankProvider: BankProvider;
      readonly movements: ReadonlyArray<ParsedBankMovement>;
    }
  | {
      readonly _tag: "ForwardingConfirmation";
      readonly confirmation: ParsedForwardingConfirmation;
    }
  | {
      readonly _tag: "IgnoredNonPayment";
      readonly bankProvider: BankProvider | null;
      readonly reason: string;
    }
  | {
      readonly _tag: "Unparseable";
      readonly bankProvider: BankProvider | null;
      readonly errorCode: string;
      readonly detail: string;
    };
