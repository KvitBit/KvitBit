/** Fixed per-Locale chrome strings for the PDF templates (approved mockups screens 23 and 24). */
import type { Localized, PaymentMethod, VatTreatment } from "@kvitbit/domain/contract";

export interface Labels {
  readonly supplier: string;
  readonly customer: string;
  readonly from: string;
  readonly billedTo: string;
  readonly issuedOn: string;
  readonly taxPoint: string;
  readonly issuedTaxPoint: string;
  readonly dueOn: string;
  readonly due: string;
  readonly paid: string;
  readonly paymentMethod: string;
  readonly bankAccount: string;
  readonly iban: string;
  readonly bic: string;
  readonly variableSymbol: string;
  readonly orderNumber: string;
  readonly companyId: string;
  readonly vatId: string;
  readonly euVatId: string;
  readonly number: string;
  readonly draftNumber: string;
  readonly description: string;
  readonly descriptionShort: string;
  readonly quantity: string;
  readonly quantityShort: string;
  readonly unitPrice: string;
  readonly vat: string;
  readonly total: string;
  readonly totalExclVat: string;
  readonly totalInclVat: string;
  readonly vatRate: string;
  readonly vatBase: string;
  readonly vatGross: string;
  readonly vatSum: string;
  readonly subtotal: string;
  readonly netSubtotal: string;
  readonly vatTotal: string;
  readonly vatAt: string;
  readonly suppliesTotal: string;
  readonly lessDeposit: string;
  readonly rounding: string;
  readonly grandDue: string;
  readonly grandPaid: string;
  readonly grandCredit: string;
  readonly grandCreditShort: string;
  readonly grandRemaining: string;
  readonly grandRemainingShort: string;
  readonly qrSpayd: string;
  readonly qrEpc: string;
  readonly watermark: string;
  readonly cnb: string;
  readonly manualRate: string;
  readonly vatInCzk: string;
  readonly generated: string;
  readonly paymentMethods: Readonly<Record<PaymentMethod, string>>;
  readonly treatments: Readonly<Record<Exclude<VatTreatment, "standard" | "reduced">, string>>;
  readonly treatmentsLong: Readonly<Record<Exclude<VatTreatment, "standard" | "reduced">, string>>;
  readonly refPayment: (receivedOn: string, proforma: string | null) => string;
  readonly refCorrection: (original: string, issuedOn: string, reason: string) => string;
  readonly refSettlement: (proformas: string, ptds: string) => string;
  readonly fxDisclosure: (fixingDate: string | null, pair: string) => string;
  /** Non-tax documents: the conversion rate without VAT wording. */
  readonly fxRate: (fixingDate: string | null, pair: string) => string;
}

