import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  defaultDocumentEmailMessage,
  defaultReminderEmailMessage,
  EMAIL_LANGUAGES,
  EmailTexts,
  emailGreeting,
  formatEmailDate,
  mergeEmailTexts,
  renderEmailCopy,
  resolveEmailText,
} from "../src/emailTexts";
import { localizeRegisterEntry, TRADE_REGISTER_ENTRY } from "../src/registerEntry";
import { LOCALES, type Locale } from "../src/vocabulary";

test("renders all supported fields without interpreting dollar signs in values", () => {
  const result = renderEmailCopy({
    number: "2026-001",
    issuer: "Dodavatel $& $$",
    contact: "Maple Design",
    amount: "1 250 Kč",
    dueOn: "2026-12-15",
    link: "https://example.test/s/example",
  })({ subject: "Faktura {number}\r\n{issuer}", body: "{contact}: {amount} by {dueOn}\n{link}" });
  expect(result).toEqual({
    subject: "Faktura 2026-001 Dodavatel $& $$",
    body: "Maple Design: 1 250 Kč by 2026-12-15\nhttps://example.test/s/example",
    unknownPlaceholders: [],
  });
});

test("keeps and reports unknown placeholders once across subject and body", () => {
  const result = renderEmailCopy({
    number: "",
    issuer: "",
    contact: "{invoice}",
    amount: "",
    dueOn: "",
    link: "",
  })({ subject: "{invoice}", body: "{invoice} {constructor} {contact}" });
  expect(result).toEqual({
    subject: "{invoice}",
    body: "{invoice} {constructor} {invoice}",
    unknownPlaceholders: ["{invoice}", "{constructor}"],
  });
});

test("resolveEmailText cascades send -> document -> template -> contact -> workspace -> default", () => {
  expect(resolveEmailText({ purpose: "document", language: "en" })).toBeUndefined();

  const workspace = { document: { en: { subject: "WS", body: "WS body" } } };
  const contact = { document: { en: { body: "CT body" } } };
  const template = { document: { en: { subject: "TPL" } } };
  const document = { document: { en: { body: "DOC body" } } };

  expect(resolveEmailText({ purpose: "document", language: "en", workspace })).toEqual({
    subject: "WS",
    body: "WS body",
  });
  expect(resolveEmailText({ purpose: "document", language: "en", workspace, contact })).toEqual({
    subject: "WS",
    body: "CT body",
  });
  expect(
    resolveEmailText({ purpose: "document", language: "en", workspace, contact, template }),
  ).toEqual({
    subject: "TPL",
    body: "CT body",
  });
  expect(
    resolveEmailText({
      purpose: "document",
      language: "en",
      workspace,
      contact,
      template,
      document,
    }),
  ).toEqual({
    subject: "TPL",
    body: "DOC body",
  });
  expect(
    resolveEmailText({
      purpose: "document",
      language: "en",
      workspace,
      contact,
      template,
      document,
      send: { subject: "Send subject", body: "   " },
    }),
  ).toEqual({
    subject: "Send subject",
    body: "DOC body",
  });
});

test("EmailTexts keeps an override for every Locale through decode and merge", () => {
  expect(EMAIL_LANGUAGES).toEqual(LOCALES);
  const all = {
    cs: { subject: "cs" },
    en: { subject: "en" },
    pl: { subject: "pl" },
    sk: { subject: "sk" },
    uk: { subject: "uk" },
    vi: { subject: "vi" },
  };
  const decoded = Schema.decodeEffect(EmailTexts)({ document: all, reminder: all }).pipe(
    Effect.runSync,
  );
  expect(decoded).toEqual({ document: all, reminder: all });
  const merged = mergeEmailTexts({ document: { vi: { body: " Xin chào " } } })(decoded);
  expect(merged?.document?.vi).toEqual({ subject: "vi", body: "Xin chào" });
  expect(resolveEmailText({ purpose: "reminder", language: "uk", workspace: decoded })).toEqual({
    subject: "uk",
    body: null,
  });
});

