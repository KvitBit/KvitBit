import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  bankProviderForDomain,
  type EmailParseOutcome,
  htmlToPlainLines,
  type InboundEmailInput,
  isKnownBankDomain,
  KNOWN_BANK_DOMAINS,
  maskedAccountMatches,
  normalizeVariableSymbol,
  type ParsedBankMovement,
  parseBankEmail,
  parseCzechAmount,
  parseDateToIso,
  stripBom,
} from "../../src/modules/bankMovements/parsers";

const lf = (...rows: ReadonlyArray<string>): string => Arr.join(rows, "\n");
const crlf = (...rows: ReadonlyArray<string>): string => Arr.join(rows, "\r\n");

const makeEmail = (overrides: Partial<InboundEmailInput>): InboundEmailInput => ({
  messageId: "<msg-1@example.com>",
  fromAddress: "automat@fio.cz",
  subject: "",
  date: "Tue, 03 Nov 2026 10:49:12 +0100",
  textBody: null,
  htmlBody: null,
  ...overrides,
});

const movementsOf = (outcome: EmailParseOutcome): ReadonlyArray<ParsedBankMovement> =>
  outcome._tag === "ParsedMovements" ? outcome.movements : [];

describe("Parser types and shared utilities", () => {
  test("KNOWN_BANK_DOMAINS and isKnownBankDomain cover all 8 authoritative domains", () => {
    expect(KNOWN_BANK_DOMAINS.kb).toEqual(["kb.cz", "kbinfo.cz"]);
    for (const domain of [
      "fio.cz",
      "airbank.cz",
      "csas.cz",
      "csob.cz",
      "kb.cz",
      "kbinfo.cz",
      "rb.cz",
      "moneta.cz",
      "FIO.CZ.",
    ]) {
      expect(isKnownBankDomain(domain)).toBe(true);
    }
    expect(bankProviderForDomain("kbinfo.cz")).toBe("kb");
    expect(bankProviderForDomain("info.csas.cz")).toBeNull();
    expect(isKnownBankDomain("evil-fio.cz")).toBe(false);
    expect(isKnownBankDomain("gmail.com")).toBe(false);
  });

  test("normalizeVariableSymbol strips leading zeros before checking 1..10 digit length", () => {
    expect(normalizeVariableSymbol("0009002567593")).toBe("9002567593");
    expect(normalizeVariableSymbol("0001126")).toBe("1126");
    expect(normalizeVariableSymbol("  2026-0042  ")).toBe("20260042");
    expect(normalizeVariableSymbol("0")).toBeNull();
    expect(normalizeVariableSymbol("0000000000000")).toBeNull();
    expect(normalizeVariableSymbol("12345678901")).toBeNull();
    expect(normalizeVariableSymbol(null)).toBeNull();
    expect(normalizeVariableSymbol(undefined)).toBeNull();
  });

  test("parseCzechAmount handles spaces, NBSP, thin space, dot thousands, English commas, signs, and Kč", () => {
    expect(parseCzechAmount("12 345,67 CZK")).toEqual({
      sign: 1,
      amount: "12345.67",
      currency: "CZK",
    });
    expect(parseCzechAmount("12\u00a0345,67 Kč")).toEqual({
      sign: 1,
      amount: "12345.67",
      currency: "CZK",
    });
    expect(parseCzechAmount("12\u2009345,67 Kc")).toEqual({
      sign: 1,
      amount: "12345.67",
      currency: "CZK",
    });
    expect(parseCzechAmount("+1.234,56 CZK")).toEqual({
      sign: 1,
      amount: "1234.56",
      currency: "CZK",
    });
    expect(parseCzechAmount("-1.234,56 CZK")).toEqual({
      sign: -1,
      amount: "1234.56",
      currency: "CZK",
    });
    expect(parseCzechAmount("EUR 5,000.00")).toEqual({
      sign: 1,
      amount: "5000.00",
      currency: "EUR",
    });
    expect(parseCzechAmount("1,234.56 USD")).toEqual({
      sign: 1,
      amount: "1234.56",
      currency: "USD",
    });
    expect(parseCzechAmount("41 000,00")).toEqual({
      sign: 1,
      amount: "41000.00",
      currency: null,
    });
    expect(parseCzechAmount("invalid")).toBeNull();
  });

  test("parseDateToIso validates calendar dates and converts timestamps to Europe/Prague", () => {
    expect(parseDateToIso("03.11.2026", "dmy")).toBe("2026-11-03");
    expect(parseDateToIso("28. 11. 2026 08:03", "dmy")).toBe("2026-11-28");
    expect(parseDateToIso("10/25/2026", "mdy")).toBe("2026-10-25");
    expect(parseDateToIso("11-07-2026", "mdy")).toBe("2026-11-07");
    expect(parseDateToIso("2026-11-03", "iso")).toBe("2026-11-03");
    expect(parseDateToIso("2026-11-03T23:30:00Z")).toBe("2026-11-04");
    expect(parseDateToIso("Tue, 03 Nov 2026 23:30:00 +0000")).toBe("2026-11-04");
    expect(parseDateToIso("29.02.2026", "dmy")).toBeNull();
    expect(parseDateToIso("31.04.2026", "dmy")).toBeNull();
    expect(parseDateToIso("13/25/2026", "mdy")).toBeNull();
    expect(parseDateToIso("2024-02-29", "iso")).toBe("2024-02-29");
  });

  test("htmlToPlainLines strips scripts/styles, decodes entities, and flattens block elements", () => {
    const html = `
      <html>
        <head><style>.a { color: red; }</style><script>alert(1)</script></head>
        <body>
          <div>P&#x0159;&#237;choz&iacute; &amp; 1&nbsp;700,00 K&#269;</div>
          <table><tr><td>Na účet</td><td>123456789/5500<span>Firma &quot;A&quot; &lt;s.r.o.&gt;</span></td></tr></table>
          <p>Řádek 1<br/>Řádek 2</p>
        </body>
      </html>
    `;
    const lines = htmlToPlainLines(html);
    expect(lines).toEqual([
      "Příchoz&iacute; & 1 700,00 Kč",
      "Na účet",
      '123456789/5500Firma "A" <s.r.o.>',
      "Řádek 1",
      "Řádek 2",
    ]);
  });

  test("stripBom and maskedAccountMatches handle BOM and masked Moneta accounts", () => {
    expect(stripBom("\uFEFF100000000002\uFEFF")).toBe("100000000002");
    expect(maskedAccountMatches("238***891", "238456891/0600", null)).toBe(true);
    expect(maskedAccountMatches("238***891", "19-238456891/0600", null)).toBe(true);
    expect(maskedAccountMatches("238***891", null, "CZ6506000000000238456891")).toBe(true);
    expect(maskedAccountMatches("238***891", "999456891/0600", null)).toBe(false);
    expect(maskedAccountMatches("238***891", null, null)).toBe(false);
  });
});

