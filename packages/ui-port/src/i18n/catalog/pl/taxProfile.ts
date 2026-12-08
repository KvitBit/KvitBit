import type { LocaleSection } from "../../types";
import type { taxProfile as en } from "../en/taxProfile";

export const taxProfile = {
  "settings.taxProfile.title": "Profil podatkowy",
  "settings.taxProfile.optional": "Opcjonalne",
  "settings.taxProfile.intro":
    "Dane o Tobie, których czeskie zeznanie podatkowe osób fizycznych (DPFDP7) wymaga poza księgami: rodzina, niepełnosprawność, odliczenia i zaliczki. Wypełnij tylko to, co Cię dotyczy; puste pola nie są wysyłane.",
  "settings.taxProfile.managersOnly":
    "Profil podatkowy mogą wyświetlać i edytować tylko właściciele i administratorzy.",
  "settings.taxProfile.saved": "Profil podatkowy zapisany.",
  "settings.taxProfile.fixErrors": "Przed zapisaniem popraw wyróżnione pola.",
  "settings.taxProfile.notSet": "Nie ustawiono",

  "settings.taxProfile.taxpayer.title": "Podatnik i domyślne dane zeznania",
  "settings.taxProfile.taxpayer.intro":
    "Jeśli nie podasz imienia i nazwiska, użyta zostanie nazwa Twojej firmy. Domyślna placówka terytorialna i tryb wydatków wypełniają eksport; urząd skarbowy wybierasz w nim sam.",
  "settings.taxProfile.field.firstName": "Imię",
  "settings.taxProfile.field.lastName": "Nazwisko",
  "settings.taxProfile.field.title": "Tytuł naukowy",
  "settings.taxProfile.field.birthDate": "Data urodzenia",
  "settings.taxProfile.field.birthNumber": "Numer urodzenia (rodné číslo)",
  "settings.taxProfile.field.birthNumberHint": "9 lub 10 cyfr; ukośnik jest opcjonalny.",
  "settings.taxProfile.field.birthDateHint": "Tylko gdy nie nadano numeru urodzenia.",
  "settings.taxProfile.field.office": "Urząd skarbowy",
  "settings.taxProfile.field.workplace": "Domyślna placówka terytorialna",
  "settings.taxProfile.field.workplaceHint": "4 cyfry, np. 2001.",
  "settings.taxProfile.field.expenseMode": "Domyślny sposób rozliczania kosztów",
  "settings.taxProfile.field.czNace": "Główna działalność (CZ-NACE)",
  "settings.taxProfile.field.czNaceHint": "Do 6 cyfr, np. 62010.",

  "settings.taxProfile.family.title": "Rodzina",
  "settings.taxProfile.spouse.toggle": "Skorzystaj z ulgi na małżonka",
  "settings.taxProfile.spouse.hint":
    "Małżonek we wspólnym gospodarstwie domowym, który opiekował się dzieckiem do 3 lat i miał w roku dochody nie wyższe niż 68 000 CZK.",
  "settings.taxProfile.spouse.legend": "Małżonek",
  "settings.taxProfile.children.legend": "Dzieci",
  "settings.taxProfile.children.hint":
    "Dzieci na utrzymaniu we wspólnym gospodarstwie domowym. Kolejność i liczbę miesięcy podajesz osobno dla każdego roku podatkowego poniżej.",
  "settings.taxProfile.children.empty": "Nie dodano dzieci.",
  "settings.taxProfile.children.add": "Dodaj dziecko",
  "settings.taxProfile.children.remove": "Usuń dziecko",
  "settings.taxProfile.children.heading": "Dziecko {number}",
  "settings.taxProfile.children.order1": "Pierwsze dziecko",
  "settings.taxProfile.children.order2": "Drugie dziecko",
  "settings.taxProfile.children.order3": "Trzecie i kolejne dziecko",

  "settings.taxProfile.disability.title": "Niepełnosprawność i ZTP/P",
  "settings.taxProfile.disability.label": "Renta z tytułu niezdolności do pracy",
  "settings.taxProfile.disability.none": "Brak",
  "settings.taxProfile.disability.degree_1_2": "Pierwszego lub drugiego stopnia",
  "settings.taxProfile.disability.degree_3": "Trzeciego stopnia",
  "settings.taxProfile.disability.hint":
    "Miesiące pobierania renty i posiadania legitymacji ZTP/P podaj poniżej dla każdego roku podatkowego.",

  "settings.taxProfile.year.title": "Dane roczne",
  "settings.taxProfile.year.label": "Rok podatkowy",
  "settings.taxProfile.year.intro":
    "Dane za jeden rok podatkowy. Liczba miesięcy to miesiące, w których warunek był spełniony.",
  "settings.taxProfile.year.activityMonths": "Miesiące prowadzenia działalności",
  "settings.taxProfile.year.spouseMonths": "Miesiące ulgi na małżonka",
  "settings.taxProfile.year.spouseZtppMonths": "W tym miesiące, gdy małżonek miał ZTP/P",
  "settings.taxProfile.year.disabilityMonths": "Miesiące pobierania renty",
  "settings.taxProfile.year.ztppMonths": "Miesiące posiadania legitymacji ZTP/P",
  "settings.taxProfile.year.childMonths": "{name}: miesiące we wspólnym gospodarstwie",
  "settings.taxProfile.year.childOrder": "{name}: kolejność",
  "settings.taxProfile.year.childZtppMonths": "{name}: w tym miesiące z ZTP/P",
  "settings.taxProfile.year.unnamedChild": "Dziecko {number}",

  "settings.taxProfile.deductions.legend": "Odliczenia od podstawy (§ 15)",
  "settings.taxProfile.deductions.giftsCzk": "Darowizny (CZK)",
  "settings.taxProfile.deductions.giftsHint":
    "Można je odliczyć, gdy łącznie wynoszą więcej niż 2 % podstawy opodatkowania lub co najmniej 1 000 CZK; najwyżej 30 % podstawy.",
  "settings.taxProfile.deductions.mortgageInterestCzk": "Odsetki od kredytu mieszkaniowego (CZK)",
  "settings.taxProfile.deductions.mortgageMonths": "Miesiące spłaty odsetek",
  "settings.taxProfile.deductions.mortgagePre2021": "Mieszkanie nabyte przed 2021 r.",
  "settings.taxProfile.deductions.mortgageHint":
    "Najwyżej 150 000 CZK rocznie lub 300 000 CZK dla mieszkania nabytego przed 2021 r.",
  "settings.taxProfile.deductions.pensionCzk": "Oszczędzanie emerytalne (CZK)",
  "settings.taxProfile.deductions.lifeInsuranceCzk": "Prywatne ubezpieczenie na życie (CZK)",
  "settings.taxProfile.deductions.dipCzk": "Długoterminowy produkt inwestycyjny, DIP (CZK)",
  "settings.taxProfile.deductions.longTermCareCzk": "Ubezpieczenie opieki długoterminowej (CZK)",
  "settings.taxProfile.deductions.savingsHint":
    "Oszczędzanie emerytalne, ubezpieczenie na życie, DIP i ubezpieczenie opieki długoterminowej łącznie najwyżej 48 000 CZK.",

  "settings.taxProfile.advances.legend": "Zaliczki na podatek",
  "settings.taxProfile.advances.employerWithholdingCzk": "Zaliczki pobrane przez pracodawców (CZK)",
  "settings.taxProfile.advances.taxAdvancesCzk": "Wpłacone zaliczki na podatek (CZK)",
  "settings.taxProfile.advances.lumpSumAdvancesCzk": "Zaliczki w systemie ryczałtowym (CZK)",

  "settings.taxProfile.hint.invalid": "Sprawdź format.",
  "settings.taxProfile.hint.required": "Pole wymagane.",
  "settings.taxProfile.hint.birthNeeded":
    "Podaj numer urodzenia, a jeśli nie został nadany, datę urodzenia.",
  "settings.taxProfile.hint.futureDate": "Data nie może być z przyszłości.",
  "settings.taxProfile.hint.months": "Podaj pełną liczbę miesięcy, najwyżej 12.",
  "settings.taxProfile.hint.czk": "Podaj pełne korony.",
  "settings.taxProfile.hint.ztppAboveMonths": "Nie może przekraczać liczby miesięcy powyżej.",
  "settings.taxProfile.hint.orderMonthsAbove":
    "Dzieci tej samej kolejności łącznie mają więcej niż 12 miesięcy.",
} as const satisfies LocaleSection<"pl", typeof en>;
