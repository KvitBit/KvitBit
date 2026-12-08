import { expect, test } from "bun:test";
import { LOCALES, type Localized } from "@kvitbit/domain/contract";
import { type EmailCopyPreviewModel, renderEmailCopy } from "../../src/index";

test("email copy preview preserves and reports unknown placeholders", () => {
  const model: EmailCopyPreviewModel = {
    purpose: "reminder",
    language: "en",
    subject: "Reminder {number} {typo}",
    body: "Pay {amount} by {dueOn}\n{typo} {other}",
    sample: {
      number: "2026-0042",
      amount: "CZK 250",
      dueOn: "2026-12-15",
      link: "https://example.test",
      issuer: "Oak Studio",
      contact: "Maple Design",
    },
  };
  expect(renderEmailCopy(model)).toEqual({
    subject: "Reminder 2026-0042 {typo}",
    body: "Pay CZK 250 by 2026-12-15\n{typo} {other}",
    unknown: ["{typo}", "{other}"],
  });
});

const sample: EmailCopyPreviewModel["sample"] = {
  number: "2026-0042",
  amount: "CZK 250",
  dueOn: "2026-12-15",
  link: "https://example.test",
  issuer: "Oak Studio",
  contact: "Maple Design",
};

test("an empty body previews the default copy with the invoice noun in each locale's case", () => {
  const expected: Localized<readonly [string, string]> = {
    cs: ["v příloze zasíláme fakturu 2026-0042.", "nezaznamenali úhradu faktury 2026-0042 "],
    en: ["Please find attached your invoice 2026-0042.", "payment for invoice 2026-0042 "],
    pl: ["w załączniku przesyłamy fakturę 2026-0042.", "uregulowania faktury 2026-0042 "],
    sk: ["v prílohe zasielame faktúru 2026-0042.", "nezaznamenali úhradu faktúry 2026-0042 "],
    uk: ["У додатку надсилаємо рахунок 2026-0042.", "не отримали оплату рахунку 2026-0042 "],
    vi: ["Chúng tôi xin gửi kèm hóa đơn 2026-0042.", "thanh toán cho hóa đơn 2026-0042 "],
  };
  for (const language of LOCALES) {
    const preview = (purpose: EmailCopyPreviewModel["purpose"]) =>
      renderEmailCopy({ purpose, language, subject: "S", body: " ", sample }).body;
    const [document, reminder] = expected[language];
    expect(preview("document")).toContain(document);
    expect(preview("reminder")).toContain(reminder);
  }
});
