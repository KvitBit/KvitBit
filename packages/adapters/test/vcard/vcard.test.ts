import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import {
  countryCode,
  parseVCards,
  serializeVCard3,
  type VCardContact,
  type VCardParseErrorReason,
} from "../../src/vcard";
import { escapeText, foldLine, unescapeText, unfoldLines } from "../../src/vcard/text";

const base: VCardContact = {
  uid: null,
  name: "",
  organization: null,
  street: null,
  city: null,
  postalCode: null,
  country: null,
  emails: [],
  phone: null,
  note: null,
  revision: null,
  ico: null,
  dic: null,
  legalForm: null,
  roles: [],
  extra: [],
};

const failed: VCardContact = { ...base, name: "<parse failed>" };

const parse = (text: string): ReadonlyArray<VCardContact> =>
  Result.getOrElse(parseVCards(text), () => [failed]);

const one = (text: string): VCardContact => {
  const cards = parse(text);
  return cards.length === 1 ? (cards[0] ?? failed) : failed;
};

const crlf = (lines: ReadonlyArray<string>): string => `${Arr.join(lines, "\r\n")}\r\n`;
const octets = (line: string): number => new TextEncoder().encode(line).length;

describe("folding", () => {
  test("folds at 75 octets without splitting multibyte characters and unfolds back", () => {
    const line = `NOTE:${Str.repeat(8)("Žluťoučký kůň úpěl ďábelské ódy 🐴 ")}`;
    const folded = foldLine(line);
    const physical = Str.split(folded, "\r\n");
    expect(physical.length).toBeGreaterThan(1);
    for (const part of physical) expect(octets(part)).toBeLessThanOrEqual(75);
    for (const part of physical.slice(1)) expect(part[0]).toBe(" ");
    expect(Arr.join(physical, "")).not.toContain("�");
    expect(unfoldLines(folded)).toEqual([line]);
  });

  test("short lines are not folded", () => {
    expect(foldLine("FN:Jan")).toBe("FN:Jan");
    expect(octets(foldLine(Str.repeat(75)("x")))).toBe(75);
  });

  test("unfolds LF and tab continuations", () => {
    expect(unfoldLines("NOTE:ab\n\tcd\nFN:x")).toEqual(["NOTE:abcd", "FN:x"]);
  });
});

describe("escaping", () => {
  test("round trips backslash, comma, semicolon and newlines", () => {
    const value = "a\\b, c; d\ne\r\nf";
    expect(escapeText(value)).toBe(String.raw`a\\b\, c\; d\ne\nf`);
    expect(unescapeText(escapeText(value))).toBe("a\\b, c; d\ne\nf");
    expect(unescapeText("x\\Ny")).toBe("x\ny");
  });
});

describe("serializeVCard3", () => {
  const contact: VCardContact = {
    ...base,
    uid: "c-1",
    name: "Acme, s.r.o.",
    organization: "Acme, s.r.o.",
    street: "Náměstí 1",
    city: "Praha",
    postalCode: "110 00",
    country: "CZ",
    emails: ["a@acme.cz", "b@acme.cz"],
    phone: "+420 123 456 789",
    note: "line1\nline2",
    revision: "2026-11-30T10:00:00Z",
    ico: "12345678",
    dic: "CZ12345678",
    legalForm: "s.r.o.",
    roles: ["customer", "supplier"],
    extra: [{ name: "X-FOO", params: [["TYPE", "a,b"]], value: String.raw`raw\;value` }],
  };

  test("writes the expected vCard 3.0 lines", () => {
    expect(serializeVCard3(contact)).toBe(
      crlf([
        "BEGIN:VCARD",
        "VERSION:3.0",
        "N:Acme\\, s.r.o.;;;;",
        "FN:Acme\\, s.r.o.",
        "ORG:Acme\\, s.r.o.",
        "item1.ADR;TYPE=WORK:;;Náměstí 1;Praha;;110 00;Czech Republic",
        "item1.X-ABADR:cz",
        "EMAIL;TYPE=INTERNET:a@acme.cz",
        "EMAIL;TYPE=INTERNET:b@acme.cz",
        "TEL;TYPE=WORK:+420 123 456 789",
        "NOTE:line1\\nline2",
        "X-KVITBIT-ICO:12345678",
        "X-KVITBIT-DIC:CZ12345678",
        "X-KVITBIT-LEGAL-FORM:s.r.o.",
        "X-KVITBIT-ROLES:customer,supplier",
        "UID:c-1",
        "REV:2026-11-30T10:00:00Z",
        String.raw`X-FOO;TYPE=a,b:raw\;value`,
        "END:VCARD",
      ]),
    );
  });

  test("round trips through the parser", () => {
    expect(one(serializeVCard3(contact))).toEqual(contact);
  });

  test("is deterministic and omits empty sections", () => {
    const minimal = { ...base, name: "Jan" };
    expect(serializeVCard3(minimal)).toBe(serializeVCard3(minimal));
    expect(serializeVCard3(minimal)).toBe(
      crlf(["BEGIN:VCARD", "VERSION:3.0", "N:Jan;;;;", "FN:Jan", "END:VCARD"]),
    );
  });

  test("picks an item group not used by extra properties", () => {
    const text = serializeVCard3({
      ...contact,
      extra: [{ name: "item1.X-ABLabel", params: [], value: "custom" }],
    });
    expect(text).toContain("item2.ADR;TYPE=WORK:");
    expect(text).toContain("item2.X-ABADR:cz");
  });

  test("writes an unknown country code as-is", () => {
    expect(serializeVCard3({ ...base, name: "X", country: "KE" })).toContain(
      "item1.ADR;TYPE=WORK:;;;;;;KE\r\n",
    );
  });
});

