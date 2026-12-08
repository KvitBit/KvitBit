import type { LocaleSection } from "../../types";
import type { taxProfile as en } from "../en/taxProfile";

export const taxProfile = {
  "settings.taxProfile.title": "Податковий профіль",
  "settings.taxProfile.optional": "Необов'язково",
  "settings.taxProfile.intro":
    "Відомості про вас, яких чеська декларація з податку на доходи фізичних осіб (DPFDP7) потребує понад облік: сім'я, інвалідність, податкові відрахування та авансові платежі. Заповніть лише те, що вас стосується; порожні поля не надсилаються.",
  "settings.taxProfile.managersOnly":
    "Переглядати й редагувати податковий профіль можуть лише власники та адміністратори.",
  "settings.taxProfile.saved": "Податковий профіль збережено.",
  "settings.taxProfile.fixErrors": "Перед збереженням виправте виділені поля.",
  "settings.taxProfile.notSet": "Не вказано",

  "settings.taxProfile.taxpayer.title": "Платник податку та типові дані для подання",
  "settings.taxProfile.taxpayer.intro":
    "Якщо не вказати ім'я, буде використано назву вашої фірми. Типове територіальне відділення та режим витрат підставляються в експорт; податкову інспекцію ви обираєте там самі.",
  "settings.taxProfile.field.firstName": "Ім'я",
  "settings.taxProfile.field.lastName": "Прізвище",
  "settings.taxProfile.field.title": "Науковий ступінь",
  "settings.taxProfile.field.birthDate": "Дата народження",
  "settings.taxProfile.field.birthNumber": "Персональний номер (rodné číslo)",
  "settings.taxProfile.field.birthNumberHint": "9 або 10 цифр; скісна риска необов'язкова.",
  "settings.taxProfile.field.birthDateHint": "Лише якщо персональний номер не присвоєно.",
  "settings.taxProfile.field.office": "Податкова інспекція",
  "settings.taxProfile.field.workplace": "Типове територіальне відділення",
  "settings.taxProfile.field.workplaceHint": "4 цифри, наприклад 2001.",
  "settings.taxProfile.field.expenseMode": "Типовий спосіб обліку витрат",
  "settings.taxProfile.field.czNace": "Основний вид діяльності (CZ-NACE)",
  "settings.taxProfile.field.czNaceHint": "До 6 цифр, наприклад 62010.",

  "settings.taxProfile.family.title": "Сім'я",
  "settings.taxProfile.spouse.toggle": "Застосувати знижку на дружину/чоловіка",
  "settings.taxProfile.spouse.hint":
    "Дружина або чоловік у спільному господарстві, які доглядали дитину до 3 років і мали за рік дохід не більше 68 000 CZK.",
  "settings.taxProfile.spouse.legend": "Дружина/чоловік",
  "settings.taxProfile.children.legend": "Діти",
  "settings.taxProfile.children.hint":
    "Діти на утриманні у спільному господарстві. Порядок і кількість місяців вказуються окремо для кожного податкового року нижче.",
  "settings.taxProfile.children.empty": "Дітей не додано.",
  "settings.taxProfile.children.add": "Додати дитину",
  "settings.taxProfile.children.remove": "Видалити дитину",
  "settings.taxProfile.children.heading": "Дитина {number}",
  "settings.taxProfile.children.order1": "Перша дитина",
  "settings.taxProfile.children.order2": "Друга дитина",
  "settings.taxProfile.children.order3": "Третя й наступна дитина",

  "settings.taxProfile.disability.title": "Інвалідність і ZTP/P",
  "settings.taxProfile.disability.label": "Пенсія по інвалідності",
  "settings.taxProfile.disability.none": "Немає",
  "settings.taxProfile.disability.degree_1_2": "Першого або другого ступеня",
  "settings.taxProfile.disability.degree_3": "Третього ступеня",
  "settings.taxProfile.disability.hint":
    "Місяці отримання пенсії та володіння посвідченням ZTP/P вкажіть нижче для кожного податкового року.",

  "settings.taxProfile.year.title": "Річні дані",
  "settings.taxProfile.year.label": "Податковий рік",
  "settings.taxProfile.year.intro":
    "Дані за один податковий рік. Кількість місяців — це місяці, коли умова виконувалася.",
  "settings.taxProfile.year.activityMonths": "Місяці підприємницької діяльності",
  "settings.taxProfile.year.spouseMonths": "Місяці знижки на дружину/чоловіка",
  "settings.taxProfile.year.spouseZtppMonths": "З них місяці, коли дружина/чоловік мали ZTP/P",
  "settings.taxProfile.year.disabilityMonths": "Місяці пенсії по інвалідності",
  "settings.taxProfile.year.ztppMonths": "Місяці володіння посвідченням ZTP/P",
  "settings.taxProfile.year.childMonths": "{name}: місяці у спільному господарстві",
  "settings.taxProfile.year.childOrder": "{name}: порядок",
  "settings.taxProfile.year.childZtppMonths": "{name}: з них місяці з ZTP/P",
  "settings.taxProfile.year.unnamedChild": "Дитина {number}",

  "settings.taxProfile.deductions.legend": "Податкові відрахування (§ 15)",
  "settings.taxProfile.deductions.giftsCzk": "Пожертви (CZK)",
  "settings.taxProfile.deductions.giftsHint":
    "Відраховуються, якщо разом становлять більше ніж 2 % податкової бази або щонайменше 1 000 CZK; не більше 30 % бази.",
  "settings.taxProfile.deductions.mortgageInterestCzk": "Відсотки за житловим кредитом (CZK)",
  "settings.taxProfile.deductions.mortgageMonths": "Місяці сплати відсотків",
  "settings.taxProfile.deductions.mortgagePre2021": "Житло придбано до 2021 року",
  "settings.taxProfile.deductions.mortgageHint":
    "Не більше 150 000 CZK на рік або 300 000 CZK для житла, придбаного до 2021 року.",
  "settings.taxProfile.deductions.pensionCzk": "Пенсійні заощадження (CZK)",
  "settings.taxProfile.deductions.lifeInsuranceCzk": "Приватне страхування життя (CZK)",
  "settings.taxProfile.deductions.dipCzk": "Довгостроковий інвестиційний продукт, DIP (CZK)",
  "settings.taxProfile.deductions.longTermCareCzk": "Страхування довгострокового догляду (CZK)",
  "settings.taxProfile.deductions.savingsHint":
    "Пенсійні заощадження, страхування життя, DIP і страхування довгострокового догляду разом не більше 48 000 CZK.",

  "settings.taxProfile.advances.legend": "Авансові платежі з податку",
  "settings.taxProfile.advances.employerWithholdingCzk": "Аванси, утримані роботодавцями (CZK)",
  "settings.taxProfile.advances.taxAdvancesCzk": "Сплачені авансові платежі (CZK)",
  "settings.taxProfile.advances.lumpSumAdvancesCzk": "Аванси в паушальному режимі (CZK)",

  "settings.taxProfile.hint.invalid": "Перевірте формат.",
  "settings.taxProfile.hint.required": "Обов'язкове поле.",
  "settings.taxProfile.hint.birthNeeded":
    "Вкажіть персональний номер, а якщо його не присвоєно, — дату народження.",
  "settings.taxProfile.hint.futureDate": "Дата не може бути в майбутньому.",
  "settings.taxProfile.hint.months": "Вкажіть цілу кількість місяців, не більше 12.",
  "settings.taxProfile.hint.czk": "Вкажіть цілі крони.",
  "settings.taxProfile.hint.ztppAboveMonths": "Не може перевищувати кількість місяців вище.",
  "settings.taxProfile.hint.orderMonthsAbove":
    "Діти цього порядку разом мають більше ніж 12 місяців.",
} as const satisfies LocaleSection<"uk", typeof en>;
