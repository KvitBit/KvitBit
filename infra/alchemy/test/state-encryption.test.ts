import { expect, test } from "bun:test";
import { Credentials } from "@alchemy.run/gcp";
import { type BucketObjects, makeBucketState } from "alchemy/State/BucketState";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { type PersistedState, State, type StateService } from "alchemy/State/State";
import { encodeState } from "alchemy/State/StateEncoding";
import { isSealed, stateCodec } from "alchemy/State/StateEncryption";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  isLegacySealedText,
  makeTransitionalGcsState,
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

const makeMockGcsHttpLayer = () => {
  const store = new Map<string, { text: string; generation: string }>();
  let seq = 0;

  const client = HttpClient.make((req, url) =>
    Effect.sync(() => {
      const jsonResponse = (status: number, body: Schema.Json, headers?: Record<string, string>) =>
        HttpClientResponse.fromWeb(
          req,
          new Response(encodeJson(body), {
            status,
            headers: { "content-type": "application/json", ...headers },
          }),
        );

      if (req.method === "POST" && Str.includes("/upload/storage/v1/b/")(url.pathname)) {
        const name = url.searchParams.get("name") ?? "";
        const cond = url.searchParams.get("ifGenerationMatch");
        const current = store.get(name);
        if (cond === "0" && current !== undefined) {
          return jsonResponse(412, { error: { code: 412 } });
        }
        if (cond !== null && cond !== "0" && current?.generation !== cond) {
          return jsonResponse(412, { error: { code: 412 } });
        }
        const text = req.body._tag === "Uint8Array" ? new TextDecoder().decode(req.body.body) : "";
        const generation = String(++seq);
        store.set(name, { text, generation });
        return jsonResponse(200, { generation });
      }

      const objectMarker = "/storage/v1/b/test-bucket/o/";
      if (Str.includes(objectMarker)(url.pathname)) {
        const key = decodeURIComponent(Str.split(objectMarker)(url.pathname)[1] ?? "");
        if (req.method === "GET") {
          const entry = store.get(key);
          if (entry === undefined)
            return HttpClientResponse.fromWeb(req, new Response("", { status: 404 }));
          return HttpClientResponse.fromWeb(
            req,
            new Response(entry.text, {
              status: 200,
              headers: { "x-goog-generation": entry.generation },
            }),
          );
        }
        if (req.method === "DELETE") {
          const cond = url.searchParams.get("ifGenerationMatch");
          const entry = store.get(key);
          if (entry === undefined)
            return HttpClientResponse.fromWeb(req, new Response("", { status: 404 }));
          if (cond !== null && entry.generation !== cond) {
            return HttpClientResponse.fromWeb(req, new Response("", { status: 412 }));
          }
          store.delete(key);
          return HttpClientResponse.fromWeb(req, new Response("", { status: 204 }));
        }
      }

      if (req.method === "GET" && Str.endsWith("/storage/v1/b/test-bucket/o")(url.pathname)) {
        const prefix = url.searchParams.get("prefix") ?? "";
        const delimiter = url.searchParams.get("delimiter");
        const keys = Arr.filter([...store.keys()], (k) => Str.startsWith(prefix)(k));
        if (delimiter === "/") {
          const prefixSet = new Set<string>();
          for (const k of keys) {
            const rest = Str.slice(prefix.length)(k);
            const slash = Option.getOrElse(Str.indexOf("/")(rest), () => -1);
            if (slash >= 0) prefixSet.add(`${prefix}${Str.slice(0, slash + 1)(rest)}`);
          }
          return jsonResponse(200, { prefixes: [...prefixSet] });
        }
        return jsonResponse(200, { items: Arr.map(keys, (name) => ({ name })) });
      }

      return jsonResponse(500, { error: "unexpected" });
    }),
  );

  return { store, layer: Layer.succeed(HttpClient.HttpClient, client) };
};

test("makeTransitionalGcsState round-trips sealed records over GCS REST transport", () =>
  Effect.gen(function* () {
    const mockHttp = makeMockGcsHttpLayer();
    const mockCreds = Layer.succeed(
      Credentials,
      Effect.succeed({ accessToken: Redacted.make("test-token"), project: "test-project" }),
    );
    const layer = makeTransitionalGcsState({
      bucketName: "test-bucket",
      passphrase,
      prefix: "state/",
      httpClient: mockHttp.layer,
      credentials: mockCreds,
    });

    const result = yield* Effect.gen(function* () {
      const state = yield* yield* State;
      yield* state.set({ ...address, value: record });
      const fetched = yield* state.get(address);
      const fqns = yield* state.list(scope);
      const stacks = yield* state.listStacks();
      yield* state.delete(address);
      const afterDelete = yield* state.get(address);
      return { fetched, fqns, stacks, afterDelete };
    }).pipe(Effect.provide(layer));

    expect(result.fetched).toEqual(record);
    expect(result.fqns).toEqual([address.fqn]);
    expect(result.stacks).toEqual([address.stack]);
    expect(result.afterDelete).toBeUndefined();

    const emptyPassphraseExit = yield* State.pipe(
      Effect.asVoid,
      Effect.provide(
        makeTransitionalGcsState({
          bucketName: "test-bucket",
          passphrase: Redacted.make(""),
          httpClient: mockHttp.layer,
          credentials: mockCreds,
        }),
      ),
      Effect.exit,
    );
    expect(Exit.isFailure(emptyPassphraseExit)).toBe(true);
  }).pipe(Effect.scoped, Effect.runPromise));
