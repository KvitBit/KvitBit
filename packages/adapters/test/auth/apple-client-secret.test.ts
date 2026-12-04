import { expect, test } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Generate and verify an ephemeral P-256 keypair in tests.
import { generateKeyPairSync, verify } from "node:crypto";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  isApplePrivateKeyPem,
  normalizeApplePrivateKey,
  signAppleClientSecret,
} from "../../src/auth/apple-client-secret";

const decodeJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));

test("signAppleClientSecret mints a verifiable ES256 JWT with Apple claims", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const singleLine = Str.replaceAll("\n", "\\n")(pem);

  expect(isApplePrivateKeyPem(pem)).toBe(true);
  expect(isApplePrivateKeyPem(singleLine)).toBe(true);
  expect(isApplePrivateKeyPem("not-a-pem")).toBe(false);
  expect(normalizeApplePrivateKey(singleLine)).toBe(Str.trim(pem));

  const jwt = signAppleClientSecret({
    credentials: {
      clientId: "com.kvitbit.web",
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      privateKey: Redacted.make(singleLine),
    },
    nowSeconds: 1_700_000_000,
  });

  const parts = Str.split(jwt, ".");
  expect(parts).toHaveLength(3);
  const [headerB64 = "", payloadB64 = "", sigB64 = ""] = parts;
  const parseSegment = (segment: string) =>
    decodeJson(Buffer.from(segment, "base64url").toString("utf8")).pipe(Result.getOrThrow);
  expect(parseSegment(headerB64)).toEqual({
    alg: "ES256",
    kid: "KEY1234567",
  });
  expect(parseSegment(payloadB64)).toEqual({
    iss: "TEAM123456",
    iat: 1_700_000_000,
    exp: 1_700_000_300,
    aud: "https://appleid.apple.com",
    sub: "com.kvitbit.web",
  });
  const ok = verify(
    "sha256",
    Buffer.from(`${headerB64}.${payloadB64}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(sigB64, "base64url"),
  );
  expect(ok).toBe(true);
});
