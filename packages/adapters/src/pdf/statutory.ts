/**
 * Statutory titles and notes printed on documents (core-ports 5.4, wording from
 * docs/research/czech-invoicing-specs.md section 1). Czech strings marked statutory are the
 * exact legal wording; other languages are product translations, not official ones.
 */

import {
  type DocumentKind,
  type Locale,
  type Localized,
  localizeRegisterEntry,
  type TaxRegime,
  type VatTreatment,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";

export type StatutoryNoteCode =
  | "not_tax_document"
  | "regime.non_vat_payer"
  | "regime.identified_person"
  | "reverse_charge"
  | "exempt_intra_eu_goods"
  | "register_entry";

export interface PrintedNote {
  readonly code: StatutoryNoteCode | (string & {});
  readonly text: string;
}

type Texts = Localized<string>;

type TitleBase = Exclude<DocumentKind, "proforma"> | "final";
type TitleKey = TitleBase | `${TitleBase}_tax` | "proforma";

// New-locale wording follows packages/core/src/engines/statutory.ts where the concept matches.
const TITLES: Readonly<Record<TitleKey, Texts>> = {
  invoice_tax: {
    cs: "Faktura – daňový doklad",
    en: "Invoice – tax document",
    pl: "Faktura – dokument podatkowy",
    sk: "Faktúra – daňový doklad",
    uk: "Рахунок-фактура – податковий документ",
    vi: "Hóa đơn – chứng từ thuế",
  },
  invoice: {
    cs: "Faktura",
    en: "Invoice",
    pl: "Faktura",
    sk: "Faktúra",
    uk: "Рахунок-фактура",
    vi: "Hóa đơn",
  },
  final_tax: {
    cs: "Faktura – vyúčtování záloh",
    en: "Final settlement invoice",
    pl: "Faktura końcowa – rozliczenie zaliczek",
    sk: "Faktúra – vyúčtovanie záloh",
    uk: "Рахунок-фактура – остаточний розрахунок авансів",
    vi: "Hóa đơn – quyết toán tiền tạm ứng",
  },
  final: {
    cs: "Vyúčtovací faktura",
    en: "Final invoice",
    pl: "Faktura końcowa",
    sk: "Vyúčtovacia faktúra",
    uk: "Остаточний рахунок-фактура",
    vi: "Hóa đơn quyết toán",
  },
  proforma: {
    cs: "Zálohová faktura",
    en: "Proforma invoice",
    pl: "Faktura proforma",
    sk: "Zálohová faktúra",
    uk: "Рахунок-проформа",
    vi: "Hóa đơn chiếu lệ",
  },
  payment_tax_document_tax: {
    cs: "Daňový doklad k přijaté platbě",
    en: "Payment tax document",
    pl: "Dokument podatkowy do otrzymanej płatności",
    sk: "Daňový doklad k prijatej platbe",
    uk: "Податковий документ до отриманого платежу",
    vi: "Chứng từ thuế cho khoản thanh toán đã nhận",
  },
  payment_tax_document: {
    cs: "Potvrzení o přijaté platbě",
    en: "Payment receipt",
    pl: "Potwierdzenie otrzymanej płatności",
    sk: "Potvrdenie o prijatej platbe",
    uk: "Квитанція про отриманий платіж",
    vi: "Biên nhận khoản thanh toán đã nhận",
  },
  credit_note_tax: {
    cs: "Opravný daňový doklad",
    en: "Credit note – corrective tax document",
    pl: "Faktura korygująca",
    sk: "Opravný daňový doklad",
    uk: "Коригувальний податковий документ",
    vi: "Hóa đơn điều chỉnh",
  },
  credit_note: {
    cs: "Dobropis",
    en: "Credit note",
    pl: "Faktura korygująca",
    sk: "Dobropis",
    uk: "Коригувальний документ",
    vi: "Hóa đơn điều chỉnh",
  },
};

/** Document title. A Final Invoice is an `invoice` that settles advances (`final: true`). */
export const statutoryTitle = (input: {
  readonly kind: DocumentKind;
  readonly taxDocument: boolean;
  readonly final: boolean;
  readonly language: Locale;
}): string => {
  const base = input.kind === "invoice" && input.final ? "final" : input.kind;
  if (base === "proforma") return TITLES.proforma[input.language];
  const key: TitleKey = input.taxDocument ? `${base}_tax` : base;
  return TITLES[key][input.language];
};

const NOTES: Readonly<Record<Exclude<StatutoryNoteCode, "register_entry">, Texts>> = {
  not_tax_document: {
    cs: "Nejedná se o daňový doklad.",
    en: "This is not a tax document.",
    pl: "To nie jest dokument podatkowy.",
    sk: "Nejde o daňový doklad.",
    uk: "Цей документ не є податковим документом.",
    vi: "Đây không phải là chứng từ thuế.",
  },
  "regime.non_vat_payer": {
    cs: "Dodavatel není plátcem DPH.",
    en: "The supplier is not a VAT payer.",
    pl: "Sprzedawca nie jest czynnym podatnikiem VAT.",
    sk: "Dodávateľ nie je platiteľom DPH.",
    uk: "Постачальник не є платником ПДВ.",
    vi: "Nhà cung cấp không phải là đối tượng nộp thuế GTGT.",
  },
  "regime.identified_person": {
    cs: "Dodavatel je identifikovanou osobou k DPH; není plátcem DPH.",
    en: "The supplier is an identified person for Czech VAT purposes and is not a VAT payer.",
    pl: "Sprzedawca jest osobą zidentyfikowaną do celów czeskiego VAT i nie jest czynnym podatnikiem VAT.",
    sk: "Dodávateľ je identifikovanou osobou na účely českej DPH; nie je platiteľom DPH.",
    uk: "Постачальник є ідентифікованою особою для цілей чеського ПДВ і не є платником ПДВ.",
    vi: "Nhà cung cấp là người được định danh cho mục đích thuế GTGT của Séc và không phải là đối tượng nộp thuế GTGT.",
  },
  // §29(2)(c) exact wording; "Reverse charge" is Art. 226(11a) of Directive 2006/112/EC, which
  // pl and sk print in their language versions while uk and vi keep the English term.
  reverse_charge: {
    cs: "Daň odvede zákazník.",
    en: "Reverse charge.",
    pl: "Odwrotne obciążenie",
    sk: "Prenesenie daňovej povinnosti",
    uk: "Зворотне оподаткування (reverse charge)",
    vi: "Bên mua kê khai và nộp thuế (reverse charge)",
  },
  exempt_intra_eu_goods: {
    cs: "Osvobozeno od DPH podle § 64 zákona č. 235/2004 Sb.",
    en: "VAT-exempt intra-Community supply under Article 138 of Directive 2006/112/EC.",
    pl: "Wewnątrzwspólnotowa dostawa towarów zwolniona z VAT na podstawie art. 138 dyrektywy 2006/112/WE.",
    sk: "Dodanie tovaru do iného členského štátu oslobodené od DPH podľa článku 138 smernice 2006/112/ES.",
    uk: "Звільнене від ПДВ постачання товарів у межах Співтовариства відповідно до статті 138 Директиви 2006/112/ЄС.",
    vi: "Cung cấp hàng hóa nội Cộng đồng được miễn thuế GTGT theo Điều 138 Chỉ thị 2006/112/EC.",
  },
};

/** Notes in print order: tax-document status, regime, line treatments, §435 register entry. */
export const statutoryNotes = (input: {
  readonly kind: DocumentKind;
  readonly regime: TaxRegime;
  readonly treatments: ReadonlySet<VatTreatment>;
  readonly issuerRegisterEntry: string | null;
  readonly language: Locale;
}): ReadonlyArray<PrintedNote> => {
  const codes: Array<Exclude<StatutoryNoteCode, "register_entry">> = [];
  if (input.kind === "proforma") codes.push("not_tax_document");
  if (input.regime === "non_vat_payer") codes.push("regime.non_vat_payer");
  if (input.regime === "identified_person") codes.push("regime.identified_person");
  if (input.treatments.has("reverse_charge")) codes.push("reverse_charge");
  if (input.treatments.has("exempt_intra_eu_goods")) codes.push("exempt_intra_eu_goods");
  const notes: Array<PrintedNote> = Arr.map(codes, (code) => ({
    code,
    text: NOTES[code][input.language],
  }));
  const register = localizeRegisterEntry(input.issuerRegisterEntry, input.language);
  if (register !== null) {
    notes.push({ code: "register_entry", text: register });
  }
  return notes;
};