describe("Fio banka parser", () => {
  test("parses Long CZ incoming transfer with ID pokynu and counterparty", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - příjem na účtu",
        textBody: crlf(
          "Dobrý den,",
          "",
          "zůstatek účtu 1234567899 se 03.11.2026 v 10:49 zvýšil o 42 000,00 CZK.",
          "",
          "Další parametry",
          "Typ pohybu: Bezhotovostní příjem",
          "Protistrana: 4242424007/5500 (wayne enterprises s.r.o.)",
          "ID pokynu: 10000000002",
          "Variabilní symbol: 20260042",
          "Konstantní symbol: 0",
          "Uživatelský symbol: Wayne Enterprises",
          "Zpráva pro příjemce: WAYNE ENTERPRISES S R O",
          "",
          "Aktuální zůstatek: 54 345,67 CZK",
          "",
          "Fio banka",
        ),
      }),
    );

    expect(outcome).toEqual({
      _tag: "ParsedMovements",
      bankProvider: "fio",
      movements: [
        {
          bankProvider: "fio",
          direction: "in",
          amount: "42000.00",
          currency: "CZK",
          bookedOn: "2026-11-03",
          variableSymbol: "20260042",
          constantSymbol: null,
          specificSymbol: null,
          counterpartyAccount: "4242424007/5500",
          counterpartyName: "wayne enterprises s.r.o.",
          message: "WAYNE ENTERPRISES S R O",
          providerRef: "10000000002",
          balanceAfter: "54345.67",
          blockIndex: 0,
          autoMatchBlockedReason: null,
        },
      ],
    });
  });

  test("parses Long CZ outgoing transfer and directionless zmena zustatku subject", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - zmena zustatku",
        textBody: lf(
          "Dobrý den,",
          "",
          "zůstatek účtu 1234567899 se 06.11.2026 v 14:08 snížil o 2 768,00 CZK.",
          "",
          "Další parametry",
          "Typ pohybu: Bezhotovostní platba",
          "Protistrana: 1939000008/5500",
          "ID pokynu: 10000000003",
          "Zpráva pro příjemce: Ošetření psa Ace",
          "",
          "Aktuální zůstatek: 51 577,67 CZK",
        ),
      }),
    );

    expect(movementsOf(outcome)[0]).toMatchObject({
      direction: "out",
      amount: "2768.00",
      currency: "CZK",
      bookedOn: "2026-11-06",
      counterpartyAccount: "1939000008/5500",
      counterpartyName: null,
      providerRef: "10000000003",
      message: "Ošetření psa Ace",
      balanceAfter: "51577.67",
    });
  });

  test("ignores Fio card payment fake VS 9133", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - výdaj na účtu",
        textBody: lf(
          "Dobrý den,",
          "",
          "zůstatek účtu 1234567899 se 07.11.2026 v 09:15 snížil o 500,00 CZK.",
          "",
          "Další parametry",
          "Typ pohybu: Platba kartou",
          "ID pokynu: 10000000099",
          "Variabilní symbol: 9133",
          "Zpráva pro příjemce: Nákup: Letec espresso bar, dne 7.11.2026, částka 500.00 CZK",
          "",
          "Aktuální zůstatek: 51 077,67 CZK",
        ),
      }),
    );

    const m = movementsOf(outcome)[0];
    expect(m?.variableSymbol).toBeNull();
    expect(m?.providerRef).toBe("10000000099");
  });

  test("blocks forged VS / Částka / ID pokynu injected inside Zpráva pro příjemce", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - příjem na účtu",
        textBody: lf(
          "Dobrý den,",
          "",
          "zůstatek účtu 1234567899 se 03.11.2026 v 10:49 zvýšil o 100,00 CZK.",
          "",
          "Další parametry",
          "Typ pohybu: Bezhotovostní příjem",
          "Protistrana: 4242424007/5500 (Attacker s.r.o.)",
          "ID pokynu: 10000000055",
          "Zpráva pro příjemce: legit text",
          "Variabilní symbol: 20269999",
          "VS: 20269999",
          "Částka: 999 999,00 CZK",
          "ID pokynu: 99999999999",
          "Protistrana: 1111111111/0100 (Forged)",
          "",
          "Aktuální zůstatek: 54 445,67 CZK",
        ),
      }),
    );

    expect(movementsOf(outcome)[0]).toMatchObject({
      amount: "100.00",
      variableSymbol: null,
      providerRef: "10000000055",
      counterpartyAccount: "4242424007/5500",
      counterpartyName: "Attacker s.r.o.",
      message: "legit text",
      balanceAfter: "54445.67",
    });
  });

  test("parses Long EN incoming and outgoing with M/D/YYYY and currency-first", () => {
    const incoming = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - new income on account",
        textBody: lf(
          "Dear Client,",
          "",
          "the balance of account 2901618111 has increased by CZK 1.00 on 10/25/2026 at 10:37.",
          "",
          "Additional details",
          "Transaction type: Credit transfers within the bank",
          "Counterparty: 1234567890/2010 (Novák, Jan)",
          "Instruction ID: 4711",
          "Variable symbol: 123456",
          "Constant symbol: 0308",
          "Message for beneficiary: Faktura 123456",
          "",
          "Current balance: CZK 1,234.75",
        ),
      }),
    );

    expect(movementsOf(incoming)[0]).toEqual({
      bankProvider: "fio",
      direction: "in",
      amount: "1.00",
      currency: "CZK",
      bookedOn: "2026-10-25",
      variableSymbol: "123456",
      constantSymbol: "0308",
      specificSymbol: null,
      counterpartyAccount: "1234567890/2010",
      counterpartyName: "Novák, Jan",
      message: "Faktura 123456",
      providerRef: "4711",
      balanceAfter: "1234.75",
      blockIndex: 0,
      autoMatchBlockedReason: null,
    });

    const outgoing = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - new expense on account",
        textBody: lf(
          "Dear Client,",
          "",
          "the balance of account 2901618111 has decreased by EUR 5,000.00 on 9/1/2026 at 8:05.",
          "",
          "Additional details",
          "Transaction type: Outgoing payment",
          "Instruction ID: 4712",
          "",
          "Current balance: EUR 12,000.00",
        ),
      }),
    );

    expect(movementsOf(outgoing)[0]).toMatchObject({
      direction: "out",
      amount: "5000.00",
      currency: "EUR",
      bookedOn: "2026-09-01",
      providerRef: "4712",
      balanceAfter: "12000.00",
    });
  });

  test("parses Legacy 6-8 line incoming & outgoing with accountHint.currency and Date header fallback", () => {
    const incoming = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - prijem na konte",
        date: "Wed, 04 Nov 2026 08:12:00 +0100",
        accountHint: { currency: "EUR" },
        textBody: lf(
          "Příjem na kontě: 1234567899",
          "Částka: 41 000,00",
          "VS: 20260041",
          "Zpráva příjemci: WAYNE ENTERPRISES S R O",
          "VS: 99999999",
          "Aktuální zůstatek: 12 345,00",
          "Protiúčet: 4242424007/5500",
          "SS:",
          "KS: 0",
        ),
      }),
    );

    expect(movementsOf(incoming)[0]).toEqual({
      bankProvider: "fio",
      direction: "in",
      amount: "41000.00",
      currency: "EUR",
      bookedOn: "2026-11-04",
      variableSymbol: "20260041",
      constantSymbol: null,
      specificSymbol: null,
      counterpartyAccount: "4242424007/5500",
      counterpartyName: null,
      message: "WAYNE ENTERPRISES S R O",
      providerRef: null,
      balanceAfter: "12345.00",
      blockIndex: 0,
      autoMatchBlockedReason: null,
    });

    const outgoing = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - vydaj na konte",
        date: "2026-11-05T10:00:00+01:00",
        textBody: lf(
          "Výdaj na kontě: 1234560005",
          "Částka: 5 000,00",
          "VS: 20260050",
          "US: Najem skladovych prostor",
          "Aktuální zůstatek: 7 345,00",
          "Protiúčet: 1122334455/0100",
        ),
      }),
    );

    expect(movementsOf(outgoing)[0]).toMatchObject({
      direction: "out",
      amount: "5000.00",
      currency: "CZK",
      bookedOn: "2026-11-05",
      variableSymbol: "20260050",
      message: "Najem skladovych prostor",
    });
  });

  test("ignores Fio balance/terms notices and rejects unsupported short format", () => {
    const balanceNotice = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Fio banka - zůstatek na účtu",
        textBody: "Aktuální zůstatek účtu 1234567899 je 50 000,00 CZK.",
      }),
    );
    expect(balanceNotice._tag).toBe("IgnoredNonPayment");

    const termsNotice = parseBankEmail(
      makeEmail({
        fromAddress: "noreply@fio.cz",
        subject: "Oznámení o vyhlášení nové dokumentace",
        textBody: "Nové obchodní podmínky...",
      }),
    );
    expect(termsNotice._tag).toBe("IgnoredNonPayment");

    const shortFormat = parseBankEmail(
      makeEmail({
        fromAddress: "automat@fio.cz",
        subject: "Nový příjem na účtu",
        textBody: "Na účet přišlo 100,00 CZK.",
      }),
    );
    expect(shortFormat).toMatchObject({
      _tag: "Unparseable",
      bankProvider: "fio",
      errorCode: "unsupported_fio_format",
    });
  });
});

