/**
 * Shared AES-256-GCM AEAD primitive over WebCrypto. Callers hold an opaque `AesGcmKey`
 * handle and choose their own storage envelope; all algorithm parameters stay here.
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const AES_GCM_KEY_BYTES = 32;
export const AES_GCM_IV_BYTES = 12;

const AesGcmKeySymbol: unique symbol = Symbol("@kvitbit/adapters/crypto/AesGcmKey");

/** Opaque handle to a validated 256-bit AES-GCM key. */
export interface AesGcmKey {
  readonly [AesGcmKeySymbol]: CryptoKey;
}

export class AesGcmError extends Schema.TaggedError<
  AesGcmError,
  { readonly brand: unique symbol }
>()("AesGcmError", {
  reason: Schema.Literals(["invalid_key", "invalid_iv", "encrypt_failed", "decrypt_failed"]),
}) {}

const toBytes = (input: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from(input);

const gcmParams = (iv: Uint8Array<ArrayBuffer>, aad: Uint8Array | undefined) =>
  aad === undefined
    ? { name: "AES-GCM", iv }
    : { name: "AES-GCM", iv, additionalData: toBytes(aad) };

/** Imports a raw 32-byte key into an opaque non-extractable AES-256-GCM handle. */
export const importAesGcmKey = Effect.fn("Crypto.importAesGcmKey")(function* (rawKey: Uint8Array) {
  if (rawKey.byteLength !== AES_GCM_KEY_BYTES) {
    return yield* AesGcmError.make({ reason: "invalid_key" });
  }
  const key = yield* Effect.tryPromise({
    try: () =>
      globalThis.crypto.subtle.importKey("raw", toBytes(rawKey), { name: "AES-GCM" }, false, [
        "encrypt",
        "decrypt",
      ]),
    catch: () => AesGcmError.make({ reason: "invalid_key" }),
  });
  return { [AesGcmKeySymbol]: key } satisfies AesGcmKey;
});

export interface SealAesGcmInput {
  readonly key: AesGcmKey;
  readonly plaintext: Uint8Array;
  readonly aad?: Uint8Array | undefined;
}

export interface SealedAesGcm {
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly ciphertext: Uint8Array<ArrayBuffer>;
}

/** Encrypts `plaintext` under `key` with a fresh random 12-byte IV and optional AAD. */
export const sealAesGcm = Effect.fn("Crypto.sealAesGcm")(function* (input: SealAesGcmInput) {
  const iv = toBytes(globalThis.crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES)));
  const encrypted = yield* Effect.tryPromise({
    try: () =>
      globalThis.crypto.subtle.encrypt(
        gcmParams(iv, input.aad),
        input.key[AesGcmKeySymbol],
        toBytes(input.plaintext),
      ),
    catch: () => AesGcmError.make({ reason: "encrypt_failed" }),
  });
  return { iv, ciphertext: new Uint8Array(encrypted) } satisfies SealedAesGcm;
});

export interface OpenAesGcmInput {
  readonly key: AesGcmKey;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly aad?: Uint8Array | undefined;
}

/** Authenticates and decrypts `ciphertext` under `key`, `iv`, and optional AAD. */
export const openAesGcm = Effect.fn("Crypto.openAesGcm")(function* (input: OpenAesGcmInput) {
  if (input.iv.byteLength !== AES_GCM_IV_BYTES) {
    return yield* AesGcmError.make({ reason: "invalid_iv" });
  }
  const decrypted = yield* Effect.tryPromise({
    try: () =>
      globalThis.crypto.subtle.decrypt(
        gcmParams(toBytes(input.iv), input.aad),
        input.key[AesGcmKeySymbol],
        toBytes(input.ciphertext),
      ),
    catch: () => AesGcmError.make({ reason: "decrypt_failed" }),
  });
  return new Uint8Array(decrypted);
});
