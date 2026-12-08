import { describe, expect, it as test } from "bun:test";
import { IsoDate } from "@kvitbit/domain/contract";
import { Epo } from "../../../../src/modules/reports";
import {
  amount2,
  epoDate,
  epoDocument,
  escapeXml,
  hundredsDown,
  integerText,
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
    expect(Epo.FILING_TYPES.DPHSHV).toEqual(["R", "N"]);
  });
});
