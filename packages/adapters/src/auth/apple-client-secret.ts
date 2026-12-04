// @effect-diagnostics-next-line nodeBuiltinImport:off - Synchronous ES256 signing for Better Auth's Apple clientSecret getter.
import { createPrivateKey, sign } from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export interface AppleOAuthCredentials {
  readonly clientId: string;
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: Redacted.Redacted<string>;
}

export interface SignAppleClientSecretInput {
  readonly credentials: AppleOAuthCredentials;
  readonly nowSeconds?: number | undefined;
}

const APPLE_AUDIENCE = "https://appleid.apple.com";
const CLIENT_SECRET_TTL_SECONDS = 300;
const PEM_RE =
  /^-----BEGIN (?:EC )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END (?:EC )?PRIVATE KEY-----$/u;

const encodeHeader = Fn.flow(
  Schema.encodeResult(
    Schema.fromJsonString(Schema.Struct({ alg: Schema.Literal("ES256"), kid: Schema.String })),
  ),
  Result.getOrThrow,
);
const encodePayload = Fn.flow(
  Schema.encodeResult(
    Schema.fromJsonString(
      Schema.Struct({
        iss: Schema.String,
        iat: Schema.Finite,
        exp: Schema.Finite,
        aud: Schema.Literal(APPLE_AUDIENCE),
        sub: Schema.String,
      }),
    ),
  ),
  Result.getOrThrow,
);

/** Normalizes literal `\n` escapes from single-line env vars into real PEM newlines. */
export const normalizeApplePrivateKey = (raw: string): string =>
  Fn.pipe(raw, Str.replaceAll("\\n", "\n"), Str.trim);

/** Structural check for an Apple `.p8` PKCS#8 or EC PEM private key. */
export const isApplePrivateKeyPem = (raw: string): boolean =>
  PEM_RE.test(normalizeApplePrivateKey(raw));

const toBase64Url = (value: string | Uint8Array): string =>
  Buffer.from(value).toString("base64url");

/**
 * Mints a short-lived ES256 client-secret JWT for Sign in with Apple using the
 * `.p8` private key so production never relies on a static 6-month token.
 */
export const signAppleClientSecret = (input: SignAppleClientSecretInput): string => {
  const { credentials } = input;
  const nowSeconds =
    input.nowSeconds ?? Math.floor(DateTime.toEpochMillis(DateTime.nowUnsafe()) / 1000);
  const header = toBase64Url(encodeHeader({ alg: "ES256", kid: credentials.keyId }));
  const payload = toBase64Url(
    encodePayload({
      iss: credentials.teamId,
      iat: nowSeconds,
      exp: nowSeconds + CLIENT_SECRET_TTL_SECONDS,
      aud: APPLE_AUDIENCE,
      sub: credentials.clientId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const key = credentials.privateKey.pipe(
    Redacted.value,
    normalizeApplePrivateKey,
    createPrivateKey,
  );
  const signature = sign("sha256", Buffer.from(signingInput), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${toBase64Url(signature)}`;
};
