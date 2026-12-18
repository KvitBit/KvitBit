import { describe, expect, it as test } from "bun:test";
import { IsoDate, TAX_FILING_TYPES } from "@kvitbit/domain/contract";
import {
  dpfdp7CorrectionOf,
  dphdp3CorrectionOf,
  dphkh1CorrectionOf,
  dphshvCorrectionOf,
} from "../../../../src/modules/reports/epo/correction";
import { sortEntries } from "../../../../src/modules/reports/epo/shRows";
import {
  amount2,
  epoDate,
  epoDocument,
  escapeXml,
  hundredsDown,
  integerText,
  roundWholeDown,
  roundWholeUp,
  veta,
  wholeCzk,
} from "../../../../src/modules/reports/epo/xml";
import { d } from "../fixtures";
import { parseXml, vety, xsdErrors } from "./xsd";

describe("EPO XML writer", () => {
  test("escapes markup and drops forbidden control characters", () => {
    expect(escapeXml(`A & B <"x'y">\u0001\n`)).toBe("A &amp; B &lt;&quot;x&apos;y&quot;&gt;&#10;");
  });

  test("formats dates and amounts", () => {
    expect(epoDate(IsoDate.make("2026-03-07"))).toBe("07.03.2026");
    expect(d("1234.5").pipe(amount2)).toBe("1234.50");
    expect(d("-0.005").pipe(amount2)).toBe("-0.01");
    expect(d("1600000").pipe(wholeCzk)).toBe("1600000");
    expect(d("-2.5").pipe(wholeCzk)).toBe("-3");
    expect(d("10.01").pipe(roundWholeUp, integerText)).toBe("11");
    expect(d("-10.99").pipe(roundWholeUp, integerText)).toBe("-10");
    expect(d("10.99").pipe(roundWholeDown, integerText)).toBe("10");
    expect(d("-10.01").pipe(roundWholeDown, integerText)).toBe("-11");
    expect(d("93235.70").pipe(hundredsDown, integerText)).toBe("93200");
    expect(d("-5").pipe(hundredsDown, integerText)).toBe("0");
  });

  test("wraps records in Pisemnost and round-trips through the parser", () => {
    const xml = epoDocument("DPHSHV", [
      veta("VetaD", [
        ["rok", "2026"],
        ["x", undefined],
      ]),
    ]);
    const root = parseXml(xml);
    expect(root.name).toBe("Pisemnost");
    expect(root.children[0]?.attrs.get("verzePis")).toBe("02.01.05");
    expect(vety(xml, "VetaD")[0]?.get("rok")).toBe("2026");
    expect(vety(xml, "VetaD")[0]?.has("x")).toBe(false);
    // The checker sees the missing required attributes and VetaP.
    expect(xsdErrors(xml, "DPHSHV").length).toBeGreaterThan(0);
  });

  test("lists the filing types each form codes", () => {
    expect(TAX_FILING_TYPES.DPHSHV).toEqual(["R", "N"]);
  });

  test("per-form correction builders preserve their own corrective fields", () => {
    const discoveredOn = IsoDate.make("2026-04-01");
    expect(dphdp3CorrectionOf({ discoveredOn, reason: "late invoice" })).toEqual({
      discoveredOn,
      reason: "late invoice",
      previousFilings: [],
    });
    expect(dphkh1CorrectionOf({ discoveredOn, callReference: "REF-1" })).toEqual({
      discoveredOn,
      callReference: "REF-1",
    });
    expect(dphshvCorrectionOf({ previousFilings: ["<xml/>"] })).toEqual({
      previousFilings: ["<xml/>"],
    });
    expect(
      dpfdp7CorrectionOf({
        discoveredOn,
        reason: "late invoice",
        lastKnownTax: 1000,
        lastKnownLoss: 50,
      }),
    ).toEqual({
      discoveredOn,
      reason: "late invoice",
      lastKnownTax: 1000,
      lastKnownLoss: 50,
    });
  });

  test("sortEntries orders by country/VAT/code and puts storno before replacement", () => {
    const a = {
      row: {
        country: "DE",
        vatId: "123",
        code: "0" as const,
        count: 1,
        number: "1",
        value: d("100"),
      },
      storno: false,
    };
    const aStorno = { ...a, storno: true };
    const b = {
      row: {
        country: "AT",
        vatId: "999",
        code: "0" as const,
        count: 1,
        number: "1",
        value: d("50"),
      },
      storno: false,
    };
    expect(sortEntries([a, aStorno, b])).toEqual([b, aStorno, a]);
  });
});
