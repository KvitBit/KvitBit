import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";

/**
 * Best-effort parser for pasted postal addresses across Czech, European, UK, US, and Canadian
 * formats, plus a field-merge helper that prefills empty address inputs without overwriting
 * values the user already entered.
 */

const parseCountrySegmentPattern = /^[A-Z]{2}$/;
const normalizePostalCodePattern = /[a-z]/i;
const parseStandalonePostalPattern = /^\d{4}$/;
const looksLikeCityPattern = /^\p{L}/u;
const looksLikeCityPattern2 = /\d+\s*\/\s*\d+/;
const looksLikeCityPattern3 = /\d{3}/;
const looksLikeCityPattern4 = /\d[A-Z]/;
const looksLikeDistrictPattern = /\d/;
const looksLikeStateCodePattern = /^[A-Z]{2,3}$/;
const prahaPragueBrnoPattern =
  /^(?:praha|prague|brno|ostrava|plze[nň]|olomouc|liberec|bratislava|ko[sš]ice)\s+\d{1,2}(?:\s*-\s*[\p{L}\s-]+)?$/iu;
const isPlainFiveDigitPattern = /^\d{5}$/;
const zaZaZaPattern = /\b[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d$/;
const httpsPattern = /https?:\/\//i;
const parseAddressPattern = /\bwww\./i;
const parseAddressPattern2 = /^[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,}$/i;
const adresaDloSidloPattern = /^(?:adresa|sídlo|sidlo|address)\s*:\s*/iu;
const segmentsPattern = /[\n;|,]+/;
export type AddressField = "street" | "city" | "postalCode" | "country";

export interface AddressFields {
  readonly street: string;
  readonly city: string;
  readonly postalCode: string;
  readonly country: string;
}

export interface ParsedAddress {
  readonly street?: string;
  readonly city?: string;
  readonly postalCode?: string;
  readonly country?: string;
}

export interface AddressPasteOptions {
  /** Whether the form exposes a country field to update from pasted text. Defaults to true. */
  readonly includeCountry?: boolean;
  /** Default country code on a fresh form (for example `"CZ"`), replaced only when all other address fields are empty. */
  readonly defaultCountry?: string;
}

const MAX_ADDRESS_LENGTH = 300;
const MIN_ADDRESS_LENGTH = 5;

const COUNTRY_NAMES: Readonly<Record<string, string>> = {
  // Czechia
  czechia: "CZ",
  "czech republic": "CZ",
  "ceska republika": "CZ",
  cesko: "CZ",
  tschechien: "CZ",
  "tschechische republik": "CZ",
  // Slovakia
  slovakia: "SK",
  "slovak republic": "SK",
  slovensko: "SK",
  "slovenska republika": "SK",
  // DACH
  germany: "DE",
  deutschland: "DE",
  nemecko: "DE",
  austria: "AT",
  osterreich: "AT",
  oesterreich: "AT",
  rakousko: "AT",
  switzerland: "CH",
  schweiz: "CH",
  suisse: "CH",
  svizzera: "CH",
  svycarsko: "CH",
  // Central & Eastern Europe
  poland: "PL",
  polska: "PL",
  polsko: "PL",
  hungary: "HU",
  magyarorszag: "HU",
  madarsko: "HU",
  romania: "RO",
  rumunsko: "RO",
  bulgaria: "BG",
  bulharsko: "BG",
  croatia: "HR",
  hrvatska: "HR",
  chorvatsko: "HR",
  slovenia: "SI",
  slovenija: "SI",
  slovinsko: "SI",
  ukraine: "UA",
  ukrajina: "UA",
  estonia: "EE",
  eesti: "EE",
  estonsko: "EE",
  latvia: "LV",
  latvija: "LV",
  lotyssko: "LV",
  lithuania: "LT",
  lietuva: "LT",
  litva: "LT",
  // Western & Southern Europe
  france: "FR",
  francie: "FR",
  italy: "IT",
  italia: "IT",
  italie: "IT",
  spain: "ES",
  espana: "ES",
  spanelsko: "ES",
  portugal: "PT",
  portugalsko: "PT",
  netherlands: "NL",
  "the netherlands": "NL",
  nederland: "NL",
  nizozemsko: "NL",
  nizozemi: "NL",
  holland: "NL",
  belgium: "BE",
  belgie: "BE",
  belgique: "BE",
  belgien: "BE",
  luxembourg: "LU",
  lucembursko: "LU",
  "united kingdom": "GB",
  uk: "GB",
  "great britain": "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  "velka britanie": "GB",
  "spojene kralovstvi": "GB",
  ireland: "IE",
  irsko: "IE",
  eire: "IE",
  greece: "GR",
  recko: "GR",
  cyprus: "CY",
  kypr: "CY",
  malta: "MT",
  // Nordics
  sweden: "SE",
  sverige: "SE",
  svedsko: "SE",
  norway: "NO",
  norge: "NO",
  norsko: "NO",
  denmark: "DK",
  danmark: "DK",
  dansko: "DK",
  finland: "FI",
  suomi: "FI",
  finsko: "FI",
  // Non-EU common counterparties
  "united states": "US",
  "united states of america": "US",
  usa: "US",
  "spojene staty": "US",
  "spojene staty americke": "US",
  canada: "CA",
  kanada: "CA",
  australia: "AU",
  australie: "AU",
  "new zealand": "NZ",
  "novy zeland": "NZ",
  japan: "JP",
  japonsko: "JP",
  israel: "IL",
  izrael: "IL",
  singapore: "SG",
  singapur: "SG",
};

const ISO2_COUNTRIES: ReadonlySet<string> = new Set([
  "AT",
  "AU",
  "BE",
  "BG",
  "CH",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "ES",
  "FI",
  "FR",
  "GB",
  "GR",
  "HR",
  "HU",
  "IE",
  "IL",
  "IT",
  "JP",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "NO",
  "NZ",
  "PL",
  "PT",
  "RO",
  "SE",
  "SG",
  "SI",
  "SK",
  "UA",
  "US",
]);

const POSTAL_COUNTRY_PREFIX: Readonly<Record<string, string>> = {
  A: "AT",
  AT: "AT",
  B: "BE",
  BE: "BE",
  BG: "BG",
  CH: "CH",
  CY: "CY",
  CZ: "CZ",
  D: "DE",
  DE: "DE",
  DK: "DK",
  E: "ES",
  EE: "EE",
  ES: "ES",
  F: "FR",
  FI: "FI",
  FR: "FR",
  GB: "GB",
  GR: "GR",
  H: "HU",
  HR: "HR",
  HU: "HU",
  I: "IT",
  IE: "IE",
  IT: "IT",
  L: "LU",
  LT: "LT",
  LU: "LU",
  LV: "LV",
  N: "NO",
  NL: "NL",
  NO: "NO",
  PL: "PL",
  PT: "PT",
  RO: "RO",
  S: "SE",
  SE: "SE",
  SI: "SI",
  SK: "SK",
};

const collapseSpaces = (value: string): string => Str.trim(Str.replace(/\s+/g, " ")(value));

const stripDiacritics = (value: string): string =>
  Str.toLowerCase(Str.replace(/\p{Diacritic}/gu, "")(Str.normalize("NFD")(value)));

const normalizeCountryKey = (segment: string): string =>
  collapseSpaces(Str.replace(/\./g, " ")(stripDiacritics(segment)));

const parseCountrySegment = (
  segment: string,
  allowIso2: boolean,
  allowCaIso2: boolean,
): string | undefined => {
  const trimmed = collapseSpaces(segment);
  if (trimmed === "") return undefined;

  const key = normalizeCountryKey(trimmed);
  const byName = COUNTRY_NAMES[key];
  if (byName !== undefined) return byName;

  if (key === "c r" || trimmed === "ČR" || trimmed === "Č.R.") return "CZ";
  if (key === "u s a" || key === "u s") return "US";

  if (allowIso2 && parseCountrySegmentPattern.test(trimmed)) {
    if (trimmed === "UK") return "GB";
    if (trimmed === "CA") return allowCaIso2 ? "CA" : undefined;
    if (ISO2_COUNTRIES.has(trimmed)) return trimmed;
  }

  return undefined;
};

const normalizePostalCode = (code: string): string => {
  const cleaned = collapseSpaces(code);
  return normalizePostalCodePattern.test(cleaned) ? Str.toUpperCase(cleaned) : cleaned;
};

interface PostalToken {
  readonly postalCode: string;
  readonly country?: string;
}

const UK_POSTCODE_BODY = "[A-Za-z]{1,2}\\d[A-Za-z\\d]?\\s?\\d[A-Za-z]{2}";
const UK_POSTCODE_SPACED = "[A-Za-z]{1,2}\\d[A-Za-z\\d]?\\s\\d[A-Za-z]{2}";
const CA_POSTCODE_BODY =
  "[ABCEGHJ-NPRSTVXYabceghj-nprstvxy]\\d[ABCEGHJ-NPRSTV-Zabceghj-nprstv-z]\\s?\\d[ABCEGHJ-NPRSTV-Zabceghj-nprstv-z]\\d";
const CA_POSTCODE_SPACED =
  "[ABCEGHJ-NPRSTVXYabceghj-nprstvxy]\\d[ABCEGHJ-NPRSTV-Zabceghj-nprstv-z]\\s\\d[ABCEGHJ-NPRSTV-Zabceghj-nprstv-z]\\d";
const IE_POSTCODE_SPACED =
  "[AC-FHKNPRTV-Yac-fhknprtv-y]\\d[\\dWw]\\s[0-9AC-FHKNPRTV-Yac-fhknprtv-y]{4}";
const NL_POSTCODE_BODY = "\\d{4}\\s?[A-Za-z]{2}";
const NL_POSTCODE_SPACED = "\\d{4}\\s[A-Za-z]{2}";
const PT_POSTCODE_BODY = "\\d{4}-\\d{3}";
const PL_POSTCODE_BODY = "\\d{2}-\\d{3}";
const US_ZIP4_BODY = "\\d{5}-\\d{4}";
const CZ_POSTCODE_BODY = "\\d{3}\\s\\d{2}";

const STANDALONE_POSTAL_REGEX = new RegExp(
  `^(?:([A-Za-z]{1,2})\\s*-\\s*)?(${US_ZIP4_BODY}|${PT_POSTCODE_BODY}|${PL_POSTCODE_BODY}|${CZ_POSTCODE_BODY}|${NL_POSTCODE_BODY}|${UK_POSTCODE_BODY}|${CA_POSTCODE_BODY}|${IE_POSTCODE_SPACED}|\\d{5}|\\d{4})$`,
);

const LEADING_POSTAL_REGEX = new RegExp(
  `^(?:([A-Za-z]{1,2})\\s*-\\s*)?(${US_ZIP4_BODY}|${PT_POSTCODE_BODY}|${PL_POSTCODE_BODY}|${CZ_POSTCODE_BODY}|${NL_POSTCODE_BODY}|${UK_POSTCODE_SPACED}|${CA_POSTCODE_SPACED}|${IE_POSTCODE_SPACED}|\\d{5}|\\d{4})\\s+(.+)$`,
);

const TRAILING_POSTAL_REGEX = new RegExp(
  `^(.+?)\\s+(?:([A-Za-z]{1,2})\\s*-\\s*)?(${US_ZIP4_BODY}|${PT_POSTCODE_BODY}|${PL_POSTCODE_BODY}|${CZ_POSTCODE_BODY}|${NL_POSTCODE_SPACED}|${UK_POSTCODE_BODY}|${CA_POSTCODE_BODY}|${IE_POSTCODE_SPACED}|\\d{5}|\\d{4})$`,
);

const SINGLE_LINE_PREFIXED_REGEX = new RegExp(
  `^(?:(.+?)\\s+)?([A-Za-z]{1,2})\\s*-\\s*(${US_ZIP4_BODY}|${PT_POSTCODE_BODY}|${PL_POSTCODE_BODY}|${CZ_POSTCODE_BODY}|${NL_POSTCODE_BODY}|\\d{5}|\\d{4})\\s+(.+)$`,
);

const SINGLE_LINE_POSTAL_CITY_REGEX = new RegExp(
  `^(?:(.+?)\\s+)?(${US_ZIP4_BODY}|${PT_POSTCODE_BODY}|${PL_POSTCODE_BODY}|${CZ_POSTCODE_BODY}|${NL_POSTCODE_SPACED}|(?<![/-])\\d{5}(?![/-]))\\s+(.+)$`,
);

const SINGLE_LINE_UK_REGEX = new RegExp(`^(.+?)\\s+(${UK_POSTCODE_SPACED})$`);

const CA_POSTCODE_TEST = new RegExp(`^${CA_POSTCODE_BODY}$`);

const UNIT_OR_SUBPREMISE_REGEX =
  /^(?:apt|apartment|suite|ste|unit|floor|fl|room|rm|bldg|building|office|flat|box|p\.?\s*o\.?\s*box|c\/o|patro|budova|vchod|kancelář|kancelar|byt|č\.?\s*p\.?|č\.?\s*ev\.?)\b/iu;

const LEGAL_FORM_REGEX =
  /^(?:s\.?\s*r\.?\s*o\.?|a\.?\s*s\.?|v\.?\s*o\.?\s*s\.?|k\.?\s*s\.?|z\.?\s*s\.?|o\.?\s*s\.?|spol\.?\s*s\s*r\.?\s*o\.?|gmbh|ag|kg|ug|ltd\.?|llc|inc\.?|corp\.?|s\.?\s*a\.?|b\.?\s*v\.?|n\.?\s*v\.?)$/iu;

const STREET_KEYWORD_REGEX =
  /\b(?:street|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|drive|dr\.?|lane|ln\.?|parkway|pkwy\.?|court|ct\.?|way|place|pl\.?|square|sq\.?|ulice|ul\.?|náměstí|nám\.?|třída|tř\.?|nábřeží|nábř\.?|straße|strasse|str\.?|weg|platz|gasse|allee|rue|via|calle)\b/iu;

const readPostalToken = (
  rawCode: string | undefined,
  rawPrefix: string | undefined,
): PostalToken | undefined => {
  if (rawCode === undefined) return undefined;

  const postalCode = normalizePostalCode(rawCode);
  if (rawPrefix === undefined) return { postalCode };

  const country = POSTAL_COUNTRY_PREFIX[Str.toUpperCase(rawPrefix)];
  return country === undefined ? undefined : { postalCode, country };
};

const parseStandalonePostal = (
  segment: string,
  allowFourDigit: boolean,
): PostalToken | undefined => {
  const match = STANDALONE_POSTAL_REGEX.exec(segment);
  if (match === null) return undefined;

  const postal = readPostalToken(match[2], match[1]);
  if (postal === undefined) return undefined;
  if (
    !allowFourDigit &&
    postal.country === undefined &&
    parseStandalonePostalPattern.test(postal.postalCode)
  ) {
    return undefined;
  }
  return postal;
};

const looksLikeCity = (value: string, strictNoStreetWord = false): boolean => {
  const s = collapseSpaces(value);
  if (s.length < 2) return false;
  if (!looksLikeCityPattern.test(s)) return false;
  if (UNIT_OR_SUBPREMISE_REGEX.test(s)) return false;
  if (LEGAL_FORM_REGEX.test(s)) return false;
  if (looksLikeCityPattern2.test(s)) return false;
  if (looksLikeCityPattern3.test(s)) return false;
  if (looksLikeCityPattern4.test(s)) return false;
  if (strictNoStreetWord && STREET_KEYWORD_REGEX.test(s)) return false;
  return true;
};

const looksLikeDistrict = (value: string): boolean => {
  const s = collapseSpaces(value);
  return s.length >= 2 && !looksLikeDistrictPattern.test(s) && looksLikeCity(s);
};

const looksLikeStateCode = (value: string): boolean =>
  looksLikeStateCodePattern.test(collapseSpaces(value));

const looksLikeNumberedCzechCity = (value: string): boolean =>
  prahaPragueBrnoPattern.test(collapseSpaces(value));

const combineStreetParts = (parts: ReadonlyArray<string>): string | undefined => {
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) {
    const first = parts[0] ?? "";
    const second = parts[1] ?? "";
    // Czech ARES / Google Maps format: "Na Florenci 2116/15, Nové Město, 110 00 Praha 1"
    if (looksLikeDistrictPattern.test(first) && looksLikeDistrict(second)) {
      return first;
    }
  }
  return Arr.join(parts, ", ");
};

