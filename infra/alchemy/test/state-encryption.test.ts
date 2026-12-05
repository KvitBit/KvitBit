import { expect, test } from "bun:test";
import { type BucketObjects, makeBucketState } from "alchemy/State/BucketState";
import { InMemoryService } from "alchemy/State/InMemoryState";
import type { PersistedState, StateService } from "alchemy/State/State";
import { encodeState } from "alchemy/State/StateEncoding";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import { encryptStateStore, makeStateCipher } from "../src/state-encryption";

const address = { stack: "Kvitbit", stage: "prod", fqn: "Task" };
const passphrase = Redacted.make("test-state-passphrase");
const sealedPrefix = /^kvitbit:sealed:1:/;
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

test("state records and outputs round-trip across clients without exposing secrets", async () => {
  const store = await Effect.runPromise(InMemoryService());
  const writer = encryptStateStore(makeStateCipher(passphrase))(store);
  const reader = encryptStateStore(makeStateCipher(passphrase))(store);
  expect(await Effect.runPromise(writer.set({ ...address, value: record }))).toBe(record);
  const scope = { stack: address.stack, stage: address.stage };
  await Effect.runPromise(writer.setOutput({ ...scope, value: record.input }));
  const stored = await Effect.runPromise(store.get(address));
  expect(stored?.kind === "action" && stored.input).toMatch(sealedPrefix);
  const rawOutput = await Effect.runPromise(store.getOutput(scope));
  expect(rawOutput).toMatch(sealedPrefix);
  expect(await Effect.runPromise(reader.get(address))).toEqual(record);
  expect(await Effect.runPromise(reader.getOutput(scope))).toEqual(record.input);

  await expect(encryptStateStore()(store).get(address).pipe(Effect.runPromise)).rejects.toThrow(
    "ALCHEMY_STATE_PASSPHRASE",
  );
  const wrongKey = encryptStateStore(makeStateCipher(Redacted.make("wrong-key")))(store);
  await expect(wrongKey.get(address).pipe(Effect.runPromise)).rejects.toThrow("Could not open");
  if (stored === undefined) throw new Error("Missing stored record");
  const moved = { ...address, fqn: "OtherTask" };
  await Effect.runPromise(store.set({ ...moved, value: stored }));
  await expect(reader.get(moved).pipe(Effect.runPromise)).rejects.toThrow("Could not open");
});

test("a fresh encrypted client restores the old chain of a replaced resource", async () => {
  const store = await Effect.runPromise(InMemoryService());
  const writer = encryptStateStore(makeStateCipher(passphrase))(store);
  const old = {
    status: "created",
    fqn: address.fqn,
    logicalId: address.fqn,
    namespace: undefined,
    resourceType: "Example",
    instanceId: "old",
    providerVersion: 0,
    downstream: [],
    bindings: [],
    props: {},
    attr: record.input,
  } satisfies PersistedState;
  const replaced = {
    ...old,
    status: "replaced",
    instanceId: "new",
    old,
    deleteFirst: false,
  } satisfies PersistedState;
  await Effect.runPromise(writer.set({ ...address, value: replaced }));

  const reader = encryptStateStore(makeStateCipher(passphrase))(store);
  expect(await Effect.runPromise(reader.getReplacedResources(address))).toEqual([replaced]);
});

const scope = { stack: address.stack, stage: address.stage };
const sealedJsonPrefix = /^"kvitbit:sealed:1:/;
const outputKey = "Kvitbit/prod/__stack_output__.json";
const recordKey = "Kvitbit/prod/Task.json";
const leaseKey = "Kvitbit/prod/__lease__.json";

const bucketFixture = () => {
  const values = new Map<string, { text: string; version: string }>();
  let generation = 0;
  const put = (key: string, text: string) => {
    const version = String(++generation);
    values.set(key, { text, version });
    return version;
  };
  const bucket: BucketObjects = {
    listKeys: () => Effect.die("Unexpected list"),
    listChildren: () => Effect.die("Unexpected list"),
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
  const build = (objects = bucket) =>
    makeBucketState({ id: "fixture", label: "Fixture", objects: Effect.succeed(objects) });
  return { bucket, build, put };
};

test("configured reads seal existing records and outputs while preserving their values", () =>
  Effect.gen(function* () {
    const { bucket, build, put } = bucketFixture();
    put(recordKey, JSON.stringify(encodeState(record)));
    put(outputKey, JSON.stringify(encodeState(record.input)));
    const store = yield* build();
    const reader = encryptStateStore(makeStateCipher(passphrase))(store);

    const legacyRecord = yield* reader.get(address);
    const legacyOutput = yield* reader.getOutput(scope);
    expect(legacyRecord).toEqual(record);
    expect(legacyOutput).toEqual(record.input);

    const migratedRecord = yield* bucket.read(recordKey);
    const migratedOutput = yield* bucket.read(outputKey);
    expect(migratedRecord?.text).toContain("Kvitbit.EncryptedState");
    expect(migratedOutput?.text).toMatch(sealedJsonPrefix);

    const decodedRecord = yield* reader.get(address);
    const decodedOutput = yield* reader.getOutput(scope);
    expect(decodedRecord).toEqual(record);
    expect(decodedOutput).toEqual(record.input);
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
    put(fixture.key, JSON.stringify(encodeState(fixture.legacy)));
    const first = yield* build({
      ...bucket,
      write: (key, text, condition) =>
        (key === fixture.key
          ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
          : Effect.void
        ).pipe(Effect.andThen(bucket.write(key, text, condition))),
    });
    const firstClient = encryptStateStore(makeStateCipher(passphrase))(first);
    const migration = yield* Effect.forkChild(fixture.read(firstClient));
    yield* Deferred.await(entered);
    put(leaseKey, JSON.stringify({ token: "expired", expiresAt: 0 }));
    const second = yield* build();
    const secondClient = encryptStateStore(makeStateCipher(passphrase))(second);
    yield* fixture.write(secondClient);
    yield* Deferred.succeed(release, undefined);

    const original = yield* Fiber.join(migration);
    const current = yield* fixture.read(secondClient);
    expect(original).toEqual(fixture.legacy);
    expect(current).toEqual(fixture.newer);
  }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto), Effect.runPromise),
);
