import { expect, test } from "bun:test";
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
