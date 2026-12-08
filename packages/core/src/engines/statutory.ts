/**
 * StatutoryText (core-ports 5.4): document titles and statutory notes, fixed data per Locale.
 * Wording follows docs/research/czech-invoicing-specs.md §1: "Daň odvede zákazník." is the
 * exact §29(2)(c) text and "Reverse charge" the Directive's Art. 226(11a) wording; the other
 * Czech lines are the recommended clarity texts; other languages are product translations.
 */

import type {
  DocumentKind,
  Locale,
  Localized,
  StatutoryNote,
  TaxRegime,
  VatTreatment,
} from "@kvitbit/domain/contract";
import { localizeRegisterEntry, StatutoryCode } from "@kvitbit/domain/contract";

export type { StatutoryNote } from "@kvitbit/domain/contract";

/** Note codes (the domain's `StatutoryCode` is an opaque placeholder; these are its values). */
export const STATUTORY_CODES = [
  "proforma_not_tax_document",
  "not_vat_payer",
  "identified_person",
  "reverse_charge",
  "exempt_intra_eu_goods",
  "commercial_register",
] as const;
export type StatutoryCodeValue = (typeof STATUTORY_CODES)[number];

const PROFORMA_TITLE: Localized<string> = {
  cs: "Zálohová faktura",
  en: "Proforma invoice",
  pl: "Faktura proforma",
  sk: "Zálohová faktúra",
  uk: "Рахунок-проформа",
  vi: "Hóa đơn chiếu lệ",
};

type Text = Localized<string>;

const NOTES: Readonly<Record<Exclude<StatutoryCodeValue, "commercial_register">, Text>> = {
  proforma_not_tax_document: {
    cs: "Nejedná se o daňový doklad.",
    en: "This is not a tax document.",
    pl: "To nie jest dokument podatkowy.",
    sk: "Nejde o daňový doklad.",
    uk: "Цей документ не є податковим документом.",
    vi: "Đây không phải là chứng từ thuế.",
  },
  not_vat_payer: {
    cs: "Dodavatel není plátcem DPH.",
    en: "The supplier is not a VAT payer.",
    pl: "Dostawca nie jest czynnym podatnikiem VAT.",
    sk: "Dodávateľ nie je platiteľom DPH.",
    uk: "Постачальник не є платником ПДВ.",
    vi: "Nhà cung cấp không phải là đối tượng nộp thuế GTGT.",
  },
  identified_person: {
    cs: "Dodavatel je identifikovanou osobou k DPH; není plátcem DPH.",
    en: "The supplier is an identified person for Czech VAT purposes and is not a VAT payer.",
    pl: "Dostawca jest osobą zidentyfikowaną do celów czeskiego VAT i nie jest czynnym podatnikiem VAT.",
    sk: "Dodávateľ je identifikovanou osobou na účely českej DPH; nie je platiteľom DPH.",
    uk: "Постачальник є ідентифікованою особою для цілей чеського ПДВ і не є платником ПДВ.",
    vi: "Nhà cung cấp là người được định danh cho mục đích thuế GTGT của Séc và không phải là đối tượng nộp thuế GTGT.",
  },
  // pl and sk use their language versions of Art. 226(11a); uk and vi keep the English term.
  reverse_charge: {
    cs: "Daň odvede zákazník.",
    en: "Reverse charge",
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
    vi: "Giao hàng nội Cộng đồng được miễn thuế GTGT theo Điều 138 Chỉ thị 2006/112/EC.",
  },
};

const note = (value: StatutoryCodeValue, text: string): StatutoryNote => ({
  code: StatutoryCode.make(value),
  text,
});

const TITLES: Readonly<Record<DocumentKind, { readonly tax: Text; readonly plain: Text }>> = {
  invoice: {
    tax: {
      cs: "Faktura – daňový doklad",
      en: "Invoice – tax document",
      pl: "Faktura – dokument podatkowy",
      sk: "Faktúra – daňový doklad",
      uk: "Рахунок-фактура – податковий документ",
      vi: "Hóa đơn – chứng từ thuế",
    },
    plain: {
      cs: "Faktura",
      en: "Invoice",
      pl: "Faktura",
      sk: "Faktúra",
      uk: "Рахунок-фактура",
      vi: "Hóa đơn",
    },
  },
  proforma: {
    tax: PROFORMA_TITLE,
    plain: PROFORMA_TITLE,
  },
  payment_tax_document: {
    tax: {
      cs: "Daňový doklad k přijaté platbě",
      en: "Tax document for a received payment",
      pl: "Dokument podatkowy do otrzymanej płatności",
      sk: "Daňový doklad k prijatej platbe",
      uk: "Податковий документ до отриманого платежу",
      vi: "Chứng từ thuế cho khoản thanh toán đã nhận",
    },
    plain: {
      cs: "Doklad k přijaté platbě",
      en: "Receipt for a received payment",
      pl: "Potwierdzenie otrzymanej płatności",
      sk: "Doklad k prijatej platbe",
      uk: "Квитанція про отриманий платіж",
      vi: "Biên nhận khoản thanh toán đã nhận",
    },
  },
  credit_note: {
    tax: {
      cs: "Opravný daňový doklad",
      en: "Credit note",
      pl: "Faktura korygująca",
      sk: "Opravný daňový doklad",
      uk: "Коригувальний податковий документ",
      vi: "Hóa đơn điều chỉnh",
    },
    plain: {
      cs: "Opravný doklad",
      en: "Credit note",
      pl: "Faktura korygująca",
      sk: "Opravný doklad",
      uk: "Коригувальний документ",
      vi: "Hóa đơn điều chỉnh",
    },
  },
};

/** Title printed on the document; a Proforma is never a tax document. */
const title = (input: {
  readonly kind: DocumentKind;
  readonly regime: TaxRegime;
  readonly taxDocument: boolean;
  readonly language: Locale;
}): string => {
  const entry = TITLES[input.kind];
  return (input.taxDocument && input.kind !== "proforma" ? entry.tax : entry.plain)[input.language];
};

/**
 * Notes in print order: the Proforma disclaimer, the regime line, one line per non-rated
 * treatment present, then the §435 commercial register line (verbatim, both languages).
 */
const notes = (input: {
  readonly kind: DocumentKind;
  readonly regime: TaxRegime;
  readonly treatments: ReadonlySet<VatTreatment>;
  readonly issuerRegisterEntry: string | null;
  readonly language: Locale;
}): ReadonlyArray<StatutoryNote> => {
  const out: Array<StatutoryNote> = [];
  const add = (value: Exclude<StatutoryCodeValue, "commercial_register">) =>
    out.push(note(value, NOTES[value][input.language]));
  if (input.kind === "proforma") add("proforma_not_tax_document");
  if (input.regime === "non_vat_payer") add("not_vat_payer");
  if (input.regime === "identified_person" && input.treatments.has("outside_scope")) {
    add("identified_person");
  }
  if (input.treatments.has("reverse_charge")) add("reverse_charge");
  if (input.treatments.has("exempt_intra_eu_goods")) add("exempt_intra_eu_goods");
  const register = localizeRegisterEntry(input.issuerRegisterEntry, input.language);
  if (register !== null) out.push(note("commercial_register", register));
  return out;
};

export const StatutoryText = { title, notes } as const;
