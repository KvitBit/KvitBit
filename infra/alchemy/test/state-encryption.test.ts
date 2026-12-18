import { expect, test } from "bun:test";
import { type BucketObjects, makeBucketState } from "alchemy/State/BucketState";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import type { PersistedState, StateService } from "alchemy/State/State";
import { encodeState } from "alchemy/State/StateEncoding";
import { isSealed, stateCodec } from "alchemy/State/StateEncryption";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  isLegacySealedText,
  makeTransitionalStateCodec,
  sealLegacyObjectForTest,
} from "../src/state-encryption";

const address = { stack: "Kvitbit", stage: "prod", fqn: "Task" };
const scope = { stack: address.stack, stage: address.stage };
const passphrase = Redacted.make("test-state-passphrase");
const outputKey = "Kvitbit/prod/__stack_output__.json";
const recordKey = "Kvitbit/prod/Task.json";
const leaseKey = "Kvitbit/prod/__lease__.json";
const encodeJson = Fn.flow(
  Schema.encodeResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
);

const record = {
  kind: "action",
  status: "running",
  actionType: "Example",
  namespace: undefined,
  logicalId: "Task",
  fqn: "Task",
  downstream: [],
  inputHash: "fixture",
  input: {
    token: Redacted.make("sample-secret"),
    at: DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-01")),
  },
} satisfies PersistedState;

const bucketFixture = () => {
  const values = new Map<string, { text: string; version: string }>();
  let generation = 0;
  const put = (key: string, text: string) => {
    const version = String(++generation);
    values.set(key, { text, version });
    return version;
  };
  const bucket: BucketObjects = {
    listKeys: (prefix) =>
      Effect.sync(() => Arr.filter([...values.keys()], (key) => Str.startsWith(prefix)(key))),
    listChildren: () => Effect.succeed([]),
    read: (key) => Effect.sync(() => values.get(key)),
    write: (key, text, condition) =>
      Effect.sync(() => {
        const current = values.get(key);
        if (condition !== undefined && "ifAbsent" in condition && current !== undefined) return;
        if (
          condition !== undefined &&
          "ifVersion" in condition &&
          current?.version !== condition.ifVersion
        )
          return;
        return put(key, text);
      }),
    delete: (key) =>
      Effect.sync(() => {
        values.delete(key);
      }),
    deleteMany: () => Effect.die("Unexpected delete"),
  };
  const build = (options?: {
    readonly objects?: BucketObjects;
    readonly key?: Redacted.Redacted<string> | undefined;
  }) =>
    Effect.gen(function* () {
      const base = yield* stateCodec;
      const codec = makeTransitionalStateCodec({
        base,
        legacyPassphrase: options?.key,
      });
      return yield* makeBucketState({
        id: "fixture",
        label: "Fixture",
        objects: Effect.succeed(options?.objects ?? bucket),
        codec,
      });
    }).pipe(
      Effect.provide(
        options?.key === undefined
          ? Layer.empty
          : passphraseEncryption({ passphrase: options.key }),
      ),
    );
  return { bucket, build, put };
};

