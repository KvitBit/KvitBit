import { describe, expect, test } from "bun:test";
import { IsoDate, type TaxProfile } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import { taxProfileIssues } from "../../../src/modules/taxProfile";
import { ruleOf } from "./ruleOf";

const TODAY = IsoDate.make("2026-11-23");
const rules = (profile: TaxProfile) =>
  EffectArray.map(taxProfileIssues(profile, TODAY), (i) => ({ path: i.path, rule: ruleOf(i) }));

describe("taxProfileIssues", () => {
  test("an empty or consistent profile has no issues", () => {
    expect(rules({})).toEqual([]);
    expect(
      rules({
        disability: "degree_3",
        spouse: { firstName: "A", lastName: "B", birthNumber: "8001011234" },
        children: [
          {
            id: "c1",
            order: 1,
            firstName: "C",
            lastName: "D",
            birthDate: IsoDate.make("2026-11-23"),
          },
        ],
        years: {
          "2025": {
            spouseMonths: 4,
            spouseZtppMonths: 4,
            disabilityMonths: 6,
            children: { c1: { months: 5, ztppMonths: 5 } },
          },
        },
      }),
    ).toEqual([]);
  });

  test("ZTP/P months may not exceed the months they are part of", () => {
    expect(
      rules({
        spouse: { firstName: "A", lastName: "B", birthDate: IsoDate.make("1980-01-01") },
        children: [
          {
            id: "c1",
            order: 1,
            firstName: "C",
            lastName: "D",
            birthDate: IsoDate.make("2020-01-01"),
          },
        ],
        years: {
          "2024": {
            spouseMonths: 2,
            spouseZtppMonths: 3,
            children: { c1: { months: 1, ztppMonths: 2 } },
          },
          "2025": { spouseZtppMonths: 1 },
        },
      }),
    ).toEqual([
      {
        path: ["years", "2024", "children", "c1", "ztppMonths"],
        rule: "ztpp_months_exceed_months",
      },
      { path: ["years", "2024", "spouseZtppMonths"], rule: "ztpp_months_exceed_months" },
      { path: ["years", "2025", "spouseZtppMonths"], rule: "ztpp_months_exceed_months" },
    ]);
  });

  test("disability months need a disability other than none", () => {
    const year = { "2025": { disabilityMonths: 3 } };
    expect(rules({ years: year })).toEqual([
      { path: ["years", "2025", "disabilityMonths"], rule: "disability_required" },
    ]);
    expect(rules({ disability: "none", years: year })).toHaveLength(1);
    expect(rules({ disability: "degree_1_2", years: year })).toEqual([]);
    expect(rules({ years: { "2025": { disabilityMonths: 0, spouseMonths: 0 } } })).toEqual([]);
  });

  test("the spouse needs a birth date or birth number, not in the future", () => {
    expect(rules({ spouse: { firstName: "A", lastName: "B" } })).toEqual([
      { path: ["spouse", "birthDate"], rule: "birth_date_or_number_required" },
    ]);
    expect(
      rules({ spouse: { firstName: "A", lastName: "B", birthDate: IsoDate.make("2026-11-24") } }),
    ).toEqual([{ path: ["spouse", "birthDate"], rule: "birth_date_in_future" }]);
  });
});