type AddressParts = Partial<Record<AddressField, string | undefined>>;

const ADDRESS_FIELDS: ReadonlyArray<AddressField> = ["street", "city", "postalCode", "country"];

const buildResult = (parts: AddressParts | undefined): ParsedAddress | undefined => {
  if (parts === undefined) return undefined;

  const result: Partial<Record<AddressField, string>> = {};
  let count = 0;
  for (const field of ADDRESS_FIELDS) {
    const value = parts[field];
    if (value === undefined || value === "") continue;
    result[field] = value;
    count += 1;
  }
  return count >= 2 ? result : undefined;
};

const trimPart = (part: string | undefined): string | undefined =>
  part === undefined ? undefined : Str.trim(part);

const parseSingleSegment = (segment: string): AddressParts | undefined =>
  parsePrefixedSingleLine(segment) ??
  parsePostalCitySingleLine(segment) ??
  parseUkSingleLine(segment);

// "Na Florenci 2116/15 CZ-110 00 Praha 1" or "CZ-110 00 Praha 1"
const parsePrefixedSingleLine = (segment: string): AddressParts | undefined => {
  const match = SINGLE_LINE_PREFIXED_REGEX.exec(segment);
  if (match === null) return undefined;

  const postal = readPostalToken(match[3], match[2]);
  if (postal === undefined) return undefined;

  const street = trimPart(match[1]);
  const city = Str.trim(match[4] ?? "");
  if (!looksLikeCity(city, street === undefined)) return undefined;
  return { street, ...postal, city };
};

