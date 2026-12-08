/**
 * Per-locale copy for the server-built PDF models: report labels and the branding-preview
 * sample. Terms follow the ui-port catalogs (`reports.suite.*`) and the PDF adapter labels.
 */
import type { Localized } from "@kvitbit/domain/contract";

export interface ReportCopy {
  readonly revenueTitle: string;
  readonly expensesTitle: string;
  readonly profitTitle: string;
  readonly cashflowTitle: string;
  readonly receivablesTitle: string;
  readonly vatTitle: string;
  readonly net: string;
  readonly vat: string;
  readonly gross: string;
  readonly group: string;
  readonly count: string;
  readonly total: string;
  readonly revenue: string;
  readonly expenses: string;
  readonly profit: string;
  readonly month: string;
  readonly totalProfit: string;
  readonly inflow: string;
  readonly outflow: string;
  readonly netFlow: string;
  readonly period: string;
  readonly totalNetFlow: string;
  readonly overdue: string;
  readonly bucket: string;
  readonly amount: string;
  readonly totalReceivables: string;
  readonly outputVat: string;
  readonly inputVat: string;
  readonly payable: string;
  readonly direction: string;
  readonly treatment: string;
  readonly base: string;
  readonly output: string;
  readonly input: string;
  readonly vatPayable: string;
}

export const REPORT_COPY: Localized<ReportCopy> = {
  cs: {
    revenueTitle: "Přehled výnosů",
    expensesTitle: "Přehled nákladů",
    profitTitle: "Výsledovka",
    cashflowTitle: "Cashflow",
    receivablesTitle: "Pohledávky",
    vatTitle: "Podklady k DPH",
    net: "Základ",
    vat: "DPH",
    gross: "Celkem",
    group: "Skupina",
    count: "Počet",
    total: "Celkem",
    revenue: "Výnosy",
    expenses: "Náklady",
    profit: "Zisk",
    month: "Měsíc",
    totalProfit: "Zisk celkem",
    inflow: "Příjmy",
    outflow: "Výdaje",
    netFlow: "Čistý tok",
    period: "Období",
    totalNetFlow: "Čistý tok celkem",
    overdue: "Po splatnosti",
    bucket: "Pásmo",
    amount: "Částka",
    totalReceivables: "Pohledávky celkem",
    outputVat: "DPH na výstupu",
    inputVat: "DPH na vstupu",
    payable: "K úhradě",
    direction: "Typ",
    treatment: "Režim",
    base: "Základ",
    output: "Výstup",
    input: "Vstup",
    vatPayable: "DPH k úhradě",
  },
  en: {
    revenueTitle: "Revenue report",
    expensesTitle: "Expenses report",
    profitTitle: "Profit report",
    cashflowTitle: "Cashflow report",
    receivablesTitle: "Receivables aging",
    vatTitle: "VAT summary",
    net: "Net",
    vat: "VAT",
    gross: "Gross",
    group: "Group",
    count: "Count",
    total: "Total",
    revenue: "Revenue",
    expenses: "Expenses",
    profit: "Profit",
    month: "Month",
    totalProfit: "Total profit",
    inflow: "Inflow",
    outflow: "Outflow",
    netFlow: "Net",
    period: "Period",
    totalNetFlow: "Total net",
    overdue: "Overdue",
    bucket: "Bucket",
    amount: "Amount",
    totalReceivables: "Total receivables",
    outputVat: "Output VAT",
    inputVat: "Input VAT",
    payable: "Payable",
    direction: "Direction",
    treatment: "Treatment",
    base: "Base",
    output: "Output",
    input: "Input",
    vatPayable: "VAT payable",
  },
  pl: {
    revenueTitle: "Raport przychodów",
    expensesTitle: "Raport wydatków",
    profitTitle: "Raport zysku",
    cashflowTitle: "Raport przepływów pieniężnych",
    receivablesTitle: "Wiekowanie należności",
    vatTitle: "Zestawienie VAT",
    net: "Netto",
    vat: "VAT",
    gross: "Brutto",
    group: "Grupa",
    count: "Liczba",
    total: "Razem",
    revenue: "Przychody",
    expenses: "Wydatki",
    profit: "Zysk",
    month: "Miesiąc",
    totalProfit: "Zysk łącznie",
    inflow: "Wpływy",
    outflow: "Wypływy",
    netFlow: "Saldo",
    period: "Okres",
    totalNetFlow: "Saldo łącznie",
    overdue: "Po terminie",
    bucket: "Przedział",
    amount: "Kwota",
    totalReceivables: "Należności łącznie",
    outputVat: "VAT należny",
    inputVat: "VAT naliczony",
    payable: "Do zapłaty",
    direction: "Rodzaj",
    treatment: "Opodatkowanie",
    base: "Podstawa",
    output: "Należny",
    input: "Naliczony",
    vatPayable: "VAT do zapłaty",
  },
  sk: {
    revenueTitle: "Prehľad tržieb",
    expensesTitle: "Prehľad nákladov",
    profitTitle: "Prehľad zisku",
    cashflowTitle: "Peňažný tok",
    receivablesTitle: "Pohľadávky",
    vatTitle: "Prehľad DPH",
    net: "Základ",
    vat: "DPH",
    gross: "Spolu",
    group: "Skupina",
    count: "Počet",
    total: "Spolu",
    revenue: "Tržby",
    expenses: "Náklady",
    profit: "Zisk",
    month: "Mesiac",
    totalProfit: "Zisk spolu",
    inflow: "Príjmy",
    outflow: "Výdavky",
    netFlow: "Rozdiel",
    period: "Obdobie",
    totalNetFlow: "Rozdiel spolu",
    overdue: "Po splatnosti",
    bucket: "Pásmo",
    amount: "Suma",
    totalReceivables: "Pohľadávky spolu",
    outputVat: "DPH na výstupe",
    inputVat: "DPH na vstupe",
    payable: "Na úhradu",
    direction: "Typ",
    treatment: "Režim",
    base: "Základ",
    output: "Výstup",
    input: "Vstup",
    vatPayable: "Vlastná daňová povinnosť",
  },
  uk: {
    revenueTitle: "Звіт про доходи",
    expensesTitle: "Звіт про витрати",
    profitTitle: "Звіт про прибуток",
    cashflowTitle: "Звіт про грошовий потік",
    receivablesTitle: "Дебіторська заборгованість",
    vatTitle: "Підсумок ПДВ",
    net: "База",
    vat: "ПДВ",
    gross: "Разом",
    group: "Група",
    count: "Кількість",
    total: "Разом",
    revenue: "Доходи",
    expenses: "Витрати",
    profit: "Прибуток",
    month: "Місяць",
    totalProfit: "Прибуток разом",
    inflow: "Надходження",
    outflow: "Видатки",
    netFlow: "Сальдо",
    period: "Період",
    totalNetFlow: "Сальдо разом",
    overdue: "Прострочено",
    bucket: "Діапазон",
    amount: "Сума",
    totalReceivables: "Дебіторська заборгованість разом",
    outputVat: "Податкові зобов’язання з ПДВ",
    inputVat: "Податковий кредит з ПДВ",
    payable: "До сплати",
    direction: "Тип",
    treatment: "Режим",
    base: "База",
    output: "Зобов’язання",
    input: "Кредит",
    vatPayable: "ПДВ до сплати",
  },
  vi: {
    revenueTitle: "Báo cáo doanh thu",
    expensesTitle: "Báo cáo chi phí",
    profitTitle: "Báo cáo lợi nhuận",
    cashflowTitle: "Báo cáo dòng tiền",
    receivablesTitle: "Tuổi nợ phải thu",
    vatTitle: "Tổng hợp thuế GTGT",
    net: "Giá chưa thuế",
    vat: "Thuế GTGT",
    gross: "Tổng cộng",
    group: "Nhóm",
    count: "Số lượng",
    total: "Tổng cộng",
    revenue: "Doanh thu",
    expenses: "Chi phí",
    profit: "Lợi nhuận",
    month: "Tháng",
    totalProfit: "Tổng lợi nhuận",
    inflow: "Tiền vào",
    outflow: "Tiền ra",
    netFlow: "Dòng tiền ròng",
    period: "Kỳ",
    totalNetFlow: "Tổng dòng tiền ròng",
    overdue: "Quá hạn",
    bucket: "Nhóm tuổi nợ",
    amount: "Số tiền",
    totalReceivables: "Tổng khoản phải thu",
    outputVat: "Thuế GTGT đầu ra",
    inputVat: "Thuế GTGT đầu vào",
    payable: "Phải nộp",
    direction: "Loại",
    treatment: "Cách tính thuế",
    base: "Giá tính thuế",
    output: "Đầu ra",
    input: "Đầu vào",
    vatPayable: "Thuế GTGT phải nộp",
  },
};

