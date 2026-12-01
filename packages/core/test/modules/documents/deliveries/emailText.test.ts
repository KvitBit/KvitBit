import { describe, expect, test } from "bun:test";
import { CurrencyCode, IsoDate } from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import {
  bodyToHtml,
  defaultEmailText,
  interpolateEmailText,
  renderEmailText,
} from "../../../../src/modules/documents/deliveries/emailText";

const SAMPLE_RECORD: Parameters<typeof renderEmailText>[0]["record"] = {
  kind: "invoice",
  number: "2026-001",
  issuer: { name: "Dodavatel s.r.o." },
  contact: { name: "Odberatel a.s." },
  dueOn: IsoDate.make("2026-12-15"),
  issuedOn: IsoDate.make("2026-12-01"),
  totals: {
    gross: {
      amount: BigDecimal.fromNumberUnsafe(1210),
      currency: CurrencyCode.make("CZK"),
    },
  },
};

describe("emailText", () => {
  test("defaultEmailText renders localized subject and body for document and reminder", () => {
    const enDoc = renderEmailText({ purpose: "document", language: "en", record: SAMPLE_RECORD });
    expect(enDoc.subject).toBe("Invoice 2026-001 – Dodavatel s.r.o.");
    expect(enDoc.body).toContain("Invoice 2026-001");
    expect(enDoc.body).toContain("1210 CZK");
    expect(enDoc.body).toContain("2026-12-15");
    expect(enDoc.body).toContain("Dodavatel s.r.o.");

    const csRem = renderEmailText({ purpose: "reminder", language: "cs", record: SAMPLE_RECORD });
    expect(csRem.subject).toBe("Upomínka: Faktura 2026-001 – Dodavatel s.r.o.");
    expect(csRem.body).toContain("Faktura");
    expect(csRem.body).toContain("2026-001");
  });

  test("resolves cascade: default -> workspace -> contact -> template -> document -> send", () => {
    const base = {
      purpose: "document" as const,
      language: "en" as const,
      record: SAMPLE_RECORD,
    };

    const ws = renderEmailText({
      ...base,
      workspace: { document: { subject: "WS {{number}}", body: "WS body" } },
    });
    expect(ws).toEqual({ subject: "WS 2026-001", body: "WS body" });

    const ct = renderEmailText({
      ...base,
      workspace: { document: { subject: "WS {{number}}", body: "WS body" } },
      contact: { document: { body: "Contact body for {{customer}}" } },
    });
    expect(ct).toEqual({ subject: "WS 2026-001", body: "Contact body for Odberatel a.s." });

    const tpl = renderEmailText({
      ...base,
      workspace: { document: { subject: "WS", body: "WS body" } },
      contact: { document: { subject: "CT", body: "CT body" } },
      template: { document: { subject: "TPL {{number}}" } },
    });
    expect(tpl).toEqual({ subject: "TPL 2026-001", body: "CT body" });

    const doc = renderEmailText({
      ...base,
      workspace: { document: { subject: "WS", body: "WS body" } },
      contact: { document: { subject: "CT", body: "CT body" } },
      template: { document: { subject: "TPL", body: "TPL body" } },
      document: { document: { body: "Doc body" } },
    });
    expect(doc).toEqual({ subject: "TPL", body: "Doc body" });

    const send = renderEmailText({
      ...base,
      workspace: { document: { subject: "WS", body: "WS body" } },
      document: { document: { subject: "DOC", body: "Doc body" } },
      send: { subject: "Custom subject", body: "Custom body" },
    });
    expect(send).toEqual({ subject: "Custom subject", body: "Custom body" });
  });

  test("interpolateEmailText leaves unknown placeholders intact", () => {
    expect(interpolateEmailText("Hi {{customer}}, {{unknown}}", { customer: "Acme" })).toBe(
      "Hi Acme, {{unknown}}",
    );
  });

  test("bodyToHtml escapes HTML and formats paragraphs and line breaks", () => {
    expect(bodyToHtml("Hello <world>\nLine 2\n\nSecond & last")).toBe(
      "<p>Hello &#60;world&#62;<br>Line 2</p>\n<p>Second &#38; last</p>",
    );
    expect(bodyToHtml("   ")).toBe("");
    expect(defaultEmailText("document", "en").subject).toBe("{{kind}} {{number}} – {{issuer}}");
  });
});
