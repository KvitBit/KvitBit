import type { LocalPersistenceService, ScopeStorage } from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createElement } from "react";
// biome-ignore lint/style/noRestrictedImports: Standalone storage benchmark mounts without ThemeProvider.
import { AppRegistry, NativeModules, Text } from "react-native";
import { openNativeDatabase } from "../src/local/sqlite.native";
import type { CaptureBinding } from "../src/platform/capture/capture-binding";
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

const seed = Effect.fnUntraced(function* (
  fixture: Workload,
  persistence: LocalPersistenceService,
  capture: CaptureBinding,
) {
  yield* measure("seed", fixture.seed(persistence));
  yield* measure("receipt", seedReceipt(capture));
  yield* save(initialProgress);
  report("seeded");
});

const resume = Effect.fnUntraced(function* (
  fixture: Workload,
  persistence: LocalPersistenceService,
  capture: CaptureBinding,
  raw: string,
) {
  const state = yield* Schema.decodeEffect(progress)(raw);
  const storage = yield* persistence.open(fixture.config.scope);
  yield* measure("cold", fixture.pointRead(storage, 0));
  yield* measure("receipt", verifyReceipt(capture));
  yield* measure("verify", fixture.verify(storage, state));
  yield* samples(fixture, storage, state);
});

const benchmark = Effect.gen(function* () {
  report("boot");
  const fixture = yield* make({ records, batchSize: records });
  const raw = yield* fromMobilePromise(() => AsyncStorage.getItem(progressKey));
  const { persistence, capture } = yield* measure("open", openNativeDatabase());
  if (raw === null) return yield* seed(fixture, persistence, capture);
  yield* resume(fixture, persistence, capture, raw);
});
const root = () => createElement(Text, null, "Storage benchmark");
AppRegistry.registerComponent("main", () => root);
forkMobileEffect(
  benchmark.pipe(
    Effect.scoped,
    Effect.andThen(
      measure("probe", probe).pipe(
        Effect.tap(({ version: sqlite, plan }) =>
          Effect.sync(() => report(`sqlite=${sqlite} plan=${plan}`)),
        ),
      ),
    ),
    Effect.andThen(
      measure("pressure", pressure).pipe(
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
