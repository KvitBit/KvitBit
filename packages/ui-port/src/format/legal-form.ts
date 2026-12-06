import * as Fn from "effect/Function";
import * as Str from "effect/String";
import type { Locale } from "../i18n/locale";

// Czech Statistical Office code lists 56 (FORMA) and 149 (ROSFORMA),
// plus historical code 102 used in ARES records.
export const legalFormLabels: ReadonlyMap<string, Readonly<Record<Locale, string>>> = new Map([
  ["100", { cs: "Podnikající fyzická osoba tuzemská", en: "Domestic sole trader" }],
  ["101", { cs: "Fyzická osoba podnikající (OSVČ)", en: "Sole trader (OSVČ)" }],
  [
    "102",
    {
      cs: "Fyzická osoba podnikající dle živnostenského zákona zapsaná v obchodním rejstříku",
      en: "Sole trader registered in the Commercial Register",
    },
  ],
  [
    "105",
    {
      cs: "Fyzická osoba podnikající dle jiných zákonů než živnostenského a zákona o zemědělství",
      en: "Self-employed person under special legislation",
    },
  ],
  ["107", { cs: "Zemědělský podnikatel - fyzická osoba", en: "Self-employed farmer" }],
  ["111", { cs: "Veřejná obchodní společnost", en: "General partnership (v.o.s.)" }],
  ["112", { cs: "Společnost s ručením omezeným", en: "Limited liability company (s.r.o.)" }],
  ["113", { cs: "Komanditní společnost", en: "Limited partnership (k.s.)" }],
  ["115", { cs: "Společný podnik", en: "Joint venture" }],
  ["116", { cs: "Zájmové sdružení", en: "Special-interest association" }],
  ["117", { cs: "Nadace", en: "Foundation" }],
  ["118", { cs: "Nadační fond", en: "Endowment fund" }],
  ["121", { cs: "Akciová společnost", en: "Joint-stock company (a.s.)" }],
  ["141", { cs: "Obecně prospěšná společnost", en: "Public benefit corporation" }],
  ["145", { cs: "Společenství vlastníků jednotek", en: "Unit owners’ association" }],
  ["151", { cs: "Komoditní burza", en: "Commodity exchange" }],
  [
    "152",
    { cs: "Garanční fond obchodníků s cennými papíry", en: "Securities Dealers Guarantee Fund" },
  ],
  ["161", { cs: "Ústav", en: "Institute" }],
  ["205", { cs: "Družstvo", en: "Cooperative" }],
  ["301", { cs: "Státní podnik", en: "State enterprise" }],
  ["302", { cs: "Národní podnik", en: "National enterprise" }],
  ["313", { cs: "Česká národní banka", en: "Czech National Bank" }],
  ["325", { cs: "Organizační složka státu", en: "State organisational unit" }],
  ["326", { cs: "Stálý rozhodčí soud", en: "Permanent court of arbitration" }],
  [
    "331",
    {
      cs: "Příspěvková organizace zřízená územním samosprávným celkem",
      en: "Organisation funded by a local or regional authority",
    },
  ],
  ["332", { cs: "Státní příspěvková organizace", en: "State-funded organisation" }],
  ["334", { cs: "Veřejná kulturní instituce", en: "Public cultural institution" }],
  ["352", { cs: "Státní organizace Správa železnic", en: "Railway Administration" }],
  ["353", { cs: "Rada pro veřejný dohled nad auditem", en: "Public Audit Oversight Board" }],
  ["361", { cs: "Veřejnoprávní instituce (ČT,ČRo,ČTK)", en: "Public-service media institution" }],
  ["362", { cs: "Česká tisková kancelář", en: "Czech News Agency" }],
  ["381", { cs: "Fond (ze zákona)", en: "Statutory fund" }],
  [
    "382",
    {
      cs: "Státní fond ze zákona nezapisující se do obchodního rejstříku",
      en: "Statutory state fund outside the Commercial Register",
    },
  ],
  ["391", { cs: "Zdravotní pojišťovna", en: "Health insurance fund" }],
  ["392", { cs: "Všeobecná zdravotní pojišťovna", en: "General Health Insurance Company" }],
  [
    "421",
    { cs: "Odštěpný závod zahraniční právnické osoby", en: "Branch of a foreign legal entity" },
  ],
  [
    "422",
    {
      cs: "Organizační složka zahraničního nadačního fondu",
      en: "Organisational unit of a foreign endowment fund",
    },
  ],
  [
    "423",
    {
      cs: "Organizační složka zahraniční nadace",
      en: "Organisational unit of a foreign foundation",
    },
  ],
  ["424", { cs: "Zahraniční fyzická osoba", en: "Foreign individual" }],
  ["425", { cs: "Odštěpný závod zahraniční fyzické osoby", en: "Branch of a foreign individual" }],
  ["426", { cs: "Zastoupení zahraniční banky", en: "Representative office of a foreign bank" }],
  [
    "501",
    {
      cs: "Odštěpný závod nebo jiná organizační složka podniku zapisující se do obchodního rejstříku",
      en: "Enterprise branch or other unit registered in the Commercial Register",
    },
  ],
  [
    "521",
    {
      cs: "Samostatná drobná provozovna obecního úřadu",
      en: "Independent small municipal establishment",
    },
  ],
  [
    "525",
    {
      cs: "Vnitřní organizační jednotka organizační složky státu",
      en: "Internal unit of a state organisational unit",
    },
  ],
  ["541", { cs: "Podílový, penzijní fond", en: "Investment or pension fund" }],
  [
    "601",
    { cs: "Vysoká škola (veřejná, státní)", en: "Public or state higher education institution" },
  ],
  ["641", { cs: "Školská právnická osoba", en: "Educational legal entity" }],
  ["661", { cs: "Veřejná výzkumná instituce", en: "Public research institution" }],
  [
    "704",
    {
      cs: "Zvláštní organizace pro zastoupení českých zájmů v mezinárodních nevládních organizacích",
      en: "Organisation representing Czech interests in international NGOs",
    },
  ],
  [
    "705",
    {
      cs: "Podnik nebo hospodářské zařízení sdružení",
      en: "Enterprise or business establishment of an association",
    },
  ],
  ["706", { cs: "Spolek", en: "Association" }],
  ["707", { cs: "Odborová organizace", en: "Trade union" }],
  ["708", { cs: "Organizace zaměstnavatelů", en: "Employers’ organisation" }],
  ["711", { cs: "Politická strana, politické hnutí", en: "Political party or movement" }],
  [
    "715",
    {
      cs: "Podnik nebo hospodářské zařízení politické strany",
      en: "Enterprise or business establishment of a political party",
    },
  ],
  ["721", { cs: "Církve a náboženské společnosti", en: "Church or religious society" }],
  ["722", { cs: "Evidované církevní právnické osoby", en: "Registered church legal entity" }],
  [
    "723",
    {
      cs: "Svazy církví a náboženských společností",
      en: "Union of churches and religious societies",
    },
  ],
  [
    "733",
    {
      cs: "Organizační jednotka odborové organizace a organizace zaměstnavatelů",
      en: "Unit of a trade union or employers’ organisation",
    },
  ],
  [
    "734",
    {
      cs: "Organizační jednotka zvláštní organizace pro zastoupení českých zájmů v mezinárodních nevládních organizacích",
      en: "Unit of an organisation representing Czech interests in international NGOs",
    },
  ],
  ["736", { cs: "Pobočný spolek", en: "Branch association" }],
  ["741", { cs: "Stavovská organizace - profesní komora", en: "Professional chamber" }],
  ["745", { cs: "Komora (s výjimkou profesních komor)", en: "Non-professional chamber" }],
  [
    "751",
    {
      cs: "Zájmové sdružení právnických osob",
      en: "Special-interest association of legal entities",
    },
  ],
  ["761", { cs: "Honební společenstvo", en: "Hunting landowners’ association" }],
  ["771", { cs: "Dobrovolný svazek obcí", en: "Voluntary association of municipalities" }],
  [
    "801",
    {
      cs: "Obec nebo městská část hlavního města Prahy",
      en: "Municipality or Prague municipal district",
    },
  ],
  ["804", { cs: "Kraj a hl.m.Praha", en: "Region or City of Prague" }],
  ["811", { cs: "Městská část, městský obvod", en: "Municipal district or borough" }],
  ["901", { cs: "Zastupitelský orgán jiných států", en: "Representative body of a foreign state" }],
  ["906", { cs: "Zahraniční spolek", en: "Foreign association" }],
  ["907", { cs: "Mezinárodní odborová organizace", en: "International trade union" }],
  [
    "908",
    { cs: "Mezinárodní organizace zaměstnavatelů", en: "International employers’ organisation" },
  ],
  [
    "911",
    {
      cs: "Zahraniční kulturní, informační středisko, rozhlasová, tisková a televizní agentura",
      en: "Foreign cultural or information centre or media agency",
    },
  ],
  [
    "921",
    { cs: "Mezinárodní nevládní organizace", en: "International non-governmental organisation" },
  ],
  [
    "922",
    {
      cs: "Organizační jednotka mezinárodní nevládní organizace",
      en: "Unit of an international non-governmental organisation",
    },
  ],
  [
    "931",
    { cs: "Evropské hospodářské zájmové sdružení", en: "European Economic Interest Grouping" },
  ],
  ["932", { cs: "Evropská společnost", en: "European Company (SE)" }],
  ["933", { cs: "Evropská družstevní společnost", en: "European Cooperative Society (SCE)" }],
  ["936", { cs: "Zahraniční pobočný spolek", en: "Foreign branch association" }],
  [
    "941",
    {
      cs: "Evropské seskupení pro územní spolupráci",
      en: "European Grouping of Territorial Cooperation",
    },
  ],
  [
    "950",
    {
      cs: "Subjekt právním řádem výslovně neupravený",
      en: "Entity without an expressly defined legal form",
    },
  ],
  [
    "951",
    {
      cs: "Mezinárodní vojenská organizace vzniklá na základě mezinárodní smlouvy",
      en: "International military organisation established by treaty",
    },
  ],
  [
    "952",
    {
      cs: "Konsorcium evropské výzkumné infrastruktury",
      en: "European Research Infrastructure Consortium",
    },
  ],
  [
    "960",
    {
      cs: "Právnická osoba zřízená zvláštním zákonem zapisovaná do veřejného rejstříku",
      en: "Statutory legal entity registered in a public register",
    },
  ],
  ["961", { cs: "Svěřenský fond", en: "Trust fund" }],
  ["962", { cs: "Zahraniční svěřenský fond", en: "Foreign trust fund" }],
  [
    "963",
    {
      cs: "Národní akreditační úřad pro terciární vzdělávání",
      en: "National Accreditation Authority for Tertiary Education",
    },
  ],
  [
    "964",
    {
      cs: "Historická právnická osoba – církevní fond",
      en: "Historical legal entity (church fund)",
    },
  ],
]);

export const legalFormLabel: {
  (locale: Locale): (value: string | null | undefined) => string | null;
  (value: string | null | undefined, locale: Locale): string | null;
} = Fn.dual(2, (value: string | null | undefined, locale: Locale): string | null => {
  const trimmed = Str.trim(value ?? "");
  return trimmed === "" || trimmed === "000"
    ? null
    : (legalFormLabels.get(trimmed)?.[locale] ?? trimmed);
});

export const legalFormHint: {
  (locale: Locale): (value: string) => string | undefined;
  (value: string, locale: Locale): string | undefined;
} = Fn.dual(
  2,
  (value: string, locale: Locale): string | undefined =>
    legalFormLabels.get(Str.trim(value))?.[locale],
);
