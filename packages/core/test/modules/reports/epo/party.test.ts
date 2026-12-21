import { describe, expect, test } from "bun:test";
import * as EffectRecord from "effect/Record";
import * as EffectString from "effect/String";
import {
  czechDicNumber,
  dpfoTaxpayerAttrs,
  originOf,
  parseVatId,
  splitPersonName,
  splitStreet,
  structureTaxpayer,
  subjectTypeOf,
  taxpayerDic,
  vatTaxpayerAttrs,
} from "../../../../src/modules/reports/epo/party";
import type { ReportTaxpayer } from "../../../../src/modules/reports/source";

const TAXPAYER: ReportTaxpayer = {
  name: "Ing. Jan Novák - Truhlářství",
  legalForm: null,
  ico: "12345678",
  dic: "CZ 801231 1234",
  street: "Dlouhá 1234/5a",
  city: "Praha 1",
  postalCode: "110 00",
  country: "CZ",
  email: "jan@example.cz",
  phone: "+420 777 123 456",
};

describe("subject type from the legal form", () => {
  test("ARES codes and common names; null when the form shows neither", () => {
    const shown = (legalForm: string | null) => subjectTypeOf(legalForm);
    expect(shown("101")).toBe("F");
    expect(shown("107")).toBe("F");
    expect(shown("112")).toBe("P");
    expect(shown("121")).toBe("P");
    expect(shown("s.r.o.")).toBe("P");
    expect(shown("Společnost s ručením omezeným")).toBe("P");
    expect(shown("a. s.")).toBe("P");
    expect(shown("Fyzická osoba podnikající")).toBe("F");
    expect(shown("OSVČ")).toBe("F");
    expect(shown("")).toBeNull();
    expect(shown(null)).toBeNull();
    expect(shown("Legal form")).toBeNull();
  });
});

describe("VAT identifiers", () => {
  test("splits the state prefix from the number and strips separators", () => {
    expect(parseVatId("CZ 123 456 78", "CZ")).toEqual({ country: "CZ", number: "12345678" });
    expect(parseVatId("de123456789", "CZ")).toEqual({ country: "DE", number: "123456789" });
    expect(parseVatId("EL-094259216", "GR")).toEqual({ country: "EL", number: "094259216" });
    expect(parseVatId("GR094259216", "GR")).toEqual({ country: "EL", number: "094259216" });
    expect(parseVatId("12345678", "SK")).toEqual({ country: "SK", number: "12345678" });
    expect(parseVatId("094259216", "GR")).toEqual({ country: "EL", number: "094259216" });
    expect(parseVatId("  ", "CZ")).toBeNull();
    expect(parseVatId(null, "CZ")).toBeNull();
  });

  test("a DIČ for dic_odb / dic_dod is the numeric part of a Czech ID only", () => {
    expect(czechDicNumber(parseVatId("CZ12345678", "CZ"))).toBe("12345678");
    expect(czechDicNumber(parseVatId("CZ8012311234", "CZ"))).toBe("8012311234");
    expect(czechDicNumber(parseVatId("DE123456789", "DE"))).toBeNull();
    expect(czechDicNumber(parseVatId("CZ123456789012", "CZ"))).toBeNull();
    expect(czechDicNumber(parseVatId("CZABC", "CZ"))).toBeNull();
    expect(taxpayerDic(TAXPAYER)).toBe("8012311234");
    expect(taxpayerDic(null)).toBeNull();
  });

  test("origin by state: domestic, EU (Greece and Northern Ireland included), third country", () => {
    expect(originOf("cz")).toBe("domestic");
    expect(originOf("GR")).toBe("eu");
    expect(originOf("XI")).toBe("eu");
    expect(originOf("SK")).toBe("eu");
    expect(originOf("US")).toBe("third_country");
    expect(originOf("GB")).toBe("third_country");
  });
});

