import { expect, test } from "bun:test";
import * as Str from "effect/String";

const certUrl = new URL("../code-signing/code-signing-certificate.pem", import.meta.url);

test("committed OTA code-signing certificate is a valid PEM certificate", async () => {
  const pem = Str.trim(await Bun.file(certUrl).text());
  expect(Str.startsWith("-----BEGIN CERTIFICATE-----")(pem)).toBe(true);
  expect(Str.endsWith("-----END CERTIFICATE-----")(pem)).toBe(true);
  expect(pem.length).toBeGreaterThan(500);
});
