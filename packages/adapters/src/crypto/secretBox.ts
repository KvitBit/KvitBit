/**
 * AES-256-GCM secret box over WebCrypto for BYO address book credentials (design §8).
 * Mirrors the core `SecretBox` port; the server binds this adapter to that port.
 */

import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export class SecretBoxError extends Schema.TaggedError<
  SecretBoxError,
  { readonly brand: unique symbol }
>()("SecretBoxError", {
  reason: Schema.Literals(["unknown_kid", "malformed", "auth_failed", "no_key"]),
}) {}

export class SecretBoxKeyringError extends Schema.TaggedError<
  SecretBoxKeyringError,
  { readonly brand: unique symbol }
>()("SecretBoxKeyringError", { message: Schema.String }) {}

export interface SecretBoxAad {
  readonly workspaceId: string;
  readonly bookId: string;
}

export class SecretBox extends Context.Service<
  SecretBox,
  {
    readonly seal: (
      aad: SecretBoxAad,
      plaintext: Redacted.Redacted,
    ) => Effect.Effect<string, SecretBoxError>;
    readonly open: (
      aad: SecretBoxAad,
      envelope: string,
    ) => Effect.Effect<Redacted.Redacted, SecretBoxError>;
  }
>()("@kvitbit/adapters/crypto/secretBox") {}

export interface Keyring {
  readonly activeKid: string;
  readonly keys: ReadonlyMap<string, CryptoKey>;
}

const IV_BYTES = 12;
const KEY_BYTES = 32;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

const Envelope = Schema.fromJsonString(
  Schema.Struct({ v: Schema.Literal(1), kid: Schema.String, iv: Schema.String, ct: Schema.String }),
);
const decodeEnvelope = Schema.decodeUnknownOption(Envelope);
const encodeEnvelope = Schema.encodeEffect(Envelope);

const fail = (reason: SecretBoxError["reason"]) => Effect.fail(SecretBoxError.make({ reason }));
const keyringFail = (message: string) => Effect.fail(SecretBoxKeyringError.make({ message }));
const aadBytes = (aad: SecretBoxAad) => textEncoder.encode(`${aad.workspaceId}|${aad.bookId}`);
const bytes = (input: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from(input);

const importKey = (kid: string, raw: Uint8Array) =>
  Effect.tryPromise({
    try: () => crypto.subtle.importKey("raw", bytes(raw), "AES-GCM", false, ["encrypt", "decrypt"]),
    catch: () => SecretBoxKeyringError.make({ message: `key ${kid} is not a valid AES key` }),
  });

const parseEntry = Effect.fn("SecretBox.parseKeyringEntry")(function* (entry: string) {
  const parts = Fn.pipe(entry, Str.split(":"), Arr.map(Str.trim));
  const [kid = "", encoded = ""] = parts;
  if (parts.length !== 2 || kid.length === 0) {
    return yield* keyringFail("each keyring entry must be kid:base64key");
  }
  const raw = Base64.decode(encoded);
  if (Result.isFailure(raw) || raw.success.length !== KEY_BYTES) {
    return yield* keyringFail(`key ${kid} must be ${KEY_BYTES} base64-encoded bytes`);
  }
  const key = yield* importKey(kid, raw.success);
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

const encrypt = (key: CryptoKey, iv: Uint8Array, aad: SecretBoxAad, plaintext: Uint8Array) =>
  Effect.tryPromise({
    try: () =>
      crypto.subtle.encrypt(
        { name: "AES-GCM", iv: bytes(iv), additionalData: aadBytes(aad) },
        key,
        bytes(plaintext),
      ),
    catch: () => SecretBoxError.make({ reason: "no_key" }),
  });

const decrypt = (key: CryptoKey, iv: Uint8Array, aad: SecretBoxAad, ct: Uint8Array) =>
  Effect.tryPromise({
    try: () =>
      crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes(iv), additionalData: aadBytes(aad) },
        key,
        bytes(ct),
      ),
    catch: () => SecretBoxError.make({ reason: "auth_failed" }),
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
        Option.filter((parts) => parts.iv.length === IV_BYTES),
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
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const plain = textEncoder.encode(String(Redacted.value(plaintext)));
      const sealed = yield* encrypt(key, iv, aad, plain);
      const ct = new Uint8Array(sealed);
      const json = yield* encodeEnvelope({
        v: 1,
        kid: activeKid,
        iv: Base64.encode(iv),
        ct: Base64.encode(ct),
      }).pipe(Effect.mapError(() => SecretBoxError.make({ reason: "malformed" })));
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
      const plain = yield* decrypt(key, parts.value.iv, aad, parts.value.ct);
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
  Layer.effect(
    SecretBox,
    Effect.map(
      Option.match(config, {
        onNone: () => Effect.succeed(Option.none<Keyring>()),
        onSome: (cfg) => Effect.asSome(parseKeyring(cfg.keys, cfg.activeKid)),
      }),
      makeSecretBox,
    ),
  );