// "Jankovcova 1522/53 170 00 Praha 7" or "170 00 Praha 7"
const parsePostalCitySingleLine = (segment: string): AddressParts | undefined => {
  const match = SINGLE_LINE_POSTAL_CITY_REGEX.exec(segment);
  if (match === null) return undefined;

  const street = trimPart(match[1]);
  const rawCode = match[2] ?? "";
  const city = Str.trim(match[3] ?? "");
  // Avoid treating house numbers like "10001 Main Street" as postal codes.
  const rejectStreetWord = street === undefined && isPlainFiveDigitPattern.test(rawCode);
  if (!looksLikeCity(city, rejectStreetWord)) return undefined;
  return { street, postalCode: normalizePostalCode(rawCode), city };
};

// "London SW1A 2AA"
const parseUkSingleLine = (segment: string): AddressParts | undefined => {
  const match = SINGLE_LINE_UK_REGEX.exec(segment);
  if (match === null) return undefined;

  const city = Str.trim(match[1] ?? "");
  if (!looksLikeCity(city, true)) return undefined;
  return { city, postalCode: normalizePostalCode(match[2] ?? "") };
};

const parseMultiSegment = (segments: ReadonlyArray<string>): AddressParts | undefined => {
  const country = parseTrailingCountry(segments);
  const remaining = country === undefined ? segments : segments.slice(0, -1);
  const last = remaining.at(-1);
  if (last === undefined) return undefined;
  if (remaining.length === 1) return parseSegmentWithCountry(last, country);

  const preceding = remaining.slice(0, -1);
  return (
    parseLeadingPostal(last, preceding, country) ??
    parseTrailingPostal(last, preceding, country) ??
    parseLastPostal(last, preceding, country) ??
    parsePenultimatePostal(last, preceding, country) ??
    parseWithoutPostal(last, preceding, country)
  );
};