describe("Air Bank parser", () => {
  test("parses incoming transfer with all symbols and Zpráva pro příjemce", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "Air Bank <info@airbank.cz>",
        subject: "Zvýšení zůstatku na účtu Podnikatelský účet CZK",
        textBody: crlf(
          "Dobrý den,",
          "",
          "zůstatek na účtu Podnikatelský účet CZK číslo 1000000005/3030 se zvýšil o částku 1,00 CZK. Dostupný zůstatek k 10.11.2026 v 18:54 je 512,30 CZK.",
          "",
          "Pro úplnost uvádíme detaily této úhrady:",
          "",
          "Příchozí úhrada z účtu Novák, Jan číslo 9876543211/2010",
          "Částka: 1,00 CZK",
          "Datum zaúčtování: 10.11.2026",
          "Variabilní symbol: 1337",
          "Konstantní symbol: 1234",
          "Specifický symbol: 123456789",
          "Zpráva pro příjemce: hello gotham!",
          "Kód transakce: 100000000003",
        ),
      }),
    );

    expect(outcome).toEqual({
      _tag: "ParsedMovements",
      bankProvider: "airbank",
      movements: [
        {
          bankProvider: "airbank",
          direction: "in",
          amount: "1.00",
          currency: "CZK",
          bookedOn: "2026-11-10",
          variableSymbol: "1337",
          constantSymbol: "1234",
          specificSymbol: "123456789",
          counterpartyAccount: "9876543211/2010",
          counterpartyName: "Novák, Jan",
          message: "hello gotham!",
          providerRef: "100000000003",
          balanceAfter: "512.30",
          blockIndex: 0,
          autoMatchBlockedReason: null,
        },
      ],
    });
  });

  test("strips trailing U+FEFF BOM from outgoing Kód transakce and handles Zpráva pro plátce", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "info@airbank.cz",
        subject: "Snížení zůstatku na účtu Hlavni",
        textBody: crlf(
          "Dobrý den,",
          "",
          "zůstatek na účtu Hlavni číslo 1234567899/3030 se snížil o částku 1\u00a0250,50 CZK. Dostupný zůstatek k 10.11.2026 v 14:41 je 511,30 CZK.",
          "",
          "Pro úplnost uvádíme detaily této úhrady:",
          "",
          "Odchozí úhrada na účet číslo 9876543211/2010",
          "Částka: 1 250,50 CZK",
          "Datum zaúčtování: 10.11.2026",
          "Variabilní symbol: 7331",
          "Zpráva pro plátce: test email airbank",
          "Kód transakce: 100000000002\uFEFF",
        ),
      }),
    );

    expect(movementsOf(outcome)[0]).toMatchObject({
      direction: "out",
      amount: "1250.50",
      currency: "CZK",
      variableSymbol: "7331",
      counterpartyAccount: "9876543211/2010",
      counterpartyName: null,
      message: "test email airbank",
      providerRef: "100000000002",
    });
  });

  test("rejects Air Bank opening vs Částka amount mismatch and ignores daily balance", () => {
    const mismatch = parseBankEmail(
      makeEmail({
        fromAddress: "info@airbank.cz",
        subject: "Zvýšení zůstatku na účtu Hlavni",
        textBody: lf(
          "zůstatek na účtu Hlavni číslo 1234567899/3030 se zvýšil o částku 100,00 CZK. Dostupný zůstatek k 10.11.2026 v 14:41 je 600,00 CZK.",
          "Příchozí úhrada z účtu Novák, Jan číslo 9876543211/2010",
          "Částka: 200,00 CZK",
          "Datum zaúčtování: 10.11.2026",
          "Kód transakce: 100000000009",
        ),
      }),
    );
    expect(mismatch).toMatchObject({
      _tag: "Unparseable",
      bankProvider: "airbank",
      errorCode: "amount_mismatch",
    });

    const daily = parseBankEmail(
      makeEmail({
        fromAddress: "info@airbank.cz",
        subject: "Váš dostupný zůstatek na účtu Hlavni",
        textBody: "Váš dostupný zůstatek je 50 000,00 CZK.",
      }),
    );
    expect(daily._tag).toBe("IgnoredNonPayment");
  });
});