describe("parseVCards", () => {
  test("Apple Contacts export with item1.ADR and X-ABADR", () => {
    const contact = one(
      crlf([
        "BEGIN:VCARD",
        "VERSION:3.0",
        "PRODID:-//Apple Inc.//macOS 15.1//EN",
        "N:Novák;Jan;;Ing.;",
        "FN:Ing. Jan Novák",
        "ORG:Novák Consulting;",
        "item1.EMAIL;type=INTERNET;type=pref:jan@novak.cz",
        "item2.TEL;type=CELL;type=VOICE;type=pref:+420 777 123 456",
        "item3.ADR;type=HOME;type=pref:;;Dlouhá 12;Brno;;602 00;Česko",
        "item3.X-ABADR:cz",
        "item4.ADR;type=WORK:;;Hauptstraße 5;Wien;;1010;Rakousko",
        "item4.X-ABADR:at",
        "NOTE:Platí včas\\, doporučuji.",
        "X-ABShowAs:COMPANY",
        "UID:5D8B6C8E-1D2A-4F0B-9C3E-7A1B2C3D4E5F",
        "END:VCARD",
      ]),
    );
    expect(contact).toMatchObject({
      name: "Ing. Jan Novák",
      organization: "Novák Consulting",
      street: "Dlouhá 12",
      city: "Brno",
      postalCode: "602 00",
      country: "CZ",
      emails: ["jan@novak.cz"],
      phone: "+420 777 123 456",
      note: "Platí včas, doporučuji.",
      uid: "5D8B6C8E-1D2A-4F0B-9C3E-7A1B2C3D4E5F",
    });
    expect(Arr.map(contact.extra, (property) => property.name)).toEqual([
      "PRODID",
      "item4.ADR",
      "item4.X-ABADR",
      "X-ABShowAs",
    ]);
  });

  test("iOS v3 card with folded lines and a bare TYPE parameter", () => {
    const contact = one(
      Arr.join(
        [
          "BEGIN:VCARD",
          "VERSION:3.0",
          "FN:Petra Svobodová",
          "N:Svobodová;Petra;;;",
          "EMAIL;TYPE=INTERNET;TYPE=WORK:petra@example.cz",
          "EMAIL;TYPE=INTERNET;TYPE=HOME:petra.home@example.cz",
          "TEL;CELL:+420 602 000 111",
          "ADR;TYPE=WORK:;;Vinohradská 1000/2;Praha 2;;120 00;Czech Republic",
          "NOTE:Velmi dlouhá poznámka\\, která se musí zalomit přes více řádků protože",
          "  je delší než sedmdesát pět oktetů.",
          "REV:2026-10-01T08:30:00Z",
          "END:VCARD",
        ],
        "\n",
      ),
    );
    expect(contact).toMatchObject({
      name: "Petra Svobodová",
      emails: ["petra@example.cz", "petra.home@example.cz"],
      phone: "+420 602 000 111",
      street: "Vinohradská 1000/2",
      city: "Praha 2",
      country: "CZ",
      revision: "2026-10-01T08:30:00Z",
      note: "Velmi dlouhá poznámka, která se musí zalomit přes více řádků protože je delší než sedmdesát pět oktetů.",
      uid: null,
    });
  });

  test("Nextcloud v4 card with quoted params, tel: URI and urn:uuid UID", () => {
    const contact = one(
      crlf([
        "BEGIN:VCARD",
        "VERSION:4.0",
        "PRODID:-//Sabre//Sabre VObject 4.5.4//EN",
        "UID:urn:uuid:4fbe8971-0bc3-424c-9c26-36c3e1eff6b1",
        "FN:Müller GmbH",
        'ADR;TYPE="work,postal";LABEL="Hauptstr. 1\\n10115 Berlin":;;Hauptstr. 1;Berlin;;10115;Deutschland',
        "TEL;VALUE=uri;TYPE=work:tel:+49-30-1234567",
        "EMAIL;PREF=1:info@mueller.de",
        "REV:20261130T101500Z",
        "END:VCARD",
      ]),
    );
    expect(contact).toMatchObject({
      uid: "urn:uuid:4fbe8971-0bc3-424c-9c26-36c3e1eff6b1",
      name: "Müller GmbH",
      street: "Hauptstr. 1",
      city: "Berlin",
      postalCode: "10115",
      country: "DE",
      phone: "+49-30-1234567",
      emails: ["info@mueller.de"],
      revision: "20261130T101500Z",
    });
    expect(contact.extra).toEqual([
      { name: "PRODID", params: [], value: "-//Sabre//Sabre VObject 4.5.4//EN" },
    ]);
  });

  test("parses multiple cards in one file", () => {
    const text = `${serializeVCard3({ ...base, name: "A" })}\r\n${serializeVCard3({ ...base, name: "B" })}`;
    expect(Arr.map(parse(text), (contact) => contact.name)).toEqual(["A", "B"]);
  });

  test("falls back to N, then ORG, when FN is missing", () => {
    expect(one("BEGIN:VCARD\nVERSION:3.0\nN:Novák;Jan;;Ing.;Ph.D.\nORG:X\nEND:VCARD").name).toBe(
      "Ing. Jan Novák Ph.D.",
    );
    expect(one("BEGIN:VCARD\nVERSION:3.0\nN:;;;;\nORG:Acme a.s.;Sales\nEND:VCARD")).toMatchObject({
      name: "Acme a.s.",
      organization: "Acme a.s.",
    });
    expect(one("BEGIN:VCARD\nEND:VCARD").name).toBe("");
  });

  test("missing UID yields null", () => {
    expect(one("BEGIN:VCARD\nFN:X\nEND:VCARD").uid).toBeNull();
  });

  test("X-KVITBIT fields round trip, including escaped commas in roles", () => {
    const contact = {
      ...base,
      name: "K",
      ico: "1",
      dic: "CZ1",
      legalForm: "a.s.",
      roles: ["a,b", "c"],
    };
    const text = serializeVCard3(contact);
    expect(text).toContain("X-KVITBIT-ROLES:a\\,b,c");
    expect(one(text)).toEqual(contact);
  });

  test("unknown properties and surplus single-valued ones pass through as extra", () => {
    const contact = one(
      "BEGIN:VCARD\nFN:A\nFN:B\nTEL:1\nTEL:2\nX-SOCIALPROFILE;type=x:https://x\nEND:VCARD",
    );
    expect(contact.name).toBe("A");
    expect(contact.phone).toBe("1");
    expect(contact.extra).toEqual([
      { name: "FN", params: [], value: "B" },
      { name: "TEL", params: [], value: "2" },
      { name: "X-SOCIALPROFILE", params: [["type", "x"]], value: "https://x" },
    ]);
  });

  test("an ISO code that folds like an alias stays itself", () => {
    expect(
      one("BEGIN:VCARD\nitem1.ADR:;;S;C;;1;Costa Rica\nitem1.X-ABADR:cr\nEND:VCARD").country,
    ).toBe("CR");
  });

  test("an unknown country name is kept in ADR without X-ABADR and round trips", () => {
    const contact = one("BEGIN:VCARD\nFN:K\nADR:;;S;Nairobi;;1;Kenya\nEND:VCARD");
    expect(contact.country).toBe("Kenya");
    const text = serializeVCard3(contact);
    expect(text).not.toContain("X-ABADR");
    expect(one(text).country).toBe("Kenya");
  });

  test("an X-ABADR in another group does not set the country", () => {
    const contact = one("BEGIN:VCARD\nitem1.ADR:;;S;C;;1;Slovensko\nitem2.X-ABADR:pl\nEND:VCARD");
    expect(contact.country).toBe("SK");
  });

  const malformed: ReadonlyArray<readonly [string, VCardParseErrorReason, number]> = [
    ["BEGIN:VCARD\nFN:A\n", "MissingEnd", 3],
    ["FN:A\nEND:VCARD\n", "MissingBegin", 1],
    ["", "Empty", 1],
    ["\r\n\r\n", "Empty", 3],
    ["BEGIN:VCARD\nBEGIN:VCARD\nEND:VCARD\n", "NestedBegin", 2],
    ["BEGIN:VCARD\nno colon here\nEND:VCARD\n", "MalformedLine", 2],
    ["BEGIN:VCARD\n:value\nEND:VCARD\n", "MalformedLine", 2],
  ];

  test.each(malformed)("malformed input %j fails with %s", (text, reason, line) => {
    expect(parseVCards(text)).toEqual(Result.fail({ _tag: "VCardParseError", reason, line }));
  });
});

