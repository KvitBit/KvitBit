import type { LocaleSection } from "../../types";
import type { taxProfile as en } from "../en/taxProfile";

export const taxProfile = {
  "settings.taxProfile.title": "Daňový profil",
  "settings.taxProfile.optional": "Nepovinné",
  "settings.taxProfile.intro":
    "Údaje o vás, ktoré české daňové priznanie fyzických osôb (DPFDP7) potrebuje nad rámec účtovníctva: rodina, invalidita, nezdaniteľné časti základu dane a preddavky. Vyplňte len to, čo sa vás týka; prázdne polia sa neodosielajú.",
  "settings.taxProfile.managersOnly":
    "Daňový profil môžu zobraziť a upraviť len vlastníci a správcovia.",
  "settings.taxProfile.saved": "Daňový profil je uložený.",
  "settings.taxProfile.fixErrors": "Pred uložením opravte zvýraznené polia.",
  "settings.taxProfile.notSet": "Nevyplnené",

  "settings.taxProfile.taxpayer.title": "Daňovník a predvolené údaje pre podanie",
  "settings.taxProfile.taxpayer.intro":
    "Ak meno nevyplníte, použije sa meno vašej firmy. Predvolené územné pracovisko a režim výdavkov sa predvyplnia v exporte; finančný úrad v ňom vyberiete vy.",
  "settings.taxProfile.field.firstName": "Meno",
  "settings.taxProfile.field.lastName": "Priezvisko",
  "settings.taxProfile.field.title": "Titul",
  "settings.taxProfile.field.birthDate": "Dátum narodenia",
  "settings.taxProfile.field.birthNumber": "Rodné číslo",
  "settings.taxProfile.field.birthNumberHint": "9 alebo 10 číslic; lomka je nepovinná.",
  "settings.taxProfile.field.birthDateHint": "Len ak rodné číslo nebolo pridelené.",
  "settings.taxProfile.field.office": "Finančný úrad",
  "settings.taxProfile.field.workplace": "Predvolené územné pracovisko",
  "settings.taxProfile.field.workplaceHint": "4 číslice, napr. 2001.",
  "settings.taxProfile.field.expenseMode": "Predvolený spôsob uplatnenia výdavkov",
  "settings.taxProfile.field.czNace": "Hlavná činnosť (CZ-NACE)",
  "settings.taxProfile.field.czNaceHint": "Až 6 číslic, napr. 62010.",

  "settings.taxProfile.family.title": "Rodina",
  "settings.taxProfile.spouse.toggle": "Uplatniť zľavu na manželku/manžela",
  "settings.taxProfile.spouse.hint":
    "Manželka alebo manžel v spoločnej domácnosti, ktorí sa starali o dieťa do 3 rokov a mali za rok príjmy najviac 68 000 CZK.",
  "settings.taxProfile.spouse.legend": "Manželka/manžel",
  "settings.taxProfile.children.legend": "Deti",
  "settings.taxProfile.children.hint":
    "Vyživované deti v spoločnej domácnosti. Poradie a počet mesiacov zadávate za každé zdaňovacie obdobie nižšie.",
  "settings.taxProfile.children.empty": "Nie sú pridané žiadne deti.",
  "settings.taxProfile.children.add": "Pridať dieťa",
  "settings.taxProfile.children.remove": "Odobrať dieťa",
  "settings.taxProfile.children.heading": "Dieťa {number}",
  "settings.taxProfile.children.order1": "Prvé dieťa",
  "settings.taxProfile.children.order2": "Druhé dieťa",
  "settings.taxProfile.children.order3": "Tretie a ďalšie dieťa",

  "settings.taxProfile.disability.title": "Invalidita a ZTP/P",
  "settings.taxProfile.disability.label": "Invalidný dôchodok",
  "settings.taxProfile.disability.none": "Žiadny",
  "settings.taxProfile.disability.degree_1_2": "Prvého alebo druhého stupňa",
  "settings.taxProfile.disability.degree_3": "Tretieho stupňa",
  "settings.taxProfile.disability.hint":
    "Mesiace poberania dôchodku a držania preukazu ZTP/P zadajte nižšie pre každé zdaňovacie obdobie.",

  "settings.taxProfile.year.title": "Údaje za zdaňovacie obdobie",
  "settings.taxProfile.year.label": "Zdaňovacie obdobie",
  "settings.taxProfile.year.intro":
    "Údaje za jeden rok. Počet mesiacov znamená mesiace, keď podmienka platila.",
  "settings.taxProfile.year.activityMonths": "Počet mesiacov podnikania",
  "settings.taxProfile.year.spouseMonths": "Počet mesiacov zľavy na manželku/manžela",
  "settings.taxProfile.year.spouseZtppMonths":
    "Z toho mesiacov, keď mala manželka/manžel preukaz ZTP/P",
  "settings.taxProfile.year.disabilityMonths": "Počet mesiacov invalidného dôchodku",
  "settings.taxProfile.year.ztppMonths": "Počet mesiacov, keď ste mali preukaz ZTP/P",
  "settings.taxProfile.year.childMonths": "{name}: mesiacov v spoločnej domácnosti",
  "settings.taxProfile.year.childOrder": "{name}: poradie",
  "settings.taxProfile.year.childZtppMonths": "{name}: z toho mesiacov so ZTP/P",
  "settings.taxProfile.year.unnamedChild": "Dieťa {number}",

  "settings.taxProfile.deductions.legend": "Nezdaniteľné časti základu dane (§ 15)",
  "settings.taxProfile.deductions.giftsCzk": "Dary (CZK)",
  "settings.taxProfile.deductions.giftsHint":
    "Dajú sa odpočítať, ak dary dosiahnu viac než 2 % základu dane alebo aspoň 1 000 CZK; najviac 30 % základu dane.",
  "settings.taxProfile.deductions.mortgageInterestCzk": "Úroky z úveru na bývanie (CZK)",
  "settings.taxProfile.deductions.mortgageMonths": "Počet mesiacov platenia úrokov",
  "settings.taxProfile.deductions.mortgagePre2021": "Bývanie obstarané pred rokom 2021",
  "settings.taxProfile.deductions.mortgageHint":
    "Najviac 150 000 CZK ročne, pri bývaní obstaranom pred rokom 2021 najviac 300 000 CZK.",
  "settings.taxProfile.deductions.pensionCzk": "Penzijné sporenie (CZK)",
  "settings.taxProfile.deductions.lifeInsuranceCzk": "Súkromné životné poistenie (CZK)",
  "settings.taxProfile.deductions.dipCzk": "Dlhodobý investičný produkt, DIP (CZK)",
  "settings.taxProfile.deductions.longTermCareCzk": "Poistenie dlhodobej starostlivosti (CZK)",
  "settings.taxProfile.deductions.savingsHint":
    "Penzijné sporenie, životné poistenie, DIP a poistenie dlhodobej starostlivosti spolu najviac 48 000 CZK.",

  "settings.taxProfile.advances.legend": "Preddavky na daň",
  "settings.taxProfile.advances.employerWithholdingCzk": "Preddavky zrazené zamestnávateľmi (CZK)",
  "settings.taxProfile.advances.taxAdvancesCzk": "Zaplatené preddavky na daň (CZK)",
  "settings.taxProfile.advances.lumpSumAdvancesCzk": "Preddavky v paušálnom režime (CZK)",

  "settings.taxProfile.hint.invalid": "Skontrolujte formát.",
  "settings.taxProfile.hint.required": "Povinný údaj.",
  "settings.taxProfile.hint.birthNeeded":
    "Zadajte rodné číslo, a ak nebolo pridelené, dátum narodenia.",
  "settings.taxProfile.hint.futureDate": "Dátum nesmie byť v budúcnosti.",
  "settings.taxProfile.hint.months": "Zadajte celý počet mesiacov, najviac 12.",
  "settings.taxProfile.hint.czk": "Zadajte celé koruny.",
  "settings.taxProfile.hint.ztppAboveMonths": "Nesmie prekročiť počet mesiacov vyššie.",
  "settings.taxProfile.hint.orderMonthsAbove":
    "Deti rovnakého poradia majú spolu viac než 12 mesiacov.",
} as const satisfies LocaleSection<"sk", typeof en>;
