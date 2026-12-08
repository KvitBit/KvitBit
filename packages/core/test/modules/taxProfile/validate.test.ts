import { describe, expect, test } from "bun:test";
import { IsoDate, type TaxProfile } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import { taxProfileIssues } from "../../../src/modules/taxProfile";
import { ruleOf } from "./ruleOf";

const TODAY = IsoDate.make("2026-11-23");
const rules = (profile: TaxProfile) =>
  EffectArray.map(taxProfileIssues(profile, TODAY), (i) => ({ path: i.path, rule: ruleOf(i) }));

const CHILD = (id: string) => ({
  id,
  firstName: "C",
  lastName: "D",
  birthDate: IsoDate.make("2020-01-01"),
});

describe("taxProfileIssues", () => {
  test("an empty or consistent profile has no issues", () => {
    expect(rules({})).toEqual([]);
    expect(
      rules({
        spouse: { firstName: "A", lastName: "B", birthNumber: "8001011234" },
        children: [CHILD("c1")],
        years: {
          "2025": {
            spouseMonths: 4,
            spouseZtppMonths: 4,
            disability: "degree_3",
            disabilityMonths: 6,
            children: { c1: { order: 1, months: 5, ztppMonths: 5 } },
          },
        },
      }),
    ).toEqual([]);
  });

  test("ZTP/P months may not exceed the months they are part of", () => {
    expect(
      rules({
        spouse: { firstName: "A", lastName: "B", birthDate: IsoDate.make("1980-01-01") },
        children: [CHILD("c1")],
        years: {
          "2024": {
            spouseMonths: 2,
            spouseZtppMonths: 3,
            children: { c1: { order: 1, months: 1, ztppMonths: 2 } },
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

  test("disability months need that year's disability other than none", () => {
    const year = { "2025": { disabilityMonths: 3 } };
    expect(rules({ years: year })).toEqual([
      { path: ["years", "2025", "disabilityMonths"], rule: "disability_required" },
    ]);
    expect(rules({ years: { "2025": { disability: "none", disabilityMonths: 3 } } })).toHaveLength(
      1,
    );
    expect(rules({ years: { "2025": { disability: "degree_1_2", disabilityMonths: 3 } } })).toEqual(
      [],
    );
    // Another year's disability does not stand for this one.
    expect(
      rules({
        years: {
          "2024": { disability: "degree_3" },
          "2025": { disabilityMonths: 3 },
        },
      }),
    ).toEqual([{ path: ["years", "2025", "disabilityMonths"], rule: "disability_required" }]);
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

  test("first and second children total at most 12 months a year; third and later are uncapped", () => {
    const children = [CHILD("a"), CHILD("b"), CHILD("c"), CHILD("d")];
    const year = (entries: Record<string, { order: 1 | 2 | 3; months: number }>) => ({
      children,
      years: { "2025": { children: entries } },
    });
    expect(
      rules(
        year({
          a: { order: 1, months: 7 },
          b: { order: 1, months: 5 },
          c: { order: 2, months: 12 },
          d: { order: 3, months: 12 },
        }),
      ),
    ).toEqual([]);
    // Each child whose running total goes over 12 is named, in the order of the children.
    expect(
      rules(
        year({
          a: { order: 1, months: 7 },
          b: { order: 1, months: 6 },
          c: { order: 1, months: 1 },
          d: { order: 2, months: 1 },
        }),
      ),
    ).toEqual([
      { path: ["years", "2025", "children", "b", "months"], rule: "child_order_months_exceed" },
      { path: ["years", "2025", "children", "c", "months"], rule: "child_order_months_exceed" },
    ]);
  });

  test("the cap counts a year's order only, and skips children without an entry", () => {
    const children = [CHILD("a"), CHILD("b")];
    expect(
      rules({
        children,
        years: {
          "2024": { children: { a: { order: 2, months: 12 } } },
          "2025": { children: { a: { order: 2, months: 12 }, b: { order: 2, months: 0 } } },
        },
      }),
    ).toEqual([]);
  });
});