describe("taxpayer block (VetaP)", () => {
  test("street, house and orientation numbers split", () => {
    expect(splitStreet("Dlouhá 1234/5a")).toEqual({
      street: "Dlouhá",
      houseNumber: "1234",
      orientationNumber: "5a",
    });
    expect(splitStreet("Náměstí Míru 15")).toEqual({
      street: "Náměstí Míru",
      houseNumber: "15",
      orientationNumber: undefined,
    });
    expect(splitStreet("Lhota")).toEqual({
      street: "Lhota",
      houseNumber: undefined,
      orientationNumber: undefined,
    });
    expect(splitStreet(null).street).toBeUndefined();
    expect(splitStreet(`${EffectString.repeat(4)("Velmi dlouhá ulice ")}7`).street?.length).toBe(
      38,
    );
  });

  test("a natural person's name drops the trade name and keeps titles apart", () => {
    expect(splitPersonName("Ing. Jan Novák - Truhlářství")).toEqual({
      title: "Ing.",
      first: "Jan",
      last: "Novák",
    });
    expect(splitPersonName("Mgr. Ing. Petra Nová Svobodová, Ph.D.")).toEqual({
      title: "Mgr. Ing.",
      first: "Petra",
      last: "Nová Svobodová",
    });
    expect(splitPersonName("Cher")).toEqual({ title: undefined, first: "Cher", last: undefined });
  });

  test("VAT forms: office, DIČ, subject type, name and address fields", () => {
    const attrs = new Map(
      vatTaxpayerAttrs(TAXPAYER, {
        office: "451",
        workplace: "2001",
        subjectType: "F",
        contact: true,
      }),
    );
    expect(EffectRecord.fromEntries([...attrs])).toEqual({
      c_ufo: "451",
      c_pracufo: "2001",
      dic: "8012311234",
      typ_ds: "F",
      jmeno: "Jan",
      prijmeni: "Novák",
      titul: "Ing.",
      ulice: "Dlouhá",
      c_pop: "1234",
      c_orient: "5a",
      naz_obce: "Praha 1",
      psc: "11000",
      email: "jan@example.cz",
      c_telef: "+420777123456",
    });
  });

  test("a legal person carries the business name; SH leaves out contact fields", () => {
    const attrs = new Map(
      vatTaxpayerAttrs(
        { ...TAXPAYER, name: 'Acme & Syn "Praha" s.r.o.' },
        { office: "461", workplace: undefined, subjectType: "P", contact: false },
      ),
    );
    expect(attrs.get("zkrobchjm")).toBe('Acme & Syn "Praha" s.r.o.');
    expect(attrs.has("jmeno")).toBe(false);
    expect(attrs.get("email")).toBeUndefined();
    expect(attrs.has("email")).toBe(false);
    expect(attrs.get("c_pracufo")).toBeUndefined();
  });

  test("DPFDP7 has no c_ufo / typ_ds and adds k_stat", () => {
    const attrs = new Map(dpfoTaxpayerAttrs(TAXPAYER, undefined));
    expect(attrs.has("c_ufo")).toBe(false);
    expect(attrs.has("typ_ds")).toBe(false);
    expect(attrs.get("k_stat")).toBe("CZ");
    expect(attrs.get("prijmeni")).toBe("Novák");
  });

  test("a foreign postal code keeps its form", () => {
    const attrs = new Map(
      vatTaxpayerAttrs(
        { ...TAXPAYER, country: "SK", postalCode: "811 01" },
        { office: "451", workplace: undefined, subjectType: "F", contact: false },
      ),
    );
    expect(attrs.get("psc")).toBe("811 01");
  });

  test("structureTaxpayer separates NaturalPerson vs LegalEntity identity, address, and contact", () => {
    const natural = structureTaxpayer(TAXPAYER, "F");
    expect(natural).toEqual({
      dic: "8012311234",
      identity: { _tag: "NaturalPerson", title: "Ing.", first: "Jan", last: "Novák" },
      address: {
        street: "Dlouhá",
        houseNumber: "1234",
        orientationNumber: "5a",
        city: "Praha 1",
        postalCode: "11000",
        country: "CZ",
      },
      contact: { email: "jan@example.cz", phone: "+420777123456" },
    });
    const legal = structureTaxpayer({ ...TAXPAYER, name: "Acme s.r.o." }, "P");
    expect(legal.identity).toEqual({ _tag: "LegalEntity", name: "Acme s.r.o." });
  });
});