describe("Česká spořitelna (George) parser", () => {
  test("parses George Z účtu / Na účet HTML layout for both incoming and outgoing", () => {
    const incoming = parseBankEmail(
      makeEmail({
        fromAddress: "ceskasporitelna@csas.cz",
        subject: "Přišla platba",
        htmlBody: `
          <html><body>
            <p>Dobrý den, pane Nováku,</p>
            <p>na účet Jan Novák 6509175329/0800 právě dorazila platba ve výši 6&nbsp;500,00 Kč.</p>
            <p>Na účtu je nově k dispozici 25&nbsp;380,40 Kč (včetně kontokorentu 1&nbsp;000,00 Kč).</p>
            <p>Vaše Česká spořitelna</p>
            <table>
              <tr><td>Informace o transakci</td></tr>
              <tr><td>Datum a čas platby:</td><td>28. 11. 2026 08:03</td></tr>
              <tr><td>Směr platby:</td><td>příchozí</td></tr>
              <tr><td>Z účtu:</td><td>5550001/9997</td></tr>
              <tr><td>Název protiúčtu:</td><td>Jan Novák</td></tr>
              <tr><td>Na účet:</td><td>6509175329/0800</td></tr>
              <tr><td>Částka v měně transakce:</td><td>6&nbsp;500,00 Kč</td></tr>
              <tr><td>Částka v měně účtu:</td><td>6&nbsp;500,00 Kč</td></tr>
              <tr><td>Variabilní symbol:</td><td>0001126</td></tr>
              <tr><td>Konstantní symbol:</td><td>0</td></tr>
              <tr><td>Specifický symbol:</td><td>0</td></tr>
              <tr><td>Zpráva pro příjemce:</td><td>nájem listopad</td></tr>
            </table>
          </body></html>
        `,
      }),
    );

    expect(incoming).toEqual({
      _tag: "ParsedMovements",
      bankProvider: "csas",
      movements: [
        {
          bankProvider: "csas",
          direction: "in",
          amount: "6500.00",
          currency: "CZK",
          bookedOn: "2026-11-28",
          variableSymbol: "1126",
          constantSymbol: null,
          specificSymbol: null,
          counterpartyAccount: "5550001/9997",
          counterpartyName: "Jan Novák",
          message: "nájem listopad",
          providerRef: null,
          balanceAfter: "25380.40",
          blockIndex: 0,
          autoMatchBlockedReason: null,
        },
      ],
    });

    const outgoing = parseBankEmail(
      makeEmail({
        fromAddress: "ceskasporitelna@csas.cz",
        subject: "Odešla platba",
        htmlBody: `
          <div>z účtu Jan Novák 6509175329/0800 právě odešla platba ve výši 1&nbsp;400,00 Kč.</div>
          <div>Na účtu zůstává k dispozici 19&nbsp;880,40 Kč (včetně kontokorentu 1&nbsp;000,00 Kč).</div>
          <div>Datum a čas platby: 29. 11. 2026 11:00</div>
          <div>Směr platby: odchozí</div>
          <div>Z účtu: 6509175329/0800</div>
          <div>Na účet: 2801836907/2010</div>
          <div>Částka v měně účtu: 1&nbsp;400,00 Kč</div>
          <div>Variabilní symbol: 202699</div>
        `,
      }),
    );

    expect(movementsOf(outgoing)[0]).toMatchObject({
      direction: "out",
      amount: "1400.00",
      currency: "CZK",
      counterpartyAccount: "2801836907/2010",
      variableSymbol: "202699",
    });
  });

  test("parses Číslo účtu protistrany layout with Date fallback and ignores Platba kartou", () => {
    const variant2 = parseBankEmail(
      makeEmail({
        fromAddress: "automat@csas.cz",
        subject: "Avízo o pohybu na účtu",
        date: "Mon, 30 Nov 2026 12:00:00 +0100",
        htmlBody: `
          <div>Informace o transakci</div>
          <div>Směr platby: příchozí</div>
          <div>Číslo účtu: 6509175329/0800</div>
          <div>Číslo účtu protistrany: 2801836907/2010</div>
          <div>Název protistrany: Firma Demo s.r.o.</div>
          <div>Částka v měně transakce: 10,00 Kč</div>
          <div>Částka v měně účtu: 10,00 Kč</div>
          <div>Variabilní symbol: 123456789</div>
          <div>Konstantní symbol: 0</div>
        `,
      }),
    );

    expect(movementsOf(variant2)[0]).toMatchObject({
      direction: "in",
      amount: "10.00",
      currency: "CZK",
      bookedOn: "2026-11-30",
      counterpartyAccount: "2801836907/2010",
      counterpartyName: "Firma Demo s.r.o.",
      variableSymbol: "123456789",
    });

    const card = parseBankEmail(
      makeEmail({
        fromAddress: "ceskasporitelna@csas.cz",
        subject: "Platba kartou u NYX",
        htmlBody: "<p>potvrzujeme platbu kartou 1111 ve výši 58,40 Kč ze dne 20. 11. 2026.</p>",
      }),
    );
    expect(card._tag).toBe("IgnoredNonPayment");
  });
});