export interface SampleCopy {
  readonly customerName: string;
  readonly customerAddress: ReadonlyArray<string>;
  readonly lineDescription: string;
  readonly unit: string;
}

const PRAGUE_ADDRESS = ["Křižíkova 185/35", "186 00 Praha 8", "CZ"];

/** The fictional customer and line on the branding preview; addresses stay Czech except `en`. */
export const SAMPLE_COPY: Localized<SampleCopy> = {
  cs: {
    customerName: "Ukázkový odběratel s.r.o.",
    customerAddress: PRAGUE_ADDRESS,
    lineDescription: "Konzultační služby (ukázka)",
    unit: "ks",
  },
  en: {
    customerName: "Sample Customer Ltd.",
    customerAddress: ["123 Sample Street", "110 00 Prague", "CZ"],
    lineDescription: "Consulting services (sample)",
    unit: "pcs",
  },
  pl: {
    customerName: "Przykładowy Klient sp. z o.o.",
    customerAddress: PRAGUE_ADDRESS,
    lineDescription: "Usługi doradcze (przykład)",
    unit: "szt.",
  },
  sk: {
    customerName: "Vzorový odberateľ s.r.o.",
    customerAddress: PRAGUE_ADDRESS,
    lineDescription: "Konzultačné služby (ukážka)",
    unit: "ks",
  },
  uk: {
    customerName: "ТОВ «Зразковий клієнт»",
    customerAddress: PRAGUE_ADDRESS,
    lineDescription: "Консультаційні послуги (зразок)",
    unit: "шт.",
  },
  vi: {
    customerName: "Công ty TNHH Khách hàng Mẫu",
    customerAddress: PRAGUE_ADDRESS,
    lineDescription: "Dịch vụ tư vấn (mẫu)",
    unit: "cái",
  },
};