const parseTrailingCountry = (segments: ReadonlyArray<string>): string | undefined => {
  const last = segments.at(-1);
  const previous = segments.at(-2);
  if (last === undefined || previous === undefined) return undefined;

  const allowIso2 = segments.length >= 3 || looksLikeDistrictPattern.test(previous);
  const hasCaPostal = CA_POSTCODE_TEST.test(previous) || zaZaZaPattern.test(previous);
  return parseCountrySegment(last, allowIso2, hasCaPostal);
};

const parseSegmentWithCountry = (
  segment: string,
  country: string | undefined,
): AddressParts | undefined => {
  const parsed = parseSingleSegment(segment);
  if (parsed !== undefined) return { ...parsed, country: country ?? parsed.country };
  if (country === undefined) return undefined;

  if (looksLikeDistrictPattern.test(segment) && !looksLikeNumberedCzechCity(segment)) {
    return { street: segment, country };
  }
  return looksLikeCity(segment) ? { city: segment, country } : undefined;
};

// "Street, 110 00 Praha 1" or "Street, CZ-110 00 Praha 1"
const parseLeadingPostal = (
  last: string,
  preceding: ReadonlyArray<string>,
  country: string | undefined,
): AddressParts | undefined => {
  const match = LEADING_POSTAL_REGEX.exec(last);
  if (match === null) return undefined;

  const postal = readPostalToken(match[2], match[1]);
  if (postal === undefined) return undefined;

  const city = Str.trim(match[3] ?? "");
  if (!looksLikeCity(city)) return undefined;

  return {
    street: combineStreetParts(preceding),
    city,
    postalCode: postal.postalCode,
    country: country ?? postal.country,
  };
};