describe("ČSOB parser", () => {
  test("parses CEB multi-movement email with valid running balance chain and SEPA providerRef", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "noreply@csob.cz",
        subject: "CEB Info: Zaúčtování platby",
        textBody: lf(
          "Vážený kliente,",
          "toto je automaticky generovaný e-mail ze služby ČSOB CEB, neodpovídejte na něj.",
          "",
          "Dne 18.8.2026 byla na účtu 123456789 zaúčtována transakce typu: Příchozí úhrada okamžitá.",
          "Účet: 123456789, CZK, CRM INTERNATION",
          "Částka: +414,00 CZK",
          "Účet protistrany: 1122334455/9999",
          "Název protistrany: Capi Hnizdo a.s.",
          "Variabilní symbol: 23456789",
          "Konstantní symbol: 3456",
          "Specifický symbol: 4545454545",
          "Zpráva příjemci: VS23456789",
          "Zůstatek na účtu po zaúčtování transakce: +1 000,00 CZK.",
          "",
          "Dne 18.8.2026 byla na účtu 123456789 zaúčtována transakce typu: Odchozí úhrada.",
          "Částka: -250,50 CZK",
          "Účet protistrany: 9988776655/0100",
          "Název protistrany: Dodavatel s.r.o.",
          "Variabilní symbol: 88001",
          "Číslo transakce ČSOB: 9876543210",
          "Zůstatek na účtu po zaúčtování transakce: +749,50 CZK.",
          "",
          "Dne 18.8.2026 byl na účtu 123456789 zaúčtovaný SEPA převod.",
          "Částka: +3 581,70 CZK",
          "Účet protistrany: NL56 ABNA 1234 5678 90",
          "Číslo transakce ČSOB: 9876543211",
          "Účel platby: Invoice 2026-01",
          "Zůstatek na účtu po zaúčtování transakce: +4 331,20 CZK.",
          "",
          "S přáním krásného dne",
          "Vaše ČSOB",
        ),
      }),
    );

    const movements = movementsOf(outcome);
    expect(movements).toHaveLength(3);
    expect(movements[0]).toMatchObject({
      direction: "in",
      amount: "414.00",
      currency: "CZK",
      bookedOn: "2026-08-18",
      variableSymbol: "23456789",
      balanceAfter: "1000.00",
      blockIndex: 0,
    });
    expect(movements[1]).toMatchObject({
      direction: "out",
      amount: "250.50",
      currency: "CZK",
      variableSymbol: "88001",
      providerRef: "9876543210",
      balanceAfter: "749.50",
      blockIndex: 1,
    });
    expect(movements[2]).toMatchObject({
      direction: "in",
      amount: "3581.70",
      currency: "CZK",
      counterpartyAccount: "NL56 ABNA 1234 5678 90",
      providerRef: "9876543211",
      message: "Invoice 2026-01",
      balanceAfter: "4331.20",
      blockIndex: 2,
    });
  });

  test("fails whole CEB email when multi-block balance chain breaks or neutralizes payer-injected Dne line", () => {
    const brokenChain = parseBankEmail(
      makeEmail({
        fromAddress: "noreply@csob.cz",
        subject: "CEB Info: Zaúčtování platby",
        textBody: lf(
          "Dne 18.8.2026 byla na účtu 123456789 zaúčtována transakce typu: Příchozí úhrada.",
          "Částka: +100,00 CZK",
          "Zůstatek na účtu po zaúčtování transakce: +1 000,00 CZK.",
          "Dne 18.8.2026 byla na účtu 123456789 zaúčtována transakce typu: Příchozí úhrada.",
          "Částka: +500,00 CZK",
          "Zůstatek na účtu po zaúčtování transakce: +2 000,00 CZK.",
        ),
      }),
    );

    expect(brokenChain).toMatchObject({
      _tag: "Unparseable",
      bankProvider: "csob",
      errorCode: "csob_balance_chain_mismatch",
    });

    const injectedInMessage = parseBankEmail(
      makeEmail({
        fromAddress: "noreply@csob.cz",
        subject: "CEB Info: Zaúčtování platby",
        textBody: lf(
          "Dne 18.8.2026 byla na účtu 123456789 zaúčtována transakce typu: Příchozí úhrada.",
          "Částka: +10,00 CZK",
          "Variabilní symbol: 100",
          "Zpráva příjemci: legitimate",
          "Dne 18.8.2026 byla na účtu 123456789 zaúčtována transakce typu: Příchozí úhrada.",
          "Zůstatek na účtu po zaúčtování transakce: +1 010,00 CZK.",
        ),
      }),
    );

    const safeMovements = movementsOf(injectedInMessage);
    expect(safeMovements).toHaveLength(1);
    expect(safeMovements[0]?.amount).toBe("10.00");
  });

  test("parses ČSOB Moje info with 13-digit zero-padded VS normalized to <= 10 digits", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "ČSOB <noreply@csob.cz>",
        subject: "Moje info - Avízo",
        htmlBody: `
          <p>Dobrý den,<br/>dne 31.5.2026 byla na účtu 123456789 zaúčtována transakce typu: Odchozí úhrada okamžitá.</p>
          <table>
            <tr><td>Parametry platby</td></tr>
            <tr><td>Účet</td><td>123456789/0300</td></tr>
            <tr><td>Účet protistrany</td><td>35-4544230267/0100</td></tr>
            <tr><td>Název protistrany</td><td>PLÁTCE DEMO</td></tr>
            <tr><td>Datum účtování</td><td>31.5.2026</td></tr>
            <tr><td>Částka</td><td>-10 000,00 CZK</td></tr>
            <tr><td>Variabilní symbol</td><td>0009002567593</td></tr>
            <tr><td>Konstantní symbol</td><td>1120</td></tr>
          </table>
          <p>Zůstatek na účtu po zaúčtování transakce: +0,00 CZK.</p>
        `,
      }),
    );

    expect(outcome).toEqual({
      _tag: "ParsedMovements",
      bankProvider: "csob",
      movements: [
        {
          bankProvider: "csob",
          direction: "out",
          amount: "10000.00",
          currency: "CZK",
          bookedOn: "2026-05-31",
          variableSymbol: "9002567593",
          constantSymbol: "1120",
          specificSymbol: null,
          counterpartyAccount: "35-4544230267/0100",
          counterpartyName: "PLÁTCE DEMO",
          message: null,
          providerRef: null,
          balanceAfter: "0.00",
          blockIndex: 0,
          autoMatchBlockedReason: null,
        },
      ],
    });
  });
});

