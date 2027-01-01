/**
 * AES-256-GCM secret box over the shared AEAD primitive for BYO address book credentials
 * (design §8). Implements `@kvitbit/domain/ports` `SecretBox` directly.
 */

import {
  SecretBox,
  type SecretBoxAad,
  SecretBoxError,
  SecretBoxKeyringError,
} from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  AES_GCM_IV_BYTES,
  AES_GCM_KEY_BYTES,
  type AesGcmKey,
  importAesGcmKey,
  openAesGcm,
  sealAesGcm,
} from "./aead";

export { type SecretBoxAad, SecretBoxError, SecretBoxKeyringError };

export interface Keyring {
  readonly activeKid: string;
  readonly keys: ReadonlyMap<string, AesGcmKey>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

const Envelope = Schema.fromJsonString(
  Schema.Struct({ v: Schema.Literal(1), kid: Schema.String, iv: Schema.String, ct: Schema.String }),
);
const decodeEnvelope = Schema.decodeUnknownOption(Envelope);
const encodeEnvelope = Schema.encodeEffect(Envelope);

const fail = (reason: SecretBoxError["reason"]) => Effect.fail(SecretBoxError.make({ reason }));
const keyringFail = (message: string) => Effect.fail(SecretBoxKeyringError.make({ message }));
/** Logs the underlying crypto or encoding failure, then fails with the box's own reason. */
const failLogged =
  (reason: SecretBoxError["reason"]) =>
  <E>(error: E) =>
    Effect.logDebug(`SecretBox failed: ${reason}`, error).pipe(Effect.andThen(fail(reason)));
const aadBytes = (aad: SecretBoxAad) => textEncoder.encode(`${aad.workspaceId}|${aad.bookId}`);

const parseEntry = Effect.fn("SecretBox.parseKeyringEntry")(function* (entry: string) {
  const parts = Fn.pipe(entry, Str.split(":"), Arr.map(Str.trim));
  const [kid = "", encoded = ""] = parts;
  if (parts.length !== 2 || kid.length === 0) {
    return yield* keyringFail("each keyring entry must be kid:base64key");
  }
  const raw = Base64.decode(encoded);
  if (Result.isFailure(raw) || raw.success.length !== AES_GCM_KEY_BYTES) {
    return yield* keyringFail(`key ${kid} must be ${AES_GCM_KEY_BYTES} base64-encoded bytes`);
  }
  const key = yield* importAesGcmKey(raw.success).pipe(
    Effect.catch((error) =>
      Effect.logWarning(`SecretBox key ${kid} did not import`, error).pipe(
        Effect.andThen(keyringFail(`key ${kid} is not a valid AES key`)),
      ),
    ),
  );
  return [kid, key] as const;
});

/**
 * Parses `KVITBIT_SECRETS_KEYS`: comma-separated `kid:base64(32-byte key)` entries, for
 * example `k2:...,k1:...`. Keep retired kids in the ring so their envelopes still open.
 */
export const parseKeyring = Effect.fn("SecretBox.parseKeyring")(function* (
  raw: Redacted.Redacted<string>,
  activeKid: string,
) {
  const entries = Fn.pipe(
    Redacted.value(raw),
    Str.split(","),
    Arr.map(Str.trim),
    Arr.filter(Str.isNonEmpty),
  );
  const parsed = yield* Effect.forEach(entries, parseEntry, { concurrency: 1 });
  const keys = new Map(parsed);
  if (keys.size !== parsed.length) {
    return yield* keyringFail("keyring kids must be unique");
  }
  if (!keys.has(activeKid)) {
    return yield* keyringFail(`active kid ${activeKid} is not in the keyring`);
  }
  return { activeKid, keys } satisfies Keyring;
});

const decodeParts = (envelope: string) =>
  Fn.pipe(
    Base64.decodeString(envelope),
    Result.getSuccess,
    Option.flatMap(decodeEnvelope),
    Option.flatMap((env) => {
      const iv = Result.getSuccess(Base64.decode(env.iv));
      const ct = Result.getSuccess(Base64.decode(env.ct));
      return Option.all({ iv, ct }).pipe(
        Option.filter((parts) => parts.iv.length === AES_GCM_IV_BYTES),
        Option.map((parts) => ({ kid: env.kid, ...parts })),
      );
    }),
  );

/** Builds the service; `Option.none()` keyring makes every call fail with `no_key`. */
export const makeSecretBox = (keyring: Option.Option<Keyring>) =>
  SecretBox.of({
    seal: Effect.fn("SecretBox.seal")(function* (aad, plaintext) {
      if (Option.isNone(keyring)) {
        return yield* fail("no_key");
      }
      const { activeKid, keys } = keyring.value;
      const key = keys.get(activeKid);
      if (key === undefined) {
        return yield* fail("no_key");
      }
      const plain = textEncoder.encode(String(Redacted.value(plaintext)));
      const { iv, ciphertext } = yield* sealAesGcm({
        key,
        plaintext: plain,
        aad: aadBytes(aad),
      }).pipe(Effect.catch(failLogged("no_key")));
      const json = yield* encodeEnvelope({
        v: 1,
        kid: activeKid,
        iv: Base64.encode(iv),
        ct: Base64.encode(ciphertext),
      }).pipe(Effect.catch(failLogged("malformed")));
      return Base64.encode(json);
    }),
    open: Effect.fn("SecretBox.open")(function* (aad, envelope) {
      if (Option.isNone(keyring)) {
        return yield* fail("no_key");
      }
      const parts = decodeParts(envelope);
      if (Option.isNone(parts)) {
        return yield* fail("malformed");
      }
      const key = keyring.value.keys.get(parts.value.kid);
      if (key === undefined) {
        return yield* fail("unknown_kid");
      }
      const plain = yield* openAesGcm({
        key,
        iv: parts.value.iv,
        ciphertext: parts.value.ct,
        aad: aadBytes(aad),
      }).pipe(Effect.catch(failLogged("auth_failed")));
      const text = yield* Effect.try({
        try: () => textDecoder.decode(plain),
        catch: () => SecretBoxError.make({ reason: "malformed" }),
      });
      return Redacted.make(text);
    }),
  });

/** Layer from an optional raw keyring and active kid; a configured but invalid ring fails the build. */
export const makeSecretBoxLayer = (
  config: Option.Option<{ readonly keys: Redacted.Redacted<string>; readonly activeKid: string }>,
) =>
  config.pipe(
    Option.match({
      onNone: () => Effect.succeed(Option.none<Keyring>()),
      onSome: (cfg) => Effect.asSome(parseKeyring(cfg.keys, cfg.activeKid)),
    }),
    Effect.map(makeSecretBox),
    Layer.effect(SecretBox),
  );