// "Street, London SW1A 2AA" or "Street, Mountain View, CA 94043"
const parseTrailingPostal = (
  last: string,
  preceding: ReadonlyArray<string>,
  country: string | undefined,
): AddressParts | undefined => {
  const match = TRAILING_POSTAL_REGEX.exec(last);
  if (match === null) return undefined;

  const postal = readPostalToken(match[3], match[2]);
  if (postal === undefined) return undefined;

  const cityOrState = Str.trim(match[1] ?? "");
  const place = parseCityBeforePostal(cityOrState, preceding);
  if (place === undefined) return undefined;
  return { ...place, postalCode: postal.postalCode, country: country ?? postal.country };
};

// "Street, City, 110 00" or "Street, Mountain View, CA, 94043"
const parseLastPostal = (
  last: string,
  preceding: ReadonlyArray<string>,
  country: string | undefined,
): AddressParts | undefined => {
  const postal = parseStandalonePostal(last, true);
  const cityOrState = preceding.at(-1);
  if (postal === undefined || cityOrState === undefined) return undefined;

  const resolvedCountry = country ?? postal.country;
  if (preceding.length === 1) {
    const isCity =
      !looksLikeDistrictPattern.test(cityOrState) || looksLikeNumberedCzechCity(cityOrState);
    return {
      ...(isCity ? { city: cityOrState } : { street: cityOrState }),
      postalCode: postal.postalCode,
      country: resolvedCountry,
    };
  }

  const place = parseCityBeforePostal(cityOrState, preceding.slice(0, -1));
  if (place === undefined) return undefined;
  return { ...place, postalCode: postal.postalCode, country: resolvedCountry };
};

