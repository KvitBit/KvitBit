import type { EnSection } from "../../types";

/** Settings → Tax profile: optional DPFDP7 facts about the taxpayer. */
export const taxProfile = {
  "settings.taxProfile.title": "Tax profile",
  "settings.taxProfile.optional": "Optional",
  "settings.taxProfile.intro":
    "Facts about you that the personal income tax return (DPFDP7) needs beyond your books: family, disability, deductions and advances. Fill in only what applies; empty fields are left out.",
  "settings.taxProfile.managersOnly": "Only owners and admins can view and edit the tax profile.",
  "settings.taxProfile.saved": "Tax profile saved.",
  "settings.taxProfile.fixErrors": "Fix the highlighted fields before saving.",
  "settings.taxProfile.notSet": "Not set",

  "settings.taxProfile.taxpayer.title": "Taxpayer and filing defaults",
  "settings.taxProfile.taxpayer.intro":
    "Leave the name empty to use the name of your business. The default territorial office and expense mode prefill the tax export; you still choose the tax office there.",
  "settings.taxProfile.field.firstName": "First name",
  "settings.taxProfile.field.lastName": "Last name",
  "settings.taxProfile.field.title": "Academic title",
  "settings.taxProfile.field.birthDate": "Date of birth",
  "settings.taxProfile.field.birthNumber": "Birth number (rodné číslo)",
  "settings.taxProfile.field.birthNumberHint": "9 or 10 digits; the slash is optional.",
  "settings.taxProfile.field.birthDateHint": "Only when no birth number was assigned.",
  "settings.taxProfile.field.office": "Tax office",
  "settings.taxProfile.field.workplace": "Default territorial office",
  "settings.taxProfile.field.workplaceHint": "4 digits, e.g. 2001.",
  "settings.taxProfile.field.expenseMode": "Default expense mode",
  "settings.taxProfile.field.czNace": "Main activity (CZ-NACE)",
  "settings.taxProfile.field.czNaceHint": "Up to 6 digits, e.g. 62010.",

  "settings.taxProfile.family.title": "Family",
  "settings.taxProfile.spouse.toggle": "Claim the credit for a spouse",
  "settings.taxProfile.spouse.hint":
    "A spouse in your household who cared for a child under 3 and had income of at most 68,000 CZK for the year.",
  "settings.taxProfile.spouse.legend": "Spouse",
  "settings.taxProfile.children.legend": "Children",
  "settings.taxProfile.children.hint":
    "Dependent children in your household. Each tax year sets their order and months below.",
  "settings.taxProfile.children.empty": "No children added.",
  "settings.taxProfile.children.add": "Add child",
  "settings.taxProfile.children.remove": "Remove child",
  "settings.taxProfile.children.heading": "Child {number}",
  "settings.taxProfile.children.order1": "First child",
  "settings.taxProfile.children.order2": "Second child",
  "settings.taxProfile.children.order3": "Third and further child",

  "settings.taxProfile.disability.title": "Disability and ZTP/P",
  "settings.taxProfile.disability.label": "Invalidity pension",
  "settings.taxProfile.disability.none": "None",
  "settings.taxProfile.disability.degree_1_2": "First or second degree",
  "settings.taxProfile.disability.degree_3": "Third degree",
  "settings.taxProfile.disability.hint":
    "Enter the months of the pension and of a ZTP/P card per tax year below.",

  "settings.taxProfile.year.title": "Annual facts",
  "settings.taxProfile.year.label": "Tax year",
  "settings.taxProfile.year.intro":
    "Facts for one tax year. Months count the months a condition held.",
  "settings.taxProfile.year.activityMonths": "Months of business activity",
  "settings.taxProfile.year.spouseMonths": "Months of the spouse credit",
  "settings.taxProfile.year.spouseZtppMonths": "Of these, months the spouse held ZTP/P",
  "settings.taxProfile.year.disabilityMonths": "Months of the invalidity pension",
  "settings.taxProfile.year.ztppMonths": "Months you held a ZTP/P card",
  "settings.taxProfile.year.childMonths": "{name}: months in the household",
  "settings.taxProfile.year.childOrder": "{name}: order",
  "settings.taxProfile.year.childZtppMonths": "{name}: of these, months with ZTP/P",
  "settings.taxProfile.year.unnamedChild": "Child {number}",

  "settings.taxProfile.deductions.legend": "Deductions (§15)",
  "settings.taxProfile.deductions.giftsCzk": "Gifts (CZK)",
  "settings.taxProfile.deductions.giftsHint":
    "Deductible when they total more than 2 % of the tax base or at least 1,000 CZK; at most 30 % of the base.",
  "settings.taxProfile.deductions.mortgageInterestCzk": "Housing loan interest (CZK)",
  "settings.taxProfile.deductions.mortgageMonths": "Months the interest was paid",
  "settings.taxProfile.deductions.mortgagePre2021": "Housing acquired before 2021",
  "settings.taxProfile.deductions.mortgageHint":
    "At most 150,000 CZK a year, or 300,000 CZK for housing acquired before 2021.",
  "settings.taxProfile.deductions.pensionCzk": "Pension savings (CZK)",
  "settings.taxProfile.deductions.lifeInsuranceCzk": "Private life insurance (CZK)",
  "settings.taxProfile.deductions.dipCzk": "Long-term investment product, DIP (CZK)",
  "settings.taxProfile.deductions.longTermCareCzk": "Long-term care insurance (CZK)",
  "settings.taxProfile.deductions.savingsHint":
    "Pension savings, life insurance, DIP and long-term care insurance together at most 48,000 CZK.",

  "settings.taxProfile.advances.legend": "Tax paid in advance",
  "settings.taxProfile.advances.employerWithholdingCzk": "Advances withheld by employers (CZK)",
  "settings.taxProfile.advances.taxAdvancesCzk": "Tax advances you paid (CZK)",
  "settings.taxProfile.advances.lumpSumAdvancesCzk": "Lump-sum tax regime advances (CZK)",

  "settings.taxProfile.hint.invalid": "Check the format.",
  "settings.taxProfile.hint.required": "Required.",
  "settings.taxProfile.hint.birthNeeded":
    "Enter the birth number, or the date of birth when none was assigned.",
  "settings.taxProfile.hint.futureDate": "The date cannot be in the future.",
  "settings.taxProfile.hint.months": "Enter a whole number of months up to 12.",
  "settings.taxProfile.hint.czk": "Enter whole CZK.",
  "settings.taxProfile.hint.ztppAboveMonths": "Cannot exceed the months above.",
  "settings.taxProfile.hint.orderMonthsAbove":
    "The children of this order total more than 12 months.",
} as const satisfies EnSection;
