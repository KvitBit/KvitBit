import type { LocaleSection } from "../../types";
import type { taxProfile as en } from "../en/taxProfile";

export const taxProfile = {
  "settings.taxProfile.title": "Daňový profil",
  "settings.taxProfile.optional": "Nepovinné",
  "settings.taxProfile.intro":
    "Údaje o vás, které přiznání k dani z příjmů fyzických osob (DPFDP7) potřebuje nad rámec účetnictví: rodina, invalidita, nezdanitelné části základu daně a zálohy. Vyplňte jen to, co se vás týká; prázdná pole se neodesílají.",
  "settings.taxProfile.managersOnly":
    "Daňový profil mohou zobrazit a upravit jen vlastníci a správci.",
  "settings.taxProfile.saved": "Daňový profil je uložen.",
  "settings.taxProfile.fixErrors": "Před uložením opravte zvýrazněná pole.",
  "settings.taxProfile.notSet": "Nevyplněno",

  "settings.taxProfile.taxpayer.title": "Poplatník a výchozí údaje pro podání",
  "settings.taxProfile.taxpayer.intro":
    "Když jméno nevyplníte, použije se jméno vaší firmy. Výchozí územní pracoviště a režim výdajů se předvyplní v exportu; finanční úřad v něm vyberete vy.",
  "settings.taxProfile.field.firstName": "Jméno",
  "settings.taxProfile.field.lastName": "Příjmení",
  "settings.taxProfile.field.title": "Titul",
  "settings.taxProfile.field.birthDate": "Datum narození",
  "settings.taxProfile.field.birthNumber": "Rodné číslo",
  "settings.taxProfile.field.birthNumberHint": "9 nebo 10 číslic; lomítko je nepovinné.",
  "settings.taxProfile.field.birthDateHint": "Jen pokud rodné číslo nebylo přiděleno.",
  "settings.taxProfile.field.office": "Finanční úřad",
  "settings.taxProfile.field.workplace": "Výchozí územní pracoviště",
  "settings.taxProfile.field.workplaceHint": "4 číslice, např. 2001.",
  "settings.taxProfile.field.expenseMode": "Výchozí způsob uplatnění výdajů",
  "settings.taxProfile.field.czNace": "Hlavní činnost (CZ-NACE)",
  "settings.taxProfile.field.czNaceHint": "Až 6 číslic, např. 62010.",

  "settings.taxProfile.family.title": "Rodina",
  "settings.taxProfile.spouse.toggle": "Uplatnit slevu na manželku/manžela",
  "settings.taxProfile.spouse.hint":
    "Manželka nebo manžel ve společné domácnosti, kteří pečovali o dítě do 3 let a měli za rok příjmy nejvýše 68 000 Kč.",
  "settings.taxProfile.spouse.legend": "Manželka/manžel",
  "settings.taxProfile.children.legend": "Děti",
  "settings.taxProfile.children.hint":
    "Vyživované děti ve společné domácnosti. Pořadí a počet měsíců zadáváte za každé zdaňovací období níže.",
  "settings.taxProfile.children.empty": "Žádné děti nejsou přidány.",
  "settings.taxProfile.children.add": "Přidat dítě",
  "settings.taxProfile.children.remove": "Odebrat dítě",
  "settings.taxProfile.children.heading": "Dítě {number}",
  "settings.taxProfile.children.order1": "První dítě",
  "settings.taxProfile.children.order2": "Druhé dítě",
  "settings.taxProfile.children.order3": "Třetí a další dítě",

  "settings.taxProfile.disability.title": "Invalidita a ZTP/P",
  "settings.taxProfile.disability.label": "Invalidní důchod",
  "settings.taxProfile.disability.none": "Žádný",
  "settings.taxProfile.disability.degree_1_2": "Prvního nebo druhého stupně",
  "settings.taxProfile.disability.degree_3": "Třetího stupně",
  "settings.taxProfile.disability.hint":
    "Měsíce pobírání důchodu a držení průkazu ZTP/P zadejte níže pro každé zdaňovací období.",

  "settings.taxProfile.year.title": "Údaje za zdaňovací období",
  "settings.taxProfile.year.label": "Zdaňovací období",
  "settings.taxProfile.year.intro":
    "Údaje za jeden rok. Počet měsíců znamená měsíce, kdy podmínka platila.",
  "settings.taxProfile.year.activityMonths": "Počet měsíců podnikání",
  "settings.taxProfile.year.spouseMonths": "Počet měsíců slevy na manželku/manžela",
  "settings.taxProfile.year.spouseZtppMonths":
    "Z toho měsíců, kdy byla manželka/manžel držitelem ZTP/P",
  "settings.taxProfile.year.disabilityMonths": "Počet měsíců invalidního důchodu",
  "settings.taxProfile.year.ztppMonths": "Počet měsíců, kdy jste byli držitelem průkazu ZTP/P",
  "settings.taxProfile.year.childMonths": "{name}: měsíců ve společné domácnosti",
  "settings.taxProfile.year.childOrder": "{name}: pořadí",
  "settings.taxProfile.year.childZtppMonths": "{name}: z toho měsíců se ZTP/P",
  "settings.taxProfile.year.unnamedChild": "Dítě {number}",

  "settings.taxProfile.deductions.legend": "Nezdanitelné části základu daně (§ 15)",
  "settings.taxProfile.deductions.giftsCzk": "Dary (Kč)",
  "settings.taxProfile.deductions.giftsHint":
    "Lze odečíst, pokud dary dosáhnou více než 2 % základu daně nebo alespoň 1 000 Kč; nejvýše 30 % základu daně.",
  "settings.taxProfile.deductions.mortgageInterestCzk": "Úroky z úvěru na bydlení (Kč)",
  "settings.taxProfile.deductions.mortgageMonths": "Počet měsíců placení úroků",
  "settings.taxProfile.deductions.mortgagePre2021": "Bydlení pořízené před rokem 2021",
  "settings.taxProfile.deductions.mortgageHint":
    "Nejvýše 150 000 Kč ročně, u bydlení pořízeného před rokem 2021 nejvýše 300 000 Kč.",
  "settings.taxProfile.deductions.pensionCzk": "Penzijní spoření (Kč)",
  "settings.taxProfile.deductions.lifeInsuranceCzk": "Soukromé životní pojištění (Kč)",
  "settings.taxProfile.deductions.dipCzk": "Dlouhodobý investiční produkt, DIP (Kč)",
  "settings.taxProfile.deductions.longTermCareCzk": "Pojištění dlouhodobé péče (Kč)",
  "settings.taxProfile.deductions.savingsHint":
    "Penzijní spoření, životní pojištění, DIP a pojištění dlouhodobé péče dohromady nejvýše 48 000 Kč.",

  "settings.taxProfile.advances.legend": "Zálohy na daň",
  "settings.taxProfile.advances.employerWithholdingCzk": "Zálohy sražené zaměstnavateli (Kč)",
  "settings.taxProfile.advances.taxAdvancesCzk": "Zaplacené zálohy na daň (Kč)",
  "settings.taxProfile.advances.lumpSumAdvancesCzk": "Zálohy v paušálním režimu (Kč)",

  "settings.taxProfile.hint.invalid": "Zkontrolujte formát.",
  "settings.taxProfile.hint.required": "Povinný údaj.",
  "settings.taxProfile.hint.birthNeeded":
    "Zadejte rodné číslo, a pokud nebylo přiděleno, datum narození.",
  "settings.taxProfile.hint.futureDate": "Datum nesmí být v budoucnosti.",
  "settings.taxProfile.hint.months": "Zadejte celý počet měsíců, nejvýše 12.",
  "settings.taxProfile.hint.czk": "Zadejte celé koruny.",
  "settings.taxProfile.hint.ztppAboveMonths": "Nesmí překročit počet měsíců výše.",
  "settings.taxProfile.hint.orderMonthsAbove":
    "Děti se stejným pořadím mají dohromady více než 12 měsíců.",
} as const satisfies LocaleSection<"cs", typeof en>;