const parseCityBeforePostal = (
  cityOrState: string,
  preceding: ReadonlyArray<string>,
): { readonly street: string | undefined; readonly city: string } | undefined => {
  // Keep at least one segment for the street when the last two are city and state.
  const city = preceding.at(-1);
  if (
    preceding.length >= 2 &&
    looksLikeStateCode(cityOrState) &&
    city !== undefined &&
    looksLikeCity(city)
  ) {
    return { street: combineStreetParts(preceding.slice(0, -1)), city: `${city}, ${cityOrState}` };
  }
  if (!looksLikeCity(cityOrState)) return undefined;
  return { street: combineStreetParts(preceding), city: cityOrState };
};

// "Street, 110 00, Praha 1"
const parsePenultimatePostal = (
  last: string,
  preceding: ReadonlyArray<string>,
  country: string | undefined,
): AddressParts | undefined => {
  const postal = parseStandalonePostal(preceding.at(-1) ?? "", preceding.length > 1);
  if (postal === undefined || !looksLikeCity(last)) return undefined;
  return {
    street: combineStreetParts(preceding.slice(0, -1)),
    postalCode: postal.postalCode,
    city: last,
    country: country ?? postal.country,
  };
};

// "Friedrichstraße 123, Berlin, Germany" or "Jankovcova 1522/53, Praha 7"
const parseWithoutPostal = (
  city: string,
  streetParts: ReadonlyArray<string>,
  country: string | undefined,
): AddressParts | undefined => {
  if (!looksLikeCity(city)) return undefined;
  if (country !== undefined) return { street: combineStreetParts(streetParts), city, country };

  // Without a postal code or country, require a street number to avoid splitting prose.
  const [street = "", district] = streetParts;
  if (!looksLikeDistrictPattern.test(street)) return undefined;
  if (streetParts.length === 1) return { street, city };
  if (streetParts.length === 2 && looksLikeDistrict(district ?? "")) return { street, city };
  return undefined;
};

/**
 * Parses a pasted multi-part postal address into structured components.
 * Returns `undefined` for single-field values (just a street, just a city, just a postal code)
 * or non-address text so normal pastes are left untouched.
 */
