import { IsoDate, type LineId } from "@kvitbit/domain/contract";
import { parseIsoDate } from "@kvitbit/ui-port/format";
import * as BigDecimal from "effect/BigDecimal";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import type { LocalCopy } from "../../i18n/i18n-context";
import { type LineItemView, parseDecimalInput } from "./codecs";

export interface CreditNoteFormValues {
  readonly reason: string;
  readonly correctedOn?: IsoDate;
  readonly lines:
    | "full"
    | ReadonlyArray<{
        readonly line: LineId;
        readonly quantity?: BigDecimal.BigDecimal;
      }>;
}

function selectedCreditNoteLines(
  mode: "full" | "partial",
  lines: ReadonlyArray<LineItemView>,
  quantities: Readonly<Record<string, string>>,
): CreditNoteFormValues["lines"] | null {
  if (mode === "full") return "full";

  const selected: Array<{ readonly line: LineId; readonly quantity: BigDecimal.BigDecimal }> = [];
  for (const line of lines) {
    const parsed = parseDecimalInput(quantities[line.id] ?? "");
    if (parsed !== null && BigDecimal.isGreaterThan(parsed, BigDecimal.fromBigInt(0n))) {
      selected.push({ line: line.id, quantity: parsed });
    }
  }
  return selected.length === 0 ? null : selected;
}

export const creditNoteErrorCopy = {
  reason: {
    cs: "Zadejte důvod opravy.",
    en: "Enter a correction reason.",
    pl: "Wpisz przyczynę korekty.",
    sk: "Zadajte dôvod opravy.",
    uk: "Введіть причину коригування.",
    vi: "Nhập lý do điều chỉnh.",
  },
  date: {
    cs: "Použijte datum RRRR-MM-DD.",
    en: "Use YYYY-MM-DD date format.",
    pl: "Wpisz datę w formacie RRRR-MM-DD.",
    sk: "Zadajte dátum vo formáte RRRR-MM-DD.",
    uk: "Введіть дату у форматі РРРР-ММ-ДД.",
    vi: "Nhập ngày theo định dạng YYYY-MM-DD.",
  },
  lines: {
    cs: "Vyberte alespoň jednu položku s kladným množstvím.",
    en: "Enter a positive quantity on at least one line.",
    pl: "Wpisz dodatnią ilość w co najmniej jednej pozycji.",
    sk: "Zadajte kladné množstvo aspoň pri jednej položke.",
    uk: "Введіть додатну кількість принаймні в одній позиції.",
    vi: "Nhập số lượng dương cho ít nhất một mục.",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

export function creditNoteValues({
  reason,
  correctedOn,
  mode,
  parsedLines,
  quantities,
}: {
  reason: string;
  correctedOn: string;
  mode: "full" | "partial";
  parsedLines: ReadonlyArray<LineItemView>;
  quantities: Readonly<Record<string, string>>;
}): Result.Result<CreditNoteFormValues, keyof typeof creditNoteErrorCopy> {
  const trimmedReason = Str.trim(reason);
  if (trimmedReason === "") return Result.fail("reason");

  const hasCorrectedOn = Str.trim(correctedOn) !== "";
  if (hasCorrectedOn && parseIsoDate(correctedOn) === undefined) return Result.fail("date");

  const base = { reason: trimmedReason };
  const values = hasCorrectedOn ? { ...base, correctedOn: IsoDate.make(correctedOn) } : base;
  const lines = selectedCreditNoteLines(mode, parsedLines, quantities);
  if (lines === null) return Result.fail("lines");
  return Result.succeed({ ...values, lines });
}