const GREETINGS: Readonly<Record<Locale, string>> = {
  cs: "Dobrý den,",
  en: "Hello,",
  pl: "Dzień dobry,",
  sk: "Dobrý deň,",
  uk: "Добрий день,",
  vi: "Xin chào,",
};

test.each(LOCALES)("emailGreeting(%s)", (locale) => {
  expect(emailGreeting(locale)).toBe(GREETINGS[locale]);
});

test("formatEmailDate uses each Locale's date convention", () => {
  const expected: Readonly<Record<Locale, string>> = {
    cs: "7. 1. 2026",
    en: "7 Jan 2026",
    pl: "07.01.2026",
    sk: "7. 1. 2026",
    uk: "07.01.2026",
    vi: "07/01/2026",
  };
  for (const locale of LOCALES) {
    expect(formatEmailDate(locale)("2026-01-07")).toBe(expected[locale]);
  }
});

test("defaultDocumentEmailMessage keeps cs and en wording and translates the others", () => {
  const message = (
    locale: Locale,
    extra: { paymentQr?: "spayd" | "epc" | undefined; attached?: boolean },
  ) =>
    defaultDocumentEmailMessage(locale)({
      number: "2026-001",
      object: "X",
      attached: extra.attached ?? true,
      payable: true,
      paymentQr: extra.paymentQr,
    });
  expect(message("cs", { paymentQr: "spayd" })).toBe(
    "v příloze zasíláme X 2026-001. Online náhled včetně QR Platby je dostupný na odkazu níže.",
  );
  expect(message("cs", { paymentQr: "epc" })).toBe(
    "v příloze zasíláme X 2026-001. Online náhled včetně QR kódu pro platbu je dostupný na odkazu níže.",
  );
  expect(message("en", { attached: false })).toBe(
    "Here is your X 2026-001. You can also view payment details online:",
  );
  expect(message("pl", { paymentQr: "spayd" })).toBe(
    "w załączniku przesyłamy X 2026-001. Podgląd online wraz z kodem QR do płatności jest dostępny pod linkiem poniżej.",
  );
  expect(message("vi", { attached: false })).toBe(
    "Chúng tôi xin gửi X 2026-001. Quý khách có thể xem bản trực tuyến kèm thông tin thanh toán qua liên kết bên dưới.",
  );
  const english = message("en", {});
  for (const locale of ["pl", "sk", "uk", "vi"] as const) {
    expect(message(locale, {})).not.toBe(english);
  }
});

test("defaultReminderEmailMessage wraps the number in every Locale", () => {
  expect(defaultReminderEmailMessage("sk")({ of: "faktúry", due: "D" })).toEqual({
    beforeNumber: "zatiaľ sme nezaznamenali úhradu faktúry ",
    afterNumber:
      " so splatnosťou D. Ak ste platbu už odoslali, považujte, prosím, tento e-mail za bezpredmetný.",
  });
  const texts = Arr.map(LOCALES, (locale) =>
    defaultReminderEmailMessage(locale)({ of: "O", due: "D" }),
  );
  expect(new Set(Arr.map(texts, (t) => t.afterNumber)).size).toBe(LOCALES.length);
  for (const t of texts) {
    expect(t.beforeNumber).toContain("O");
    expect(t.afterNumber).toContain("D");
  }
});

test("the standard trade-register line localizes from and to every Locale", () => {
  for (const from of LOCALES) {
    for (const to of LOCALES) {
      expect(localizeRegisterEntry(TRADE_REGISTER_ENTRY[from], to)).toBe(TRADE_REGISTER_ENTRY[to]);
    }
  }
  expect(localizeRegisterEntry("Spisová značka C 1234", "vi")).toBe("Spisová značka C 1234");
});

test("formatEmailDate zero-pads unpadded single-digit day and month for pl, uk, and vi", () => {
  expect(formatEmailDate("pl")("2026-5-7")).toBe("07.05.2026");
  expect(formatEmailDate("uk")("2026-5-7")).toBe("07.05.2026");
  expect(formatEmailDate("vi")("2026-5-7")).toBe("07/05/2026");
});
