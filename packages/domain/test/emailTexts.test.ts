import { expect, test } from "bun:test";
import { renderEmailCopy, resolveEmailText } from "../src/emailTexts";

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
