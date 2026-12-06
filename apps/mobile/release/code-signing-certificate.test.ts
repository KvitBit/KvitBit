import { expect, test } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Node provides X.509 parsing for this release test.
import { X509Certificate } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

const certUrl = new URL("../code-signing/code-signing-certificate.pem", import.meta.url);

test("committed OTA certificate has a valid RSA signing identity", async () => {
  const certificate = new X509Certificate(await Bun.file(certUrl).text());
  const now = Effect.runSync(Clock.currentTimeMillis);

  expect(certificate.subject).toBe("CN=Kvitbit Mobile Updates");
  expect(certificate.issuer).toBe(certificate.subject);
  expect(Date.parse(certificate.validFrom)).toBeLessThanOrEqual(now);
  expect(Date.parse(certificate.validTo)).toBeGreaterThan(now);
  expect(certificate.publicKey.asymmetricKeyType).toBe("rsa");
  expect(certificate.verify(certificate.publicKey)).toBe(true);
});