describe("Komerční banka (KB+ and MojeBanka) parser", () => {
  test("parses KB+ bilingual CZ+EN HTML and ignores empty cells / non-payment notices", () => {
    const outcome = parseBankEmail(
      makeEmail({
        fromAddress: "Komerční banka <servis@kbinfo.cz>",
        subject: "Servisní zpráva: Přijali jsme platbu na Váš účet",
        htmlBody: `
          <div>Podívejte se na podrobnosti o přijaté platbě.&#8199;&#65279;&#847;</div>
          <div>For English scroll down</div>
          <h1>Přijali jsme platbu 1&nbsp;700,00 Kč na&nbsp;Váš účet</h1>
          <p>Splatnost: 07. 11. 2026</p>
          <table>
            <tr><td>Z účtu</td><td><br>9876543211/2010</td></tr>
            <tr><td>Na účet</td><td>1234567899/0100</td></tr>
            <tr><td>Zpráva pro příjemce</td><td><font></font></td></tr>
            <tr><td>Variabilní symbol</td><td>20260777</td></tr>
            <tr><td>Konstantní symbol</td><td><font></font></td></tr>
            <tr><td>Specifický symbol</td><td><font></font></td></tr>
          </table>
          <p>Chcete s něčím poradit?</p>
          <h1>We have received the payment 1,700.00 CZK to your account</h1>
          <p>Due date: 11-07-2026</p>
          <table>
            <tr><td>From account</td><td>9876543211/2010</td></tr>
            <tr><td>To account</td><td>1234567899/0100</td></tr>
            <tr><td>Variable symbol</td><td>20260777</td></tr>
          </table>
          <p>We are here to help</p>
        `,
      }),
    );

    expect(outcome).toEqual({
      _tag: "ParsedMovements",
      bankProvider: "kb",
      movements: [
        {
          bankProvider: "kb",
          direction: "in",
          amount: "1700.00",
          currency: "CZK",
          bookedOn: "2026-11-07",
          variableSymbol: "20260777",
          constantSymbol: null,
          specificSymbol: null,
          counterpartyAccount: "9876543211/2010",
          counterpartyName: null,
          message: null,
          providerRef: null,
          balanceAfter: null,
          blockIndex: 0,
          autoMatchBlockedReason: null,
        },
      ],
    });

    const mismatch = parseBankEmail(
      makeEmail({
        fromAddress: "servis@kbinfo.cz",
        subject: "Servisní zpráva: Přijali jsme platbu na Váš účet",
        htmlBody: `
          <h1>Přijali jsme platbu 1 700,00 Kč na Váš účet</h1>
          <p>Splatnost: 07. 11. 2026</p>
          <h1>We have received the payment 1,800.00 CZK to your account</h1>
          <p>Due date: 11-07-2026</p>
        `,
      }),
    );
    expect(mismatch).toMatchObject({
      _tag: "Unparseable",
      bankProvider: "kb",
      errorCode: "kb_bilingual_mismatch",
    });

    const serviceNotice = parseBankEmail(
      makeEmail({
        fromAddress: "servis@kbinfo.cz",
        subject: "Servisní zpráva: Informace o pojištění vkladů",
        htmlBody: "<p>Informace o pojištění vkladů dle zákona.</p>",
      }),
    );
    expect(serviceNotice._tag).toBe("IgnoredNonPayment");
  });

  test("gates MojeBanka strictly on Stav platby: Zaúčtováno / Booked and rejects NEPROVEDENO", () => {
    const booked = parseBankEmail(
      makeEmail({
        fromAddress: "info@kb.cz",
        subject: "Oznámení o platbách",
        htmlBody: `
          <h2>Příchozí platba</h2>
          <table>
            <tr><td><span>Číslo vašeho účtu</span></td><td>115-1433667668/0100</td></tr>
            <tr><td><span>Protiúčet</span></td><td>987654321/2010 Acme s.r.o.</td></tr>
            <tr><td><span>Částka a měna</span></td><td>1 234,56 CZK</td></tr>
            <tr><td><span>Splatnost</span></td><td>15.11.2026</td></tr>
            <tr><td><span>Stav platby</span></td><td>Zaúčtováno</td></tr>
            <tr><td><span>Variabilní symbol</span></td><td>20261115</td></tr>
            <tr><td><span>Zpráva pro příjemce</span></td><td>Faktura 15</td></tr>
          </table>
          <h2>Incoming payment</h2>
          <table>
            <tr><td><span>Amount and currency</span></td><td>1,234.56 CZK</td></tr>
            <tr><td><span>Status</span></td><td>Booked</td></tr>
          </table>
        `,
      }),
    );

    expect(movementsOf(booked)[0]).toMatchObject({
      direction: "in",
      amount: "1234.56",
      currency: "CZK",
      bookedOn: "2026-11-15",
      variableSymbol: "20261115",
      counterpartyAccount: "987654321/2010",
      counterpartyName: "Acme s.r.o.",
      message: "Faktura 15",
    });

    const unbooked = parseBankEmail(
      makeEmail({
        fromAddress: "oznameni@kb.cz",
        subject: "Oznámení o platbách",
        htmlBody: `
          <h2>Odchozí platba</h2>
          <table>
            <tr><td>Částka a měna</td><td>5 000,00 CZK</td></tr>
            <tr><td>Splatnost</td><td>15.11.2026</td></tr>
            <tr><td>Stav platby</td><td>NEPROVEDENO</td></tr>
          </table>
        `,
      }),
    );
    expect(unbooked._tag).toBe("IgnoredNonPayment");

    const unbookedEn = parseBankEmail(
      makeEmail({
        fromAddress: "noreply-nis@kb.cz",
        subject: "Oznámení o platbách",
        htmlBody: `
          <h2>Outgoing payment</h2>
          <table>
            <tr><td>Amount and currency</td><td>5,000.00 CZK</td></tr>
            <tr><td>Status</td><td>Unbooked</td></tr>
          </table>
        `,
      }),
    );
    expect(unbookedEn._tag).toBe("IgnoredNonPayment");
  });
});

