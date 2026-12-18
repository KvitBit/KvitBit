import {
  LocalPersistence,
  type LocalPersistenceService,
  type ScopeStorage,
} from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { createElement } from "react";
// biome-ignore lint/style/noRestrictedImports: Standalone storage benchmark mounts without ThemeProvider.
import { AppRegistry, NativeModules, Text } from "react-native";
import { defaultLayer } from "../src/local/persistence";
import { openNativeDatabase } from "../src/local/sqlite.native";
import { forkMobileEffect, fromMobilePromise } from "../src/runtime/request-intent";
import {
  initialProgress,
  make,
  type Progress,
  ProgressSchema,
  type Workload,
} from "../src/testing/benchmark-workload";
import { readAndroidAppInfo } from "../src/updates/app-info";
import { pressure, probe } from "./probe";
import { seedReceipt, verifyReceipt } from "./receipt";

const version = Number(readAndroidAppInfo().versionCode);
const records = Math.floor(version / 10);
const legacy = version % 10 === 1;
const report = (label: string) =>
  NativeModules["KvitbitAppInfo"].sampleStorage(`${version} ${label}`);
const progressKey = "benchmark-progress";
const progress = Schema.fromJsonString(ProgressSchema);
const save = (value: Progress) =>
  Schema.encodeEffect(progress)(value).pipe(
    Effect.flatMap((data) => fromMobilePromise(() => AsyncStorage.setItem(progressKey, data))),
  );
let stage = "start";
const measure = Effect.fnUntraced(function* <A, E, R>(name: string, work: Effect.Effect<A, E, R>) {
  stage = name;
  const start = performance.now();
  const output = yield* work;
  report(`${name} ms=${(performance.now() - start).toFixed(3)}`);
  return output;
});
const samples = Effect.fnUntraced(function* (
  fixture: Workload,
  storage: ScopeStorage,
  start: Progress,
) {
  let state = start;
  for (let i = 0; i < 20; i++) {
    yield* measure("detail", fixture.pointRead(storage, i));
    yield* measure("list", fixture.listRead(storage, i));
    yield* measure("lookup", fixture.lookupRead(storage));
    state = yield* measure("edit", fixture.feedEdit(storage, state));
    state = yield* measure("enqueue", fixture.enqueue(storage, state));
    state = yield* measure("drain", fixture.drain(storage, state));
    yield* save(state);
  }
  yield* measure("readback", fixture.verify(storage, state));
});

const openStore = legacy
  ? Layer.build(defaultLayer).pipe(Effect.map(Context.get(LocalPersistence)))
  : measure("open", openNativeDatabase()).pipe(Effect.map(({ persistence }) => persistence));

const seed = Effect.fnUntraced(function* (fixture: Workload, persistence: LocalPersistenceService) {
  yield* measure("seed", fixture.seed(persistence));
  yield* measure("receipt", seedReceipt);
  yield* save(initialProgress);
  report("seeded");
});

const resume = Effect.fnUntraced(function* (
  fixture: Workload,
  persistence: LocalPersistenceService,
  raw: string,
) {
  const state = yield* Schema.decodeEffect(progress)(raw);
  const storage = yield* persistence.open(fixture.config.scope);
  yield* measure("cold", fixture.pointRead(storage, 0));
  if (!legacy) yield* measure("receipt", verifyReceipt);
  yield* measure("verify", fixture.verify(storage, state));
  yield* samples(fixture, storage, state);
});

const benchmark = Effect.gen(function* () {
  report("boot");
  const fixture = yield* make({ records, batchSize: records });
  const raw = yield* fromMobilePromise(() => AsyncStorage.getItem(progressKey));
  const persistence = yield* openStore;
  if (raw === null) return yield* seed(fixture, persistence);
  yield* resume(fixture, persistence, raw);
});
const root = () => createElement(Text, null, "Storage benchmark");
AppRegistry.registerComponent("main", () => root);
forkMobileEffect(
  benchmark.pipe(
    Effect.scoped,
    Effect.andThen(
      legacy
        ? Effect.void
        : measure("probe", probe).pipe(
            Effect.tap(({ version: sqlite, plan }) =>
              Effect.sync(() => report(`sqlite=${sqlite} plan=${plan}`)),
            ),
          ),
    ),
    Effect.andThen(
      legacy
        ? Effect.void
        : measure("pressure", pressure).pipe(
            Effect.flatMap((tag) => {
              report(`quota=${tag}`);
              return tag === "StorageQuota" ? Effect.void : Effect.fail("quota");
            }),
          ),
    ),
    Effect.matchCause({
      onFailure: () => report(`failed stage=${stage}`),
      onSuccess: () => report("done"),
    }),
  ),
);
