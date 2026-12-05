// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect Crypto has no AES-GCM or scrypt operations.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import {
  type PersistedState,
  State,
  type StateService,
  StateStoreError,
} from "alchemy/State/State";
import { encodeState, reviveState } from "alchemy/State/StateEncoding";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const prefix = "kvitbit:sealed:1:";
const recordType = "Kvitbit.EncryptedState";
interface Address {
  stack: string;
  stage: string;
  fqn?: string;
}

const deriveKey = (passphrase: Redacted.Redacted<string>, salt: Uint8Array) =>
  scryptSync(Redacted.value(passphrase), salt, 32, {
    N: 2 ** 15,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });

const asString = Schema.decodeUnknownOption(Schema.String);
const missingPassphrase = () =>
  new StateStoreError({ message: "ALCHEMY_STATE_PASSPHRASE is required to read encrypted state" });

const associatedData = ({ stack, stage, fqn }: Address) =>
  // @effect-diagnostics-next-line globalJson:off -- The authenticated address consists only of strings.
  Buffer.from(JSON.stringify([stack, stage, fqn]));

const sealState =
  (writeSalt: Buffer, writeKey: Buffer) =>
  <Value>(address: Address, value: Value) =>
    Effect.try({
      try: () => {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", writeKey, iv).setAAD(associatedData(address));
        // @effect-diagnostics-next-line globalJsonInEffect:off -- Alchemy provides its own state encoder.
        const payload = JSON.stringify({ value: encodeState(value) });
        return (
          prefix +
          Buffer.concat([
            writeSalt,
            iv,
            cipher.update(payload),
            cipher.final(),
            cipher.getAuthTag(),
          ]).toString("base64")
        );
      },
      catch: () => new StateStoreError({ message: "Could not seal Alchemy state" }),
    });

export const makeStateCipher = (passphrase: Redacted.Redacted<string>) => {
  const writeSalt = randomBytes(16);
  const writeKey = deriveKey(passphrase, writeSalt);
  const readKeys = new Map<string, Buffer>([[writeSalt.toString("base64"), writeKey]]);

  const open = Effect.fn(function* <Value>(address: Address, sealed: Value) {
    const text = asString(sealed);
    if (text._tag !== "Some" || !Str.startsWith(prefix)(text.value)) {
      return yield* new StateStoreError({ message: "Missing encrypted state envelope" });
    }
    const bytes = Buffer.from(Str.slice(prefix.length)(text.value), "base64");
    if (bytes.length < 44) {
      return yield* new StateStoreError({ message: "Truncated encrypted state" });
    }
    return yield* Effect.try({
      try: (): unknown => {
        const salt = bytes.subarray(0, 16);
        const saltId = salt.toString("base64");
        const key = readKeys.get(saltId) ?? deriveKey(passphrase, salt);
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(16, 28))
          .setAAD(associatedData(address))
          .setAuthTag(bytes.subarray(-16));
        const plaintext = Buffer.concat([
          decipher.update(bytes.subarray(28, -16)),
          decipher.final(),
        ]);
        readKeys.set(saltId, key);
        // @effect-diagnostics-next-line globalJsonInEffect:off -- Alchemy state decoding needs its reviver.
        return JSON.parse(plaintext.toString("utf8"), reviveState).value;
      },
      catch: () => new StateStoreError({ message: "Could not open encrypted Alchemy state" }),
    });
  });

  return { seal: sealState(writeSalt, writeKey), open };
};

export const encryptStateStore =
  (cipher?: ReturnType<typeof makeStateCipher>) =>
  (store: StateService): StateService => {
    const get: StateService["get"] = Effect.fn(function* (request) {
      const record = yield* store.get(request);
      if (record?.kind !== "action" || record.actionType !== recordType) return record;
      if (cipher === undefined) return yield* missingPassphrase();
      const value = yield* cipher.open(request, record.input);
      // Authenticated records can only originate from the typed set method below.
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: The authenticated payload was a PersistedState before serialization.
      return value as PersistedState;
    });

    return {
      ...store,
      get,
      getReplacedResources: Effect.fn(function* (request) {
        const keys = yield* store.list(request);
        const records = yield* Effect.forEach(keys, (fqn) => get({ ...request, fqn }), {
          concurrency: 1,
        });
        return Arr.filter(records, (record) => record?.status === "replaced");
      }),
      set: (request) =>
        cipher === undefined
          ? store.set(request)
          : cipher.seal(request, request.value).pipe(
              Effect.flatMap((input) =>
                store.set({
                  ...request,
                  value: {
                    kind: "action",
                    actionType: recordType,
                    fqn: request.fqn,
                    logicalId: request.value.logicalId,
                    namespace: undefined,
                    status: "running",
                    downstream: [],
                    inputHash: "",
                    input,
                  },
                }),
              ),
              Effect.as(request.value),
            ),
      getOutput: (request) =>
        store.getOutput(request).pipe(
          Effect.flatMap((value) => {
            const text = asString(value);
            if (text._tag !== "Some" || !Str.startsWith(prefix)(text.value)) {
              return Effect.succeed(value);
            }
            return cipher?.open(request, text.value) ?? Effect.fail(missingPassphrase());
          }),
        ),
      setOutput: (request) =>
        cipher === undefined
          ? store.setOutput(request)
          : cipher.seal(request, request.value).pipe(
              Effect.flatMap((value) => store.setOutput({ ...request, value })),
              Effect.as(request.value),
            ),
    };
  };

export const encryptedState = (passphrase?: Redacted.Redacted<string>) =>
  Layer.effect(
    State,
    Effect.gen(function* () {
      const state = yield* State;
      if (passphrase !== undefined && Redacted.value(passphrase).length === 0) {
        return yield* Effect.die("ALCHEMY_STATE_PASSPHRASE is empty");
      }
      const cipher =
        passphrase === undefined
          ? undefined
          : yield* Effect.sync(() => makeStateCipher(passphrase));
      // @effect-diagnostics-next-line returnEffectInGen:off -- State stores a lazy Effect.
      return state.pipe(Effect.map(encryptStateStore(cipher)));
    }),
  );
