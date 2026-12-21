import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import { parseEmail } from "../src/mime";

const toBytes = (raw: string) => new TextEncoder().encode(raw);

describe("@kvitbit/mail-forwarder MIME RFC 5987 attachment filenames", () => {
  test("decodes UTF-8 percent-encoded filename* and preserves non-hex percent literals", () => {
    const email = parseEmail(
      toBytes(
        Arr.join(
          [
            "From: Banka <avizo@bank.cz>",
            "Subject: Avizo",
            'Content-Type: multipart/mixed; boundary="b1"',
            "",
            "--b1",
            "Content-Type: application/pdf",
            "Content-Disposition: attachment; filename*=UTF-8''v%C3%BDpis%20100%ZZ.pdf",
            "",
            "PDFDATA",
            "--b1",
            "Content-Type: application/pdf",
            "Content-Disposition: attachment; filename*=''plain.pdf",
            "",
            "PLAIN",
            "--b1",
            "Content-Type: application/pdf",
            "Content-Disposition: attachment; filename*=fallback-no-quotes.pdf",
            "",
            "FALLBACK",
            "--b1--",
            "",
          ],
          "\r\n",
        ),
      ),
    );

    expect(Arr.map(email.attachments, (part) => part.filename)).toEqual([
      "výpis 100%ZZ.pdf",
      "plain.pdf",
      "fallback-no-quotes.pdf",
    ]);
  });
});
