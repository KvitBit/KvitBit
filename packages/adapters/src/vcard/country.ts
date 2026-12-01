import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

/** Country names to ISO 3166-1 alpha-2 and back. English name first; it is what we write. */

// code, alpha-3, English name, then aliases (Czech and native names).
const COUNTRIES: ReadonlyArray<readonly [string, string, string, ...Array<string>]> = [
  ["CZ", "CZE", "Czech Republic", "Czechia", "Česko", "Česká republika", "ČR"],
  ["SK", "SVK", "Slovakia", "Slovensko", "Slovenská republika", "Slovak Republic"],
  ["DE", "DEU", "Germany", "Deutschland", "Německo", "SRN"],
  ["AT", "AUT", "Austria", "Österreich", "Rakousko"],
  ["PL", "POL", "Poland", "Polska", "Polsko"],
  ["HU", "HUN", "Hungary", "Magyarország", "Maďarsko"],
  [
    "GB",
    "GBR",
    "United Kingdom",
    "UK",
    "Great Britain",
    "England",
    "Velká Británie",
    "Spojené království",
  ],
  [
    "US",
    "USA",
    "United States",
    "United States of America",
    "Spojené státy",
    "Spojené státy americké",
  ],
  ["FR", "FRA", "France", "Francie"],
  ["IT", "ITA", "Italy", "Italia", "Itálie"],
  ["ES", "ESP", "Spain", "España", "Španělsko"],
  ["PT", "PRT", "Portugal", "Portugalsko"],
  ["NL", "NLD", "Netherlands", "Nederland", "Holland", "Nizozemsko"],
  ["BE", "BEL", "Belgium", "België", "Belgique", "Belgie"],
  ["LU", "LUX", "Luxembourg", "Lucembursko"],
  ["CH", "CHE", "Switzerland", "Schweiz", "Suisse", "Švýcarsko"],
  ["LI", "LIE", "Liechtenstein", "Lichtenštejnsko"],
  ["IE", "IRL", "Ireland", "Irsko"],
  ["DK", "DNK", "Denmark", "Danmark", "Dánsko"],
  ["SE", "SWE", "Sweden", "Sverige", "Švédsko"],
  ["NO", "NOR", "Norway", "Norge", "Norsko"],
  ["FI", "FIN", "Finland", "Suomi", "Finsko"],
  ["IS", "ISL", "Iceland", "Island"],
  ["EE", "EST", "Estonia", "Eesti", "Estonsko"],
  ["LV", "LVA", "Latvia", "Latvija", "Lotyšsko"],
  ["LT", "LTU", "Lithuania", "Lietuva", "Litva"],
  ["SI", "SVN", "Slovenia", "Slovenija", "Slovinsko"],
  ["HR", "HRV", "Croatia", "Hrvatska", "Chorvatsko"],
  ["RO", "ROU", "Romania", "România", "Rumunsko"],
  ["BG", "BGR", "Bulgaria", "Bulharsko"],
  ["GR", "GRC", "Greece", "Řecko"],
  ["CY", "CYP", "Cyprus", "Kypr"],
  ["MT", "MLT", "Malta"],
  ["UA", "UKR", "Ukraine", "Ukrajina"],
  ["RS", "SRB", "Serbia", "Srbsko"],
  ["TR", "TUR", "Turkey", "Türkiye", "Turecko"],
  ["IL", "ISR", "Israel", "Izrael"],
  ["CA", "CAN", "Canada", "Kanada"],
  ["MX", "MEX", "Mexico", "Mexiko"],
  ["BR", "BRA", "Brazil", "Brazílie"],
  ["AU", "AUS", "Australia", "Austrálie"],
  ["NZ", "NZL", "New Zealand", "Nový Zéland"],
  ["JP", "JPN", "Japan", "Japonsko"],
  ["CN", "CHN", "China", "Čína"],
  ["KR", "KOR", "South Korea", "Korea", "Jižní Korea"],
  ["IN", "IND", "India", "Indie"],
  ["VN", "VNM", "Vietnam", "Viet Nam"],
  ["SG", "SGP", "Singapore", "Singapur"],
  ["AE", "ARE", "United Arab Emirates", "Spojené arabské emiráty"],
  ["ZA", "ZAF", "South Africa", "Jihoafrická republika"],
];

const ALPHA2 = /^[A-Za-z]{2}$/;

const fold = (text: string): string =>
  Fn.pipe(
    text,
    Str.normalize("NFD"),
    Str.replace(/\p{M}/gu, ""),
    Str.replace(/\./g, ""),
    Str.replace(/\s+/g, " "),
    Str.trim,
    Str.toLowerCase,
  );

const BY_KEY: ReadonlyMap<string, string> = new Map(
  Arr.flatMap(COUNTRIES, ([code, ...names]) =>
    Arr.map([code, ...names], (name) => [fold(name), code] as const),
  ),
);

const NAME_BY_CODE: ReadonlyMap<string, string> = new Map(
  Arr.map(COUNTRIES, ([code, , name]) => [code, name] as const),
);

/** English country name for an ISO alpha-2 code; the code itself when unknown. */
export const countryName = (code: string): string => NAME_BY_CODE.get(code) ?? code;

/**
 * ISO alpha-2 for a country written as alpha-2, alpha-3, or an English, Czech or native name.
 * Any other two-letter code is taken as alpha-2; other unknown text is returned trimmed.
 */
export const countryCode = (text: string): string => {
  const trimmed = Str.trim(text);
  // Two letters are alpha-2 (so "cr" stays Costa Rica, not the "ČR" alias); UK is the one alias.
  if (ALPHA2.test(trimmed))
    return Str.toUpperCase(trimmed) === "UK" ? "GB" : Str.toUpperCase(trimmed);
  return BY_KEY.get(fold(text)) ?? trimmed;
};