export const LABELS: Localized<Labels> = {
  cs: {
    supplier: "Dodavatel",
    customer: "Odběratel",
    from: "Vystavil",
    billedTo: "Pro klienta",
    issuedOn: "Datum vystavení",
    taxPoint: "DUZP",
    issuedTaxPoint: "Vystaveno / DUZP",
    dueOn: "Datum splatnosti",
    due: "Splatnost",
    paid: "Uhrazeno",
    paymentMethod: "Forma úhrady",
    bankAccount: "Bankovní účet",
    iban: "IBAN",
    bic: "BIC",
    variableSymbol: "Variabilní symbol",
    orderNumber: "Objednávka",
    companyId: "IČO",
    vatId: "DIČ",
    euVatId: "DIČ",
    number: "č.",
    draftNumber: "Návrh",
    description: "Popis položky",
    descriptionShort: "Položka",
    quantity: "Množství",
    quantityShort: "Mn.",
    unitPrice: "Cena / j.",
    vat: "DPH",
    total: "Celkem",
    totalExclVat: "Celkem bez DPH",
    totalInclVat: "Celkem s DPH",
    vatRate: "Sazba DPH",
    vatBase: "Základ",
    vatGross: "Celkem s DPH",
    vatSum: "Celkem",
    subtotal: "Celkem bez DPH",
    netSubtotal: "Celkem bez DPH",
    vatTotal: "DPH celkem",
    vatAt: "DPH",
    suppliesTotal: "Celkem za plnění",
    lessDeposit: "Odpočet zálohy",
    rounding: "Zaokrouhlení",
    grandDue: "Celkem k úhradě",
    grandPaid: "Uhrazená záloha",
    grandCredit: "K vrácení odběrateli",
    grandCreditShort: "K vrácení",
    grandRemaining: "Zbývá k úhradě",
    grandRemainingShort: "Zbývá k úhradě",
    qrSpayd: "QR Platba",
    qrEpc: "EPC QR (SEPA)",
    watermark: "Návrh",
    cnb: "ČNB",
    manualRate: "kurz dodavatele",
    vatInCzk: "DPH v Kč",
    generated: "Vygenerováno",
    paymentMethods: {
      bank_transfer: "Bankovní převod",
      cash: "Hotově",
      card: "Platební kartou",
      other: "Jiná",
    },
    treatments: { reverse_charge: "PDP", exempt_intra_eu_goods: "osvob.", outside_scope: "–" },
    treatmentsLong: {
      reverse_charge: "0 % (přenesení daňové povinnosti)",
      exempt_intra_eu_goods: "0 % (osvobozeno, § 64)",
      outside_scope: "Mimo předmět DPH",
    },
    refPayment: (on, proforma) =>
      proforma === null
        ? `Vystaveno k přijaté platbě ze dne ${on}.`
        : `Vystaveno k přijaté platbě ze dne ${on} podle zálohové faktury č. ${proforma}.`,
    refCorrection: (original, on, reason) =>
      `Oprava k původnímu dokladu č. ${original} ze dne ${on}. Důvod opravy: ${reason}`,
    refSettlement: (proformas, ptds) =>
      ptds === ""
        ? `Vyúčtování zakázky s odpočtem uhrazené zálohy č. ${proformas}.`
        : `Vyúčtování zakázky s odpočtem uhrazené zálohy č. ${proformas} (daňový doklad k platbě č. ${ptds}).`,
    fxDisclosure: (date, pair) =>
      date === null
        ? `Přepočet pro účely DPH kurzem stanoveným dodavatelem: ${pair}.`
        : `Přepočet pro účely DPH dle kurzu ČNB ze dne ${date}: ${pair}.`,
    fxRate: (date, pair) =>
      date === null
        ? `Přepočet kurzem stanoveným dodavatelem: ${pair}.`
        : `Přepočet dle kurzu ČNB ze dne ${date}: ${pair}.`,
  },
  en: {
    supplier: "Supplier",
    customer: "Customer",
    from: "From",
    billedTo: "Billed to",
    issuedOn: "Issue date",
    taxPoint: "Tax point (DUZP)",
    issuedTaxPoint: "Issued / Tax point",
    dueOn: "Due date",
    due: "Due date",
    paid: "Paid",
    paymentMethod: "Payment method",
    bankAccount: "Bank account",
    iban: "IBAN",
    bic: "BIC",
    variableSymbol: "Variable symbol",
    orderNumber: "Purchase order",
    companyId: "Company ID",
    vatId: "VAT ID",
    euVatId: "VAT ID",
    number: "#",
    draftNumber: "Draft",
    description: "Description",
    descriptionShort: "Description",
    quantity: "Qty",
    quantityShort: "Qty",
    unitPrice: "Unit price",
    vat: "VAT",
    total: "Total",
    totalExclVat: "Total excl. VAT",
    totalInclVat: "Total incl. VAT",
    vatRate: "VAT rate",
    vatBase: "Net base",
    vatGross: "Total incl. VAT",
    vatSum: "Total",
    subtotal: "Subtotal (excl. VAT)",
    netSubtotal: "Subtotal (excl. VAT)",
    vatTotal: "Total VAT",
    vatAt: "VAT",
    suppliesTotal: "Total for supplies",
    lessDeposit: "Less paid deposit",
    rounding: "Rounding",
    grandDue: "Total due",
    grandPaid: "Deposit received",
    grandCredit: "Credit total",
    grandCreditShort: "Credit total",
    grandRemaining: "Remaining balance due",
    grandRemainingShort: "Remaining balance",
    qrSpayd: "QR Platba",
    qrEpc: "EPC QR (SEPA)",
    watermark: "Draft",
    cnb: "CNB",
    manualRate: "supplier rate",
    vatInCzk: "VAT in CZK",
    generated: "Generated",
    paymentMethods: { bank_transfer: "Bank transfer", cash: "Cash", card: "Card", other: "Other" },
    treatments: { reverse_charge: "RC", exempt_intra_eu_goods: "exempt", outside_scope: "–" },
    treatmentsLong: {
      reverse_charge: "0% (reverse charge)",
      exempt_intra_eu_goods: "0% (exempt intra-EU supply)",
      outside_scope: "Outside the scope of VAT",
    },
    refPayment: (on, proforma) =>
      proforma === null
        ? `Issued for the payment received on ${on}.`
        : `Issued for the deposit payment received on ${on} against proforma ${proforma}.`,
    refCorrection: (original, on, reason) =>
      `Corrects original invoice ${original} (issued ${on}). Reason: ${reason}`,
    refSettlement: (proformas, ptds) =>
      ptds === ""
        ? `Final invoice deducting paid deposit ${proformas}.`
        : `Final invoice deducting paid deposit ${proformas} (payment tax document ${ptds}).`,
    fxDisclosure: (date, pair) =>
      date === null
        ? `Converted for Czech VAT at the supplier's rate: ${pair}.`
        : `Converted for Czech VAT at the CNB fixing of ${date}: ${pair}.`,
    fxRate: (date, pair) =>
      date === null
        ? `Converted at the supplier's rate: ${pair}.`
        : `Converted at the CNB fixing of ${date}: ${pair}.`,
  },
  pl: {
    supplier: "Sprzedawca",
    customer: "Nabywca",
    from: "Wystawca",
    billedTo: "Dla klienta",
    issuedOn: "Data wystawienia",
    taxPoint: "Data sprzedaży",
    issuedTaxPoint: "Wystawiono / Data sprzedaży",
    dueOn: "Termin płatności",
    due: "Termin płatności",
    paid: "Zapłacono",
    paymentMethod: "Forma płatności",
    bankAccount: "Rachunek bankowy",
    iban: "IBAN",
    bic: "BIC",
    variableSymbol: "Symbol zmienny",
    orderNumber: "Zamówienie",
    companyId: "Nr rejestrowy",
    vatId: "NIP",
    euVatId: "NIP UE",
    number: "nr",
    draftNumber: "Projekt",
    description: "Nazwa towaru lub usługi",
    descriptionShort: "Pozycja",
    quantity: "Ilość",
    quantityShort: "Il.",
    unitPrice: "Cena jedn.",
    vat: "VAT",
    total: "Razem",
    totalExclVat: "Razem netto",
    totalInclVat: "Razem brutto",
    vatRate: "Stawka VAT",
    vatBase: "Netto",
    vatGross: "Brutto",
    vatSum: "Razem",
    subtotal: "Razem netto",
    netSubtotal: "Razem netto",
    vatTotal: "VAT razem",
    vatAt: "VAT",
    suppliesTotal: "Razem za dostawy",
    lessDeposit: "Odliczenie zaliczki",
    rounding: "Zaokrąglenie",
    grandDue: "Do zapłaty",
    grandPaid: "Zapłacona zaliczka",
    grandCredit: "Do zwrotu nabywcy",
    grandCreditShort: "Do zwrotu",
    grandRemaining: "Pozostało do zapłaty",
    grandRemainingShort: "Pozostało do zapłaty",
    qrSpayd: "QR Platba",
    qrEpc: "EPC QR (SEPA)",
    watermark: "Projekt",
    cnb: "CNB",
    manualRate: "kurs sprzedawcy",
    vatInCzk: "VAT w CZK",
    generated: "Wygenerowano",
    paymentMethods: {
      bank_transfer: "Przelew bankowy",
      cash: "Gotówka",
      card: "Karta płatnicza",
      other: "Inna",
    },
    treatments: { reverse_charge: "OO", exempt_intra_eu_goods: "zw.", outside_scope: "–" },
    treatmentsLong: {
      reverse_charge: "0% (odwrotne obciążenie)",
      exempt_intra_eu_goods: "0% (zwolniona dostawa wewnątrzwspólnotowa)",
      outside_scope: "Poza zakresem VAT",
    },
    refPayment: (on, proforma) =>
      proforma === null
        ? `Wystawiono do płatności otrzymanej dnia ${on}.`
        : `Wystawiono do zaliczki otrzymanej dnia ${on} na podstawie faktury proforma nr ${proforma}.`,
    refCorrection: (original, on, reason) =>
      `Korekta faktury pierwotnej nr ${original} z dnia ${on}. Przyczyna korekty: ${reason}`,
    refSettlement: (proformas, ptds) =>
      ptds === ""
        ? `Faktura końcowa z odliczeniem zapłaconej zaliczki nr ${proformas}.`
        : `Faktura końcowa z odliczeniem zapłaconej zaliczki nr ${proformas} (dokument podatkowy do płatności nr ${ptds}).`,
    fxDisclosure: (date, pair) =>
      date === null
        ? `Przeliczono dla celów czeskiego VAT po kursie ustalonym przez sprzedawcę: ${pair}.`
        : `Przeliczono dla celów czeskiego VAT po kursie CNB z dnia ${date}: ${pair}.`,
    fxRate: (date, pair) =>
      date === null
        ? `Przeliczono po kursie ustalonym przez sprzedawcę: ${pair}.`
        : `Przeliczono po kursie CNB z dnia ${date}: ${pair}.`,
  },
  sk: {
    supplier: "Dodávateľ",
    customer: "Odberateľ",
    from: "Vystavil",
    billedTo: "Pre klienta",
    issuedOn: "Dátum vystavenia",
    taxPoint: "Dátum dodania",
    issuedTaxPoint: "Vystavené / Dátum dodania",
    dueOn: "Dátum splatnosti",
    due: "Splatnosť",
    paid: "Uhradené",
    paymentMethod: "Forma úhrady",
    bankAccount: "Bankový účet",
    iban: "IBAN",
    bic: "BIC",
    variableSymbol: "Variabilný symbol",
    orderNumber: "Objednávka",
    companyId: "IČO",
    vatId: "IČ DPH",
    euVatId: "IČ DPH",
    number: "č.",
    draftNumber: "Návrh",
    description: "Popis položky",
    descriptionShort: "Položka",
    quantity: "Množstvo",
    quantityShort: "Mn.",
    unitPrice: "Cena / j.",
    vat: "DPH",
    total: "Spolu",
    totalExclVat: "Spolu bez DPH",
    totalInclVat: "Spolu s DPH",
    vatRate: "Sadzba DPH",
    vatBase: "Základ",
    vatGross: "Spolu s DPH",
    vatSum: "Spolu",
    subtotal: "Spolu bez DPH",
    netSubtotal: "Spolu bez DPH",
    vatTotal: "DPH spolu",
    vatAt: "DPH",
    suppliesTotal: "Spolu za plnenie",
    lessDeposit: "Odpočet zálohy",
    rounding: "Zaokrúhlenie",
    grandDue: "Spolu na úhradu",
    grandPaid: "Uhradená záloha",
    grandCredit: "Na vrátenie odberateľovi",
    grandCreditShort: "Na vrátenie",
    grandRemaining: "Zostáva uhradiť",
    grandRemainingShort: "Zostáva uhradiť",
    qrSpayd: "QR Platba",
    qrEpc: "EPC QR (SEPA)",
    watermark: "Návrh",
    cnb: "ČNB",
    manualRate: "kurz dodávateľa",
    vatInCzk: "DPH v CZK",
    generated: "Vygenerované",
    paymentMethods: {
      bank_transfer: "Bankový prevod",
      cash: "V hotovosti",
      card: "Platobnou kartou",
      other: "Iná",
    },
    treatments: { reverse_charge: "PDP", exempt_intra_eu_goods: "oslob.", outside_scope: "–" },
    treatmentsLong: {
      reverse_charge: "0 % (prenesenie daňovej povinnosti)",
      exempt_intra_eu_goods: "0 % (oslobodené dodanie v rámci EÚ)",
      outside_scope: "Mimo predmetu DPH",
    },
    refPayment: (on, proforma) =>
      proforma === null
        ? `Vystavené k prijatej platbe zo dňa ${on}.`
        : `Vystavené k prijatej platbe zo dňa ${on} podľa zálohovej faktúry č. ${proforma}.`,
    refCorrection: (original, on, reason) =>
      `Oprava k pôvodnému dokladu č. ${original} zo dňa ${on}. Dôvod opravy: ${reason}`,
    refSettlement: (proformas, ptds) =>
      ptds === ""
        ? `Vyúčtovanie zákazky s odpočtom uhradenej zálohy č. ${proformas}.`
        : `Vyúčtovanie zákazky s odpočtom uhradenej zálohy č. ${proformas} (daňový doklad k platbe č. ${ptds}).`,
    fxDisclosure: (date, pair) =>
      date === null
        ? `Prepočet na účely českej DPH kurzom stanoveným dodávateľom: ${pair}.`
        : `Prepočet na účely českej DPH podľa kurzu ČNB zo dňa ${date}: ${pair}.`,
    fxRate: (date, pair) =>
      date === null
        ? `Prepočet kurzom stanoveným dodávateľom: ${pair}.`
        : `Prepočet podľa kurzu ČNB zo dňa ${date}: ${pair}.`,
  },
  uk: {
    supplier: "Постачальник",
    customer: "Покупець",
    from: "Від",
    billedTo: "Для клієнта",
    issuedOn: "Дата виставлення",
    taxPoint: "Дата постачання (DUZP)",
    issuedTaxPoint: "Виставлено / Дата постачання",
    dueOn: "Строк оплати",
    due: "Строк оплати",
    paid: "Оплачено",
    paymentMethod: "Спосіб оплати",
    bankAccount: "Банківський рахунок",
    iban: "IBAN",
    bic: "BIC",
    variableSymbol: "Варіабельний символ",
    orderNumber: "Замовлення",
    companyId: "Реєстр. номер (IČO)",
    vatId: "Номер ПДВ",
    euVatId: "Номер ПДВ",
    number: "№",
    draftNumber: "Чернетка",
    description: "Опис позиції",
    descriptionShort: "Позиція",
    quantity: "Кількість",
    quantityShort: "К-сть",
    unitPrice: "Ціна за од.",
    vat: "ПДВ",
    total: "Разом",
    totalExclVat: "Разом без ПДВ",
    totalInclVat: "Разом з ПДВ",
    vatRate: "Ставка ПДВ",
    vatBase: "База",
    vatGross: "Разом з ПДВ",
    vatSum: "Разом",
    subtotal: "Разом без ПДВ",
    netSubtotal: "Разом без ПДВ",
    vatTotal: "ПДВ разом",
    vatAt: "ПДВ",
    suppliesTotal: "Разом за постачання",
    lessDeposit: "Залік авансу",
    rounding: "Округлення",
    grandDue: "Разом до сплати",
    grandPaid: "Отриманий аванс",
    grandCredit: "До повернення покупцю",
    grandCreditShort: "До повернення",
    grandRemaining: "Залишок до сплати",
    grandRemainingShort: "Залишок до сплати",
    qrSpayd: "QR Platba",
    qrEpc: "EPC QR (SEPA)",
    watermark: "Чернетка",
    cnb: "ЧНБ",
    manualRate: "курс постачальника",
    vatInCzk: "ПДВ у CZK",
    generated: "Згенеровано",
    paymentMethods: {
      bank_transfer: "Банківський переказ",
      cash: "Готівкою",
      card: "Платіжною карткою",
      other: "Інший",
    },
    treatments: { reverse_charge: "RC", exempt_intra_eu_goods: "звільн.", outside_scope: "–" },
    treatmentsLong: {
      reverse_charge: "0% (зворотне оподаткування)",
      exempt_intra_eu_goods: "0% (звільнене постачання в межах ЄС)",
      outside_scope: "Поза сферою ПДВ",
    },
    refPayment: (on, proforma) =>
      proforma === null
        ? `Виставлено до платежу, отриманого ${on}.`
        : `Виставлено до авансового платежу, отриманого ${on}, за рахунком-проформою № ${proforma}.`,
    refCorrection: (original, on, reason) =>
      `Коригування первинного документа № ${original} від ${on}. Причина коригування: ${reason}`,
    refSettlement: (proformas, ptds) =>
      ptds === ""
        ? `Остаточний рахунок із заліком сплаченого авансу № ${proformas}.`
        : `Остаточний рахунок із заліком сплаченого авансу № ${proformas} (податковий документ до платежу № ${ptds}).`,
    fxDisclosure: (date, pair) =>
      date === null
        ? `Перераховано для цілей чеського ПДВ за курсом постачальника: ${pair}.`
        : `Перераховано для цілей чеського ПДВ за курсом ЧНБ на ${date}: ${pair}.`,
    fxRate: (date, pair) =>
      date === null
        ? `Перераховано за курсом постачальника: ${pair}.`
        : `Перераховано за курсом ЧНБ на ${date}: ${pair}.`,
  },
  vi: {
    supplier: "Nhà cung cấp",
    customer: "Khách hàng",
    from: "Người lập",
    billedTo: "Gửi khách hàng",
    issuedOn: "Ngày lập",
    taxPoint: "Ngày cung cấp (DUZP)",
    issuedTaxPoint: "Ngày lập / Ngày cung cấp",
    dueOn: "Hạn thanh toán",
    due: "Hạn thanh toán",
    paid: "Đã thanh toán",
    paymentMethod: "Hình thức thanh toán",
    bankAccount: "Tài khoản ngân hàng",
    iban: "IBAN",
    bic: "BIC",
    variableSymbol: "Mã tham chiếu (VS)",
    orderNumber: "Đơn đặt hàng",
    companyId: "Mã số doanh nghiệp",
    vatId: "Mã số thuế GTGT",
    euVatId: "Mã số thuế GTGT",
    number: "số",
    draftNumber: "Bản nháp",
    description: "Mô tả",
    descriptionShort: "Mô tả",
    quantity: "Số lượng",
    quantityShort: "SL",
    unitPrice: "Đơn giá",
    vat: "GTGT",
    total: "Tổng",
    totalExclVat: "Tổng chưa thuế GTGT",
    totalInclVat: "Tổng gồm thuế GTGT",
    vatRate: "Thuế suất GTGT",
    vatBase: "Giá chưa thuế",
    vatGross: "Tổng gồm thuế GTGT",
    vatSum: "Tổng",
    subtotal: "Cộng (chưa thuế GTGT)",
    netSubtotal: "Cộng (chưa thuế GTGT)",
    vatTotal: "Tổng thuế GTGT",
    vatAt: "GTGT",
    suppliesTotal: "Tổng giá trị cung cấp",
    lessDeposit: "Trừ tiền tạm ứng đã trả",
    rounding: "Làm tròn",
    grandDue: "Tổng số tiền phải thanh toán",
    grandPaid: "Tiền tạm ứng đã nhận",
    grandCredit: "Tổng số tiền hoàn lại",
    grandCreditShort: "Hoàn lại",
    grandRemaining: "Số tiền còn phải thanh toán",
    grandRemainingShort: "Còn phải thanh toán",
    qrSpayd: "QR Platba",
    qrEpc: "EPC QR (SEPA)",
    watermark: "Bản nháp",
    cnb: "CNB",
    manualRate: "tỷ giá của nhà cung cấp",
    vatInCzk: "Thuế GTGT bằng CZK",
    generated: "Đã tạo",
    paymentMethods: {
      bank_transfer: "Chuyển khoản ngân hàng",
      cash: "Tiền mặt",
      card: "Thẻ thanh toán",
      other: "Khác",
    },
    treatments: { reverse_charge: "RC", exempt_intra_eu_goods: "miễn", outside_scope: "–" },
    treatmentsLong: {
      reverse_charge: "0% (bên mua nộp thuế)",
      exempt_intra_eu_goods: "0% (miễn thuế, cung cấp nội EU)",
      outside_scope: "Không thuộc diện chịu thuế GTGT",
    },
    refPayment: (on, proforma) =>
      proforma === null
        ? `Lập cho khoản thanh toán nhận ngày ${on}.`
        : `Lập cho khoản tạm ứng nhận ngày ${on} theo hóa đơn chiếu lệ số ${proforma}.`,
    refCorrection: (original, on, reason) =>
      `Điều chỉnh hóa đơn gốc số ${original} (lập ngày ${on}). Lý do: ${reason}`,
    refSettlement: (proformas, ptds) =>
      ptds === ""
        ? `Hóa đơn quyết toán, đã trừ tiền tạm ứng theo số ${proformas}.`
        : `Hóa đơn quyết toán, đã trừ tiền tạm ứng theo số ${proformas} (chứng từ thuế cho khoản thanh toán số ${ptds}).`,
    fxDisclosure: (date, pair) =>
      date === null
        ? `Quy đổi cho mục đích thuế GTGT của Séc theo tỷ giá của nhà cung cấp: ${pair}.`
        : `Quy đổi cho mục đích thuế GTGT của Séc theo tỷ giá CNB ngày ${date}: ${pair}.`,
    fxRate: (date, pair) =>
      date === null
        ? `Quy đổi theo tỷ giá của nhà cung cấp: ${pair}.`
        : `Quy đổi theo tỷ giá CNB ngày ${date}: ${pair}.`,
  },
};