describe("countryCode", () => {
  test.each([
    ["CZ", "CZ"],
    ["cz", "CZ"],
    ["CZE", "CZ"],
    ["Česká republika", "CZ"],
    ["ceska republika", "CZ"],
    ["Czechia", "CZ"],
    ["Slovensko", "SK"],
    ["Deutschland", "DE"],
    ["Německo", "DE"],
    ["Österreich", "AT"],
    ["Polsko", "PL"],
    ["Maďarsko", "HU"],
    ["Magyarország", "HU"],
    ["United Kingdom", "GB"],
    ["U.K.", "GB"],
    ["Velká Británie", "GB"],
    ["USA", "US"],
    ["Spojené státy americké", "US"],
    ["ke", "KE"],
    ["cr", "CR"],
    ["uk", "GB"],
    ["  Atlantis ", "Atlantis"],
  ])("%s -> %s", (input, code) => {
    expect(countryCode(input)).toBe(code);
  });
});

// Property test (sampled, seeded): serialize -> parse is the identity on generated contacts.
describe("round trip property test", () => {
  const seeded = (seed: number) => {
    let state = seed;
    return (n: number): number => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state % n;
    };
  };
  const ALPHABET: readonly [string, ...Array<string>] = [
    "a",
    "Z",
    "0",
    " ",
    ",",
    ";",
    "\\",
    "\n",
    ":",
    '"',
    "č",
    "ř",
    "ü",
    "€",
    "😀",
    "-",
    ".",
  ];
  const COUNTRIES: readonly [string | null, ...Array<string | null>] = [
    "CZ",
    "SK",
    "DE",
    "AT",
    "PL",
    "HU",
    "GB",
    "US",
    "KE",
    "CR",
    "Kenya",
    null,
  ];

  test("serialize -> parse == input over 500 seeded contacts", () => {
    const rand = seeded(20261201);
    const pick = <A>(items: readonly [A, ...Array<A>]): A => items[rand(items.length)] ?? items[0];
    const word = (min: number): string => {
      const out = Arr.join(
        Array.from({ length: min + rand(40) }, () => pick(ALPHABET)),
        "",
      );
      return Str.trim(out) === "" ? `x${out}` : out;
    };
    const maybe = (): string | null => (rand(3) === 0 ? null : word(1));
    for (let i = 0; i < 500; i++) {
      const contact: VCardContact = {
        uid: rand(4) === 0 ? null : `uid-${i}`,
        name: Str.trim(word(1)) || "x",
        organization: maybe(),
        street: maybe(),
        city: maybe(),
        postalCode: maybe(),
        country: pick(COUNTRIES),
        emails: Array.from({ length: rand(3) }, (_, n) => `user${n}+${i}@example.com`),
        phone: maybe(),
        note: maybe(),
        revision: rand(2) === 0 ? null : "2026-12-01T00:00:00Z",
        ico: maybe(),
        dic: maybe(),
        legalForm: maybe(),
        roles: Array.from({ length: rand(3) }, () => word(1)),
        extra: Array.from({ length: rand(3) }, (_, n) => ({
          name: rand(2) === 0 ? `X-GEN${n}` : `group${n}.X-GEN${n}`,
          params: rand(2) === 0 ? [] : [["TYPE", "a,b"] as const],
          value: escapeText(word(0)),
        })),
      };
      expect({ seed: i, contact: one(serializeVCard3(contact)) }).toEqual({
        seed: i,
        contact,
      });
    }
  });
});