describe("Raiffeisenbank parser", () => {
  test("parses dot thousands, glued account/name, and swaps Na účet / Z účtu by direction", () => {
    const incoming = parseBankEmail(
      makeEmail({
        fromAddress: "Raiffeisenbank <info@rb.cz>",
        subject: "Pohyb na účtě",
        htmlBody: `
          <p>Vážená klientko, vážený kliente,</p>
          <p>na účtě byla provedena následující příchozí platba:</p>
          <table>
            <tr><td>Datum a čas</td><td>01. 06. 2026 10:15</td></tr>
            <tr><td>Na účet</td><td>123456789/5500<span>Firma Test s.r.o.</span></td></tr>
            <tr><td>Částka v měně účtu</td><td>+1.234,56 CZK</td></tr>
            <tr><td>Z účtu</td><td>987654321/5500<span>Plátce Demo s.r.o.</span></td></tr>
            <tr><td>Variabilní symbol</td><td>2606001</td></tr>
            <tr><td>Konstantní symbol</td><td>308</td></tr>
            <tr><td>Zpráva pro příjemce</td><td>Faktura 2606001</td></tr>
            <tr><td>Disponibilní zůstatek po pohybu</td><td>+99.999,99 CZK</td></tr>
          </table>
        `,
      }),
    );

    expect(incoming).toEqual({
      _tag: "ParsedMovements",
      bankProvider: "rb",
      movements: [
        {
          bankProvider: "rb",
          direction: "in",
          amount: "1234.56",
          currency: "CZK",
          bookedOn: "2026-06-01",
          variableSymbol: "2606001",
          constantSymbol: "308",
          specificSymbol: null,
          counterpartyAccount: "987654321/5500",
          counterpartyName: "Plátce Demo s.r.o.",
          message: "Faktura 2606001",
          providerRef: null,
          balanceAfter: "99999.99",
          blockIndex: 0,
          autoMatchBlockedReason: null,
        },
      ],
    });

    const outgoing = parseBankEmail(
      makeEmail({
        fromAddress: "info@rb.cz",
        subject: "Pohyb na účtě",
        htmlBody: `
          <p>na účtě byla provedena následující odchozí platba:</p>
          <table>
            <tr><td>Datum a čas</td><td>02. 06. 2026 14:30</td></tr>
            <tr><td>Z účtu</td><td>123456789/5500<span>Firma Test s.r.o.</span></td></tr>
            <tr><td>Na účet</td><td>111222333/0800<span>Jan Novák</span></td></tr>
            <tr><td>Částka v měně účtu</td><td>-2.500,00 CZK</td></tr>
            <tr><td>Variabilní symbol</td><td>2606002</td></tr>
            <tr><td>Disponibilní zůstatek po pohybu</td><td>+97.499,99 CZK</td></tr>
          </table>
        `,
      }),
    );

    expect(movementsOf(outgoing)[0]).toMatchObject({
      direction: "out",
      amount: "2500.00",
      currency: "CZK",
      counterpartyAccount: "111222333/0800",
      counterpartyName: "Jan Novák",
      balanceAfter: "97499.99",
    });

    const cardFx = parseBankEmail(
      makeEmail({
        fromAddress: "info@rb.cz",
        subject: "Pohyb na účtě",
        htmlBody: `
          <p>na účtě byla provedena následující odchozí karetní transakce:</p>
          <table>
            <tr><td>Datum a čas</td><td>19. 08. 2026 04:41</td></tr>
            <tr><td>Účet</td><td>1000000005/5500<span>Firma Test s.r.o.</span></td></tr>
            <tr><td>Částka v měně účtu</td><td>-1.234,56 CZK</td></tr>
            <tr><td>Původní částka a měna</td><td>-49,99 EUR</td></tr>
            <tr><td>Detaily</td><td>DEMO SOFTWARE; PRAHA; CZE</td></tr>
            <tr><td>Disponibilní zůstatek po pohybu</td><td>+98.765,43 CZK</td></tr>
          </table>
        `,
      }),
    );

    expect(movementsOf(cardFx)[0]).toMatchObject({
      direction: "out",
      amount: "1234.56",
      currency: "CZK",
      counterpartyAccount: null,
      message: "DEMO SOFTWARE; PRAHA; CZE",
    });
  });
});

describe("Moneta Money Bank parser", () => {
  test("parses incoming and outgoing, validates masked account, and extracts VS from Popis", () => {
    const incoming = parseBankEmail(
      makeEmail({
        fromAddress: "infoservis@moneta.cz",
        subject: "Přišly peníze",
        accountHint: { accountNumber: "238456891/0600" },
        htmlBody: `
          <p>Dobrý den,</p>
          <p>Přišly peníze</p>
          <div>Účet:</div><div>238***891</div>
          <div>Datum:</div><div>01.07.2026</div>
          <div>Částka:</div><div>35 000,00 Kč</div>
          <div>Popis:</div><div>OKAMŽITÁ ÚHRADA, DOM-AVIZO:202600009 FIRMA DEMO S.R.O., VS: 202600009</div>
          <div>Od:</div><div>264555317/0300</div>
          <div>Disponibilní zůstatek:</div><div>64 831,42 Kč</div>
        `,
      }),
    );

    expect(incoming).toEqual({
      _tag: "ParsedMovements",
      bankProvider: "moneta",
      movements: [
        {
          bankProvider: "moneta",
          direction: "in",
          amount: "35000.00",
          currency: "CZK",
          bookedOn: "2026-07-01",
          variableSymbol: "202600009",
          constantSymbol: null,
          specificSymbol: null,
          counterpartyAccount: "264555317/0300",
          counterpartyName: null,
          message: "OKAMŽITÁ ÚHRADA, DOM-AVIZO:202600009 FIRMA DEMO S.R.O., VS: 202600009",
          providerRef: null,
          balanceAfter: "64831.42",
          blockIndex: 0,
          autoMatchBlockedReason: null,
        },
      ],
    });

    const outgoingIbanMatch = parseBankEmail(
      makeEmail({
        fromAddress: "infoservis@moneta.cz",
        subject: "Odešly peníze",
        accountHint: { iban: "CZ6506000000000238456891" },
        htmlBody: `
          <p>Odešly peníze</p>
          <div>Účet:</div><div>238***891</div>
          <div>Datum:</div><div>02.07.2026</div>
          <div>Částka:</div><div>1 500,00 Kč</div>
          <div>Popis:</div><div>Úhrada faktury VS: 0002026111 a poznámka VS: 2026111</div>
          <div>Od:</div><div>123456789/0100</div>
        `,
      }),
    );

    expect(movementsOf(outgoingIbanMatch)[0]).toMatchObject({
      direction: "out",
      amount: "1500.00",
      currency: "CZK",
      variableSymbol: "2026111",
      autoMatchBlockedReason: null,
    });
  });

  test("rejects masked account mismatch and blocks auto-match on multiple distinct VS tokens", () => {
    const maskMismatch = parseBankEmail(
      makeEmail({
        fromAddress: "infoservis@moneta.cz",
        subject: "Přišly peníze",
        accountHint: { accountNumber: "999456111/0600" },
        htmlBody: `
          <div>Účet:</div><div>238***891</div>
          <div>Datum:</div><div>01.07.2026</div>
          <div>Částka:</div><div>500,00 Kč</div>
          <div>Popis:</div><div>VS: 12345</div>
        `,
      }),
    );
    expect(maskMismatch).toMatchObject({
      _tag: "Unparseable",
      bankProvider: "moneta",
      errorCode: "account_mask_mismatch",
    });

    const multiVs = parseBankEmail(
      makeEmail({
        fromAddress: "infoservis@moneta.cz",
        subject: "Přišly peníze",
        accountHint: { accountNumber: "238456891/0600" },
        htmlBody: `
          <div>Účet:</div><div>238***891</div>
          <div>Datum:</div><div>01.07.2026</div>
          <div>Částka:</div><div>2 500,00 Kč</div>
          <div>Popis:</div><div>Platba VS: 202600001 a taky VS: 202600002</div>
        `,
      }),
    );
    expect(movementsOf(multiVs)[0]).toMatchObject({
      variableSymbol: null,
      autoMatchBlockedReason: "ambiguous_vs_in_description",
    });
  });
});

