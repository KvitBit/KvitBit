/**
 * `PushTokenCipher` (ADR-0010): AES-256-GCM with a random 12-byte IV, stored as
 * `v1:<base64(iv || ciphertext+tag)>`, and a hex SHA-256 `token_hash` for dedupe.
 */
import { PushTokenCipher } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import { bytes, subtle, utf8 } from "./shared";

const PREFIX = "v1:";
const IV_BYTES = 12;
const KEY_BYTES = 32;

/** Decodes a base64 `KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY`; `None` unless exactly 32 bytes. */
export const decodePushTokenKey = (raw: string): Option.Option<Uint8Array<ArrayBuffer>> =>
  Base64.decode(Str.trim(raw)).pipe(
    Result.getSuccess,
    Option.map(bytes),
    Option.filter((key) => key.byteLength === KEY_BYTES),
  );

/**
 * A fixed key for development and tests only; wiring never uses it when `KVITBIT_ENV` is
 * `production`.
 */
export const DEV_PUSH_TOKEN_KEY: string = Base64.encode(
  new Uint8Array(KEY_BYTES).map((_, i) => i + 1),
);

const toHex = (digest: ArrayBuffer): string =>
  Arr.join(
    Arr.map(Array.from(new Uint8Array(digest)), (b) => Str.padStart(2, "0")(b.toString(16))),
    "",
  );

const hash = Effect.fn("PushTokenCipher.hash")((token: string) =>
  Effect.map(
    subtle((c) => c.digest("SHA-256", utf8(token))),
    toHex,
  ),
);

/** A cipher over a raw 32-byte key. Decrypting foreign or tampered input is a defect. */
export const makePushTokenCipher = (
  rawKey: Uint8Array,
): Effect.Effect<PushTokenCipher["Service"]> =>
  Effect.gen(function* () {
    const key = yield* subtle((c) =>
      c.importKey("raw", bytes(rawKey), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]),
    );
    const encrypt = Effect.fn("PushTokenCipher.encrypt")(function* (token: string) {
      const iv = bytes(globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES)));
      const sealed = yield* subtle((c) => c.encrypt({ name: "AES-GCM", iv }, key, utf8(token)));
      const out = new Uint8Array(IV_BYTES + sealed.byteLength);
      out.set(iv);
      out.set(new Uint8Array(sealed), IV_BYTES);
      return `${PREFIX}${Base64.encode(out)}`;
    });
    const decrypt = Effect.fn("PushTokenCipher.decrypt")(function* (ciphertext: string) {
      if (!Str.startsWith(PREFIX)(ciphertext)) {
        return yield* Effect.die(new Error("push token ciphertext: unknown version"));
      }
      const raw = Result.getOrUndefined(Base64.decode(Str.slice(PREFIX.length)(ciphertext)));
      if (raw === undefined || raw.byteLength <= IV_BYTES) {
        return yield* Effect.die(new Error("push token ciphertext: malformed"));
      }
      const plain = yield* subtle((c) =>
        c.decrypt(
          { name: "AES-GCM", iv: bytes(raw.subarray(0, IV_BYTES)) },
          key,
          bytes(raw.subarray(IV_BYTES)),
        ),
      );
      return new TextDecoder().decode(plain);
    });
    return PushTokenCipher.of({ encrypt, decrypt, hash });
  });

/** `PushTokenCipher` from a base64 key; an invalid key is a defect (validate it at boot). */
export const layerPushTokenCipher = (base64Key: string): Layer.Layer<PushTokenCipher> =>
  decodePushTokenKey(base64Key).pipe(
    Option.match({
      onNone: () => Effect.die(new Error("push token key must be 32 bytes of base64")),
      onSome: makePushTokenCipher,
    }),
    Layer.effect(PushTokenCipher),
  );

const unconfigured = Effect.die(new Error("push token cipher is not configured"));

/** For production without push: any use is a defect, since registration is refused. */
export const layerUnconfiguredPushTokenCipher: Layer.Layer<PushTokenCipher> = Layer.succeed(
  PushTokenCipher,
  PushTokenCipher.of({
    encrypt: Effect.fn("PushTokenCipher.encrypt")(() => unconfigured),
    decrypt: Effect.fn("PushTokenCipher.decrypt")(() => unconfigured),
    hash,
  }),
);
