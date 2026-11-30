/**
 * Active circulating ISO 4217 currencies (Table A.1).
 * Excludes test, precious-metal, and bond-market unit codes (XAU, XAG, XTS, XXX, etc.),
 * while keeping circulating regional currencies (XAF, XCD, XCG, XOF, XPF).
 */
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { CurrencyCode } from "./vocabulary";

export interface CurrencyInfo {
  readonly code: CurrencyCode;
  readonly name: string;
}

export interface CurrencySelectOption {
  readonly value: CurrencyCode;
  readonly label: string;
}

const RAW_ISO_CURRENCIES: ReadonlyArray<readonly [string, string]> = [
  ["AED", "UAE Dirham"],
  ["AFN", "Afghani"],
  ["ALL", "Lek"],
  ["AMD", "Armenian Dram"],
  ["ANG", "Netherlands Antillean Guilder"],
  ["AOA", "Kwanza"],
  ["ARS", "Argentine Peso"],
  ["AUD", "Australian Dollar"],
  ["AWG", "Aruban Florin"],
  ["AZN", "Azerbaijan Manat"],
  ["BAM", "Convertible Mark"],
  ["BBD", "Barbados Dollar"],
  ["BDT", "Taka"],
  ["BGN", "Bulgarian Lev"],
  ["BHD", "Bahraini Dinar"],
  ["BIF", "Burundi Franc"],
  ["BMD", "Bermudian Dollar"],
  ["BND", "Brunei Dollar"],
  ["BOB", "Boliviano"],
  ["BRL", "Brazilian Real"],
  ["BSD", "Bahamian Dollar"],
  ["BTN", "Ngultrum"],
  ["BWP", "Pula"],
  ["BYN", "Belarusian Ruble"],
  ["BZD", "Belize Dollar"],
  ["CAD", "Canadian Dollar"],
  ["CDF", "Congolese Franc"],
  ["CHF", "Swiss Franc"],
  ["CLP", "Chilean Peso"],
  ["CNY", "Yuan Renminbi"],
  ["COP", "Colombian Peso"],
  ["CRC", "Costa Rican Colon"],
  ["CUP", "Cuban Peso"],
  ["CVE", "Cabo Verde Escudo"],
  ["CZK", "Czech Koruna"],
  ["DJF", "Djibouti Franc"],
  ["DKK", "Danish Krone"],
  ["DOP", "Dominican Peso"],
  ["DZD", "Algerian Dinar"],
  ["EGP", "Egyptian Pound"],
  ["ERN", "Nakfa"],
  ["ETB", "Ethiopian Birr"],
  ["EUR", "Euro"],
  ["FJD", "Fiji Dollar"],
  ["FKP", "Falkland Islands Pound"],
  ["GBP", "Pound Sterling"],
  ["GEL", "Lari"],
  ["GHS", "Ghana Cedi"],
  ["GIP", "Gibraltar Pound"],
  ["GMD", "Dalasi"],
  ["GNF", "Guinean Franc"],
  ["GTQ", "Quetzal"],
  ["GYD", "Guyana Dollar"],
  ["HKD", "Hong Kong Dollar"],
  ["HNL", "Lempira"],
  ["HTG", "Gourde"],
  ["HUF", "Forint"],
  ["IDR", "Rupiah"],
  ["ILS", "New Israeli Sheqel"],
  ["INR", "Indian Rupee"],
  ["IQD", "Iraqi Dinar"],
  ["IRR", "Iranian Rial"],
  ["ISK", "Iceland Krona"],
  ["JMD", "Jamaican Dollar"],
  ["JOD", "Jordanian Dinar"],
  ["JPY", "Yen"],
  ["KES", "Kenyan Shilling"],
  ["KGS", "Som"],
  ["KHR", "Riel"],
  ["KMF", "Comorian Franc"],
  ["KPW", "North Korean Won"],
  ["KRW", "Won"],
  ["KWD", "Kuwaiti Dinar"],
  ["KYD", "Cayman Islands Dollar"],
  ["KZT", "Tenge"],
  ["LAK", "Lao Kip"],
  ["LBP", "Lebanese Pound"],
  ["LKR", "Sri Lanka Rupee"],
  ["LRD", "Liberian Dollar"],
  ["LSL", "Loti"],
  ["LYD", "Libyan Dinar"],
  ["MAD", "Moroccan Dirham"],
  ["MDL", "Moldovan Leu"],
  ["MGA", "Malagasy Ariary"],
  ["MKD", "Denar"],
  ["MMK", "Kyat"],
  ["MNT", "Tugrik"],
  ["MOP", "Pataca"],
  ["MRU", "Ouguiya"],
  ["MUR", "Mauritius Rupee"],
  ["MVR", "Rufiyaa"],
  ["MWK", "Malawi Kwacha"],
  ["MXN", "Mexican Peso"],
  ["MYR", "Malaysian Ringgit"],
  ["MZN", "Mozambique Metical"],
  ["NAD", "Namibia Dollar"],
  ["NGN", "Naira"],
  ["NIO", "Cordoba Oro"],
  ["NOK", "Norwegian Krone"],
  ["NPR", "Nepalese Rupee"],
  ["NZD", "New Zealand Dollar"],
  ["OMR", "Rial Omani"],
  ["PAB", "Balboa"],
  ["PEN", "Sol"],
  ["PGK", "Kina"],
  ["PHP", "Philippine Peso"],
  ["PKR", "Pakistan Rupee"],
  ["PLN", "Zloty"],
  ["PYG", "Guarani"],
  ["QAR", "Qatari Rial"],
  ["RON", "Romanian Leu"],
  ["RSD", "Serbian Dinar"],
  ["RUB", "Russian Ruble"],
  ["RWF", "Rwanda Franc"],
  ["SAR", "Saudi Riyal"],
  ["SBD", "Solomon Islands Dollar"],
  ["SCR", "Seychelles Rupee"],
  ["SDG", "Sudanese Pound"],
  ["SEK", "Swedish Krona"],
  ["SGD", "Singapore Dollar"],
  ["SHP", "Saint Helena Pound"],
  ["SLE", "Leone"],
  ["SOS", "Somali Shilling"],
  ["SRD", "Surinam Dollar"],
  ["SSP", "South Sudanese Pound"],
  ["STN", "Dobra"],
  ["SVC", "El Salvador Colon"],
  ["SYP", "Syrian Pound"],
  ["SZL", "Lilangeni"],
  ["THB", "Baht"],
  ["TJS", "Somoni"],
  ["TMT", "Turkmenistan New Manat"],
  ["TND", "Tunisian Dinar"],
  ["TOP", "Pa'anga"],
  ["TRY", "Turkish Lira"],
  ["TTD", "Trinidad and Tobago Dollar"],
  ["TWD", "New Taiwan Dollar"],
  ["TZS", "Tanzanian Shilling"],
  ["UAH", "Hryvnia"],
  ["UGX", "Uganda Shilling"],
  ["USD", "US Dollar"],
  ["UYU", "Peso Uruguayo"],
  ["UZS", "Uzbekistan Sum"],
  ["VES", "Bolivar Soberano"],
  ["VND", "Dong"],
  ["VUV", "Vatu"],
  ["WST", "Tala"],
  ["XAF", "CFA Franc BEAC"],
  ["XCD", "East Caribbean Dollar"],
  ["XCG", "Caribbean Guilder"],
  ["XOF", "CFA Franc BCEAO"],
  ["XPF", "CFP Franc"],
  ["YER", "Yemeni Rial"],
  ["ZAR", "Rand"],
  ["ZMW", "Zambian Kwacha"],
  ["ZWG", "Zimbabwe Gold"],
];

