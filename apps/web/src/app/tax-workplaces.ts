import { TaxOfficeCode } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

// MOJE daně https://mojedane.gov.cz/dpr/epo_ciselnik?C=pracufo (52.2.00210).
// Group active rows (empty d_zaniku) by c_ufo, retaining c_pracufo and naz_pracufo without “ÚP ”.
const workplaces = {
  "451": [
    ["2001", "PRAHA 1"],
    ["2002", "PRAHA 2"],
    ["2003", "PRAHA 3"],
    ["2004", "PRAHA 4"],
    ["2005", "PRAHA 5"],
    ["2006", "PRAHA 6"],
    ["2007", "PRAHA 7"],
    ["2008", "PRAHA 8"],
    ["2009", "PRAHA 9"],
    ["2010", "PRAHA 10"],
    ["2011", "PRAHA-JIŽNÍ MĚSTO"],
    ["2012", "PRAHA-MODŘANY"],
  ],
  "452": [
    ["2101", "PRAHA-VÝCHOD"],
    ["2102", "PRAHA ZÁPAD"],
    ["2103", "BENEŠOV"],
    ["2104", "BEROUN"],
    ["2105", "BRANDÝS N.L. - ST.BOL."],
    ["2106", "ČÁSLAV"],
    ["2109", "HOŘOVICE"],
    ["2110", "KLADNO"],
    ["2111", "KOLÍN"],
    ["2112", "KRALUPY NAD VLTAVOU"],
    ["2113", "KUTNÁ HORA"],
    ["2114", "MĚLNÍK"],
    ["2115", "MLADÁ BOLESLAV"],
    ["2118", "NYMBURK"],
    ["2119", "PODĚBRADY"],
    ["2120", "PŘÍBRAM"],
    ["2121", "RAKOVNÍK"],
    ["2122", "ŘÍČANY"],
    ["2124", "SLANÝ"],
    ["2125", "VLAŠIM"],
  ],
  "453": [
    ["2201", "ČESKÉ BUDĚJOVICE"],
    ["2203", "ČESKÝ KRUMLOV"],
    ["2205", "JINDŘICHŮV HRADEC"],
    ["2208", "PÍSEK"],
    ["2209", "PRACHATICE"],
    ["2211", "STRAKONICE"],
    ["2212", "TÁBOR"],
  ],
  "454": [
    ["2301", "PLZEŇ"],
    ["2302", "PLZEŇ-SEVER"],
    ["2303", "PLZEŇ - JIH"],
    ["2305", "DOMAŽLICE"],
    ["2308", "KLATOVY"],
    ["2312", "ROKYCANY"],
    ["2313", "TACHOV"],
  ],
  "455": [
    ["2401", "KARLOVY VARY"],
    ["2403", "CHEB"],
    ["2407", "SOKOLOV"],
  ],
  "456": [
    ["2501", "ÚSTÍ NAD LABEM"],
    ["2503", "DĚČÍN"],
    ["2504", "CHOMUTOV"],
    ["2505", "KADAŇ"],
    ["2507", "LITOMĚŘICE"],
    ["2509", "LOUNY"],
    ["2510", "MOST"],
    ["2512", "ROUDNICE NAD LABEM"],
    ["2513", "RUMBURK"],
    ["2514", "TEPLICE"],
    ["2515", "ŽATEC"],
  ],
  "457": [
    ["2601", "LIBEREC"],
    ["2602", "ČESKÁ LÍPA"],
    ["2604", "JABLONEC NAD NISOU"],
    ["2607", "SEMILY"],
    ["2609", "TURNOV"],
  ],
  "458": [
    ["2701", "HRADEC KRÁLOVÉ"],
    ["2707", "JIČÍN"],
    ["2709", "NÁCHOD"],
    ["2712", "RYCHNOV NAD KNĚŽ."],
    ["2713", "TRUTNOV"],
  ],
  "459": [
    ["2801", "PARDUBICE"],
    ["2804", "CHRUDIM"],
    ["2808", "SVITAVY"],
    ["2809", "ÚSTÍ NAD ORLICÍ"],
    ["2810", "VYSOKÉ MÝTO"],
    ["2811", "ŽAMBERK"],
  ],
  "460": [
    ["2901", "JIHLAVA"],
    ["2903", "HAVLÍČKŮV BROD"],
    ["2910", "PELHŘIMOV"],
    ["2912", "TŘEBÍČ"],
    ["2913", "VELKÉ MEZIŘÍČÍ"],
    ["2914", "ŽĎÁR NAD SÁZAVOU"],
  ],
  "461": [
    ["3001", "BRNO I"],
    ["3002", "BRNO II"],
    ["3003", "BRNO III"],
    ["3004", "BRNO IV"],
    ["3005", "BRNO VENKOV"],
    ["3006", "BLANSKO"],
    ["3007", "BOSKOVICE"],
    ["3008", "BŘECLAV"],
    ["3010", "HODONÍN"],
    ["3011", "HUSTOPEČE"],
    ["3013", "KYJOV"],
    ["3018", "VESELÍ NAD MORAVOU"],
    ["3019", "VYŠKOV"],
    ["3020", "ZNOJMO"],
  ],
  "462": [
    ["3101", "OLOMOUC"],
    ["3102", "HRANICE"],
    ["3103", "JESENÍK"],
    ["3106", "PROSTĚJOV"],
    ["3107", "PŘEROV"],
    ["3108", "ŠTERNBERK"],
    ["3109", "ŠUMPERK"],
    ["3110", "ZÁBŘEH"],
  ],
  "463": [
    ["3201", "OSTRAVA I."],
    ["3202", "OSTRAVA II"],
    ["3203", "OSTRAVA III"],
    ["3205", "BRUNTÁL"],
    ["3207", "FRÝDEK-MÍSTEK"],
    ["3210", "HAVÍŘOV"],
    ["3212", "KARVINÁ"],
    ["3213", "KOPŘIVNICE"],
    ["3214", "KRNOV"],
    ["3215", "NOVÝ JIČÍN"],
    ["3216", "OPAVA"],
    ["3218", "TŘINEC"],
  ],
  "464": [
    ["3301", "ZLÍN"],
    ["3304", "KROMĚŘÍŽ"],
    ["3306", "OTROKOVICE"],
    ["3307", "ROŽNOV POD RADH."],
    ["3308", "UHERSKÝ BROD"],
    ["3309", "UHERSKÉ HRADIŠTĚ"],
    ["3310", "VALAŠSKÉ MEZIŘÍČÍ"],
    ["3312", "VSETÍN"],
  ],
} satisfies Record<TaxOfficeCode, ReadonlyArray<readonly [string, string]>>;

export const workplaceOffice = (code: string) =>
  Option.getOrUndefined(
    Arr.findFirst(TaxOfficeCode.literals, (office) =>
      Arr.some(workplaces[office], ([value]) => value === code),
    ),
  );

const isOffice = Schema.is(TaxOfficeCode);
export const workplaceOptions = ({
  office,
  current,
}: {
  readonly office: string | null;
  readonly current: string;
}) => {
  const rows = isOffice(office) ? workplaces[office] : Arr.flatten(Rec.values(workplaces));
  const options = Arr.map(rows, ([value, name]) => ({ value, label: `${name} (${value})` }));
  // Keep a saved historic code visible and clearable even if the directory no longer lists it.
  return current !== "" && !Arr.some(options, (item) => item.value === current)
    ? [{ value: current, label: current }, ...options]
    : options;
};