test("native passphraseEncryption seals records and outputs without fake Kvitbit.EncryptedState actions", () =>
  Effect.gen(function* () {
    const { bucket, build } = bucketFixture();
    const writer = yield* build({ key: passphrase });
    const written = yield* writer.set({ ...address, value: record });
    expect(written).toEqual(record);
    yield* writer.setOutput({ ...scope, value: record.input });

    const storedRecord = yield* bucket.read(recordKey);
    const storedOutput = yield* bucket.read(outputKey);
    expect(storedRecord?.text).toBeDefined();
    expect(storedOutput?.text).toBeDefined();
    expect(isSealed(storedRecord?.text ?? "")).toBe(true);
    expect(isSealed(storedOutput?.text ?? "")).toBe(true);
    expect(storedRecord?.text).not.toContain("Kvitbit.EncryptedState");
    expect(storedRecord?.text).not.toContain("sample-secret");
    expect(storedOutput?.text).not.toContain("sample-secret");

    // Release writer lease so a fresh client can read back.
    yield* bucket.delete(leaseKey);
    const reader = yield* build({ key: passphrase });
    const readRecord = yield* reader.get(address);
    const readOutput = yield* reader.getOutput(scope);
    expect(readRecord).toEqual(record);
    expect(readOutput).toEqual(record.input);

    // Wrong passphrase fails to open sealed records.
    yield* bucket.delete(leaseKey);
    const wrongReader = yield* build({ key: Redacted.make("wrong-key") });
    const badResult = yield* Effect.result(wrongReader.get(address));
    expect(Result.isFailure(badResult)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto), Effect.runPromise));

test("transitional codec opens legacy kvitbit:sealed:1: objects, reports stale, and migrates in-place to native format", () =>
  Effect.gen(function* () {
    const { bucket, build, put } = bucketFixture();
    const legacyRecordText = sealLegacyObjectForTest({
      passphrase,
      stack: address.stack,
      stage: address.stage,
      fqn: address.fqn,
      value: record,
    });
    const legacyOutputText = sealLegacyObjectForTest({
      passphrase,
      stack: address.stack,
      stage: address.stage,
      value: record.input,
    });
    expect(isLegacySealedText(legacyRecordText)).toBe(true);
    expect(isLegacySealedText(legacyOutputText)).toBe(true);
    put(recordKey, legacyRecordText);
    put(outputKey, legacyOutputText);

    // Reading without passphrase fails cleanly.
    const unconfigured = yield* build();
    const missingPassphrase = yield* Effect.result(unconfigured.get(address));
    expect(Result.isFailure(missingPassphrase)).toBe(true);
    yield* bucket.delete(leaseKey);

    // Reading with passphrase decrypts legacy objects and rewrites them to native alchemy:sealed:1:.
    const reader = yield* build({ key: passphrase });
    const legacyReadRecord = yield* reader.get(address);
    const legacyReadOutput = yield* reader.getOutput(scope);
    expect(legacyReadRecord).toEqual(record);
    expect(legacyReadOutput).toEqual(record.input);

    const migratedRecord = yield* bucket.read(recordKey);
    const migratedOutput = yield* bucket.read(outputKey);
    expect(isLegacySealedText(migratedRecord?.text ?? "")).toBe(false);
    expect(isLegacySealedText(migratedOutput?.text ?? "")).toBe(false);
    expect(isSealed(migratedRecord?.text ?? "")).toBe(true);
    expect(isSealed(migratedOutput?.text ?? "")).toBe(true);

    // Subsequent reads decode the migrated native format cleanly.
    const nativeReadRecord = yield* reader.get(address);
    const nativeReadOutput = yield* reader.getOutput(scope);
    expect(nativeReadRecord).toEqual(record);
    expect(nativeReadOutput).toEqual(record.input);
  }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto), Effect.runPromise));

test.each([
  {
    name: "record",
    key: recordKey,
    legacy: record,
    read: (store: StateService) => store.get(address),
    write: (store: StateService) =>
      store.set({ ...address, value: { ...record, inputHash: "newer" } }),
    newer: { ...record, inputHash: "newer" },
  },
  {
    name: "output",
    key: outputKey,
    legacy: record.input,
    read: (store: StateService) => store.getOutput(scope),
    write: (store: StateService) => store.setOutput({ ...scope, value: "newer" }),
    newer: "newer",
  },
])("delayed migration preserves a newer $name after lease takeover", (fixture) =>
  Effect.gen(function* () {
    const { bucket, build, put } = bucketFixture();
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    put(fixture.key, encodeJson(encodeState(fixture.legacy)));
    const first = yield* build({
      key: passphrase,
      objects: {
        ...bucket,
        write: (key, text, condition) =>
          (key === fixture.key
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void
          ).pipe(Effect.andThen(bucket.write(key, text, condition))),
      },
    });
    const migration = yield* Effect.forkChild(fixture.read(first));
    yield* Deferred.await(entered);
    put(leaseKey, encodeJson({ token: "expired", expiresAt: 0 }));
    const second = yield* build({ key: passphrase });
    yield* fixture.write(second);
    yield* Deferred.succeed(release, undefined);

    const original = yield* Fiber.join(migration);
    const current = yield* fixture.read(second);
    expect(original).toEqual(fixture.legacy);
    expect(current).toEqual(fixture.newer);
  }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto), Effect.runPromise),
);