export const ISO_CURRENCIES: ReadonlyArray<CurrencyInfo> = Arr.map(
  RAW_ISO_CURRENCIES,
  ([code, name]) => ({
    code: CurrencyCode.make(code),
    name,
  }),
);

export const ISO_CURRENCY_CODES: ReadonlyArray<CurrencyCode> = Arr.map(
  ISO_CURRENCIES,
  (currency) => currency.code,
);

const ISO_CURRENCY_MAP: ReadonlyMap<string, CurrencyInfo> = new Map(
  Arr.map(ISO_CURRENCIES, (currency) => [currency.code, currency] as const),
);

export const isIsoCurrencyCode = (value: string): value is CurrencyCode =>
  ISO_CURRENCY_MAP.has(value);

export const findIsoCurrency = (code: string): CurrencyInfo | undefined =>
  ISO_CURRENCY_MAP.get(Str.toUpperCase(Str.trim(code)));

export const formatCurrencyLabel = (code: string): string => {
  const info = findIsoCurrency(code);
  return info === undefined ? code : `${info.code} — ${info.name}`;
};

export const ISO_CURRENCY_OPTIONS: ReadonlyArray<CurrencySelectOption> = Arr.map(
  ISO_CURRENCIES,
  (currency) => ({
    value: currency.code,
    label: `${currency.code} — ${currency.name}`,
  }),
);

export const filterIsoCurrencies = (rawQuery: string): ReadonlyArray<CurrencyInfo> => {
  const query = Str.toLowerCase(Str.trim(rawQuery));
  if (query === "") return ISO_CURRENCIES;
  return Arr.filter(
    ISO_CURRENCIES,
    (currency) =>
      Str.includes(query)(Str.toLowerCase(currency.code)) ||
      Str.includes(query)(Str.toLowerCase(currency.name)),
  );
};