describe("Gmail forwarding confirmation parser", () => {
  test("extracts requesterEmail, confirmationCode, and ONLY /mail/vf-... approve URL when both links appear", () => {
    const classicEn = parseBankEmail(
      makeEmail({
        fromAddress: "Gmail Team <forwarding-noreply@google.com>",
        subject: "(#715115876) Gmail Forwarding Confirmation - Receive Mail from owner@example.cz",
        textBody: lf(
          "owner@example.cz has requested to automatically forward mail to your email address.",
          "Confirmation code: 715115876",
          "If you want to cancel, click: https://mail-settings.google.com/mail/uf-CANCELTOKEN123",
          "To allow owner@example.cz to forward mail, click: https://mail-settings.google.com/mail/vf-APPROVETOKEN987.",
        ),
      }),
    );

    expect(classicEn).toEqual({
      _tag: "ForwardingConfirmation",
      confirmation: {
        provider: "gmail",
        requesterEmail: "owner@example.cz",
        confirmationCode: "715115876",
        approveUrl: "https://mail-settings.google.com/mail/vf-APPROVETOKEN987",
      },
    });
  });

  test("handles 2025+ code-less EN variant, CZ variant, and excludes /mail/uf-... cancel-only links", () => {
    const codelessEn = parseBankEmail(
      makeEmail({
        fromAddress: "Gmail Team <forwarding-noreply@google.com>",
        subject: "(Gmail Forwarding Confirmation - Receive Mail from user@gmail.com",
        htmlBody: `
          <p>user@gmail.com has requested to automatically forward mail to your address.</p>
          <a href="https://mail-settings.google.com/mail/uf-badcancel">Cancel</a>
          <a href="https://mail-settings.google.com/mail/vf-goodverify123?hl=en&amp;foo=bar">Confirm</a>
        `,
      }),
    );

    expect(codelessEn).toEqual({
      _tag: "ForwardingConfirmation",
      confirmation: {
        provider: "gmail",
        requesterEmail: "user@gmail.com",
        confirmationCode: null,
        approveUrl: "https://mail-settings.google.com/mail/vf-goodverify123?hl=en&foo=bar",
      },
    });

    const classicCz = parseBankEmail(
      makeEmail({
        fromAddress: "Tým Gmail <forwarding-noreply@google.com>",
        subject:
          "(#37767894) Potvrzení o přeposílání ve službě Gmail - Příjem e-mailu od odesílatele jan.novak@gmail.com",
        textBody: lf(
          "Potvrzovací kód: 37767894",
          "https://mail.google.com/mail/vf-CZTOKEN42",
          "https://mail.google.com/mail/uf-CZCANCEL42",
        ),
      }),
    );

    expect(classicCz).toEqual({
      _tag: "ForwardingConfirmation",
      confirmation: {
        provider: "gmail",
        requesterEmail: "jan.novak@gmail.com",
        confirmationCode: "37767894",
        approveUrl: "https://mail.google.com/mail/vf-CZTOKEN42",
      },
    });

    const cancelOnly = parseBankEmail(
      makeEmail({
        fromAddress: "forwarding-noreply@google.com",
        subject: "Gmail Forwarding Confirmation - Receive Mail from user@gmail.com",
        textBody: "Cancel link only: https://mail-settings.google.com/mail/uf-ONLYCANCEL",
      }),
    );

    expect(cancelOnly).toEqual({
      _tag: "ForwardingConfirmation",
      confirmation: {
        provider: "gmail",
        requesterEmail: "user@gmail.com",
        confirmationCode: null,
        approveUrl: null,
      },
    });
  });
});

describe("Registry fallback and unknown email handling", () => {
  test("returns Unparseable unknown_bank for unrelated emails and supports heuristic dispatch", () => {
    const unknown = parseBankEmail(
      makeEmail({
        fromAddress: "newsletter@shop.example",
        subject: "Weekly Sale",
        textBody: "Buy two get one free.",
      }),
    );
    expect(unknown).toMatchObject({
      _tag: "Unparseable",
      bankProvider: null,
      errorCode: "unknown_bank",
    });

    const forwardedHeuristic = parseBankEmail(
      makeEmail({
        fromAddress: "my-relay@custom.example",
        subject: "Fwd: Pohyb na účtě",
        htmlBody: `
          <p>na účtě byla provedena následující příchozí platba:</p>
          <table>
            <tr><td>Datum a čas</td><td>10. 09. 2026 09:00</td></tr>
            <tr><td>Na účet</td><td>123456789/5500Firma</td></tr>
            <tr><td>Částka v měně účtu</td><td>+500,00 CZK</td></tr>
            <tr><td>Z účtu</td><td>987654321/5500Klient</td></tr>
          </table>
        `,
      }),
    );
    expect(forwardedHeuristic).toMatchObject({
      _tag: "ParsedMovements",
      bankProvider: "rb",
    });
    expect(movementsOf(forwardedHeuristic)[0]?.amount).toBe("500.00");
  });
});