export const parseAddress = (input: string): ParsedAddress | undefined => {
  const trimmed = Str.trim(input);
  if (trimmed.length < MIN_ADDRESS_LENGTH || trimmed.length > MAX_ADDRESS_LENGTH) {
    return undefined;
  }
  if (
    httpsPattern.test(trimmed) ||
    parseAddressPattern.test(trimmed) ||
    Str.includes("@")(trimmed)
  ) {
    return undefined;
  }
  if (parseAddressPattern2.test(trimmed)) {
    return undefined;
  }

  const unlabeled = Str.replace(adresaDloSidloPattern, "")(trimmed);
  const segments = Arr.filter(
    Arr.map(Str.split(Str.replace(/\r\n?/g, "\n")(unlabeled), segmentsPattern), collapseSpaces),
    (segment) => segment.length > 0,
  );

  if (segments.length === 1) return buildResult(parseSingleSegment(segments[0] ?? ""));
  return buildResult(parseMultiSegment(segments));
};

/**
 * Applies a pasted address to the current address fields.
 * - Sets the pasted target field to its extracted part (when extracted).
 * - Prefills other fields only when they are currently empty.
 * - Updates `country` (when `includeCountry !== false`) if `target === "country"`, if `country` is
 *   empty, or if `country` still holds `defaultCountry` while all other address fields are empty.
 * Returns `undefined` when the text is not a multi-part address or nothing applies.
 */
const applyAddressPasteImpl = (
  current: AddressFields,
  target: AddressField,
  pasted: string,
  options?: AddressPasteOptions,
): AddressFields | undefined => {
  const parsed = parseAddress(pasted);
  if (parsed === undefined) return undefined;

  const country = options?.includeCountry === false ? undefined : parsed.country;
  const next = {
    street: pasteTextField(current, target, "street", parsed.street),
    city: pasteTextField(current, target, "city", parsed.city),
    postalCode: pasteTextField(current, target, "postalCode", parsed.postalCode),
    country: pasteCountry(current, target, country, options?.defaultCountry),
  };

  // Intercept re-pasting the same address whenever the target has an extracted value.
  const targetValue = target === "country" ? country : parsed[target];
  if (
    targetValue !== undefined ||
    Arr.some(ADDRESS_FIELDS, (field) => next[field] !== current[field])
  ) {
    return next;
  }
  return undefined;
};

const pasteTextField = (
  current: AddressFields,
  target: AddressField,
  field: Exclude<AddressField, "country">,
  value: string | undefined,
): string => {
  if (value === undefined) return current[field];
  if (field === target || Str.trim(current[field]) === "") return value;
  return current[field];
};

const pasteCountry = (
  current: AddressFields,
  target: AddressField,
  value: string | undefined,
  defaultCountry: string | undefined,
): string => {
  if (value === undefined) return current.country;
  const currentCountry = Str.trim(current.country);
  if (target === "country" || currentCountry === "") return value;
  if (defaultCountry === undefined) return current.country;

  const isDefault = Str.toUpperCase(currentCountry) === Str.toUpperCase(Str.trim(defaultCountry));
  const allTextEmpty =
    Str.trim(current.street) === "" &&
    Str.trim(current.city) === "" &&
    Str.trim(current.postalCode) === "";
  return isDefault && allTextEmpty ? value : current.country;
};

/**
 * Paste-friendly wrapper for `onChangeText` inputs (such as React Native) that lack a separate
 * clipboard paste event. Ignores ordinary character-by-character typing and splits only sudden
 * multi-character insertions or multiline text.
 */
const applyAddressInputChangeImpl = (
  current: AddressFields,
  target: AddressField,
  nextValue: string,
  options?: AddressPasteOptions,
): AddressFields | undefined => {
  const delta = nextValue.length - current[target].length;
  if (delta < 4 && !Str.includes("\n")(nextValue)) return undefined;
  return applyAddressPaste(current, target, nextValue, options);
};

export const applyAddressPaste: {
  (
    target: AddressField,
    pasted: string,
    options?: AddressPasteOptions,
  ): (current: AddressFields) => AddressFields | undefined;
  (
    current: AddressFields,
    target: AddressField,
    pasted: string,
    options?: AddressPasteOptions,
  ): AddressFields | undefined;
} = Fn.dual((args) => Predicate.isObject(args[0]), applyAddressPasteImpl);

export const applyAddressInputChange: typeof applyAddressPaste = Fn.dual(
  (args) => Predicate.isObject(args[0]),
  applyAddressInputChangeImpl,
);
