import { BankAccountId, type BankAccountView, CurrencyCode } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export interface BankAccountData {
  readonly id: BankAccountId;
  readonly name: string | null;
  readonly iban: string;
  readonly bic: string | null;
  readonly currency: CurrencyCode;
  readonly isDefault: boolean;
  readonly revision: number;
}

const RecordSchema = Schema.Record(Schema.String, Schema.Unknown);
const toRecord = Fn.flow(
  Schema.decodeUnknownOption(RecordSchema),
  Option.getOrElse((): typeof RecordSchema.Type => ({})),
);
const text = Schema.decodeUnknownOption(Schema.String);
const boolean = Schema.decodeUnknownOption(Schema.Boolean);
const integer = Schema.decodeUnknownOption(Schema.Int);
const currency = Schema.decodeUnknownOption(CurrencyCode);
const bankAccountId = Schema.decodeUnknownResult(BankAccountId);
const czk = CurrencyCode.make("CZK");
const optText = (value: ReturnType<typeof toRecord>[string]): string | null =>
  Option.getOrNull(text(value));

/** Safely extracts the concrete fields from an opaque `BankAccountView`. */
export const parseBankAccountView = (raw: BankAccountView) => {
  const r = toRecord(raw);
  return bankAccountId(r["id"]).pipe(
    Result.map(
      (id): BankAccountData => ({
        id,
        name: optText(r["name"]),
        iban: Option.getOrElse(text(r["iban"]), () => ""),
        bic: optText(r["bic"]),
        currency: Option.getOrElse(currency(r["currency"]), () => czk),
        isDefault: Option.getOrElse(boolean(r["isDefault"]), () => false),
        revision: Option.getOrElse(integer(r["revision"]), () => 1),
      }),
    ),
  );
};
