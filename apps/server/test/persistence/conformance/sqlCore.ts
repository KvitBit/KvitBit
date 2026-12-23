/**
 * The whole core (`CoreModulesLive`) on `PersistenceLive` over a fresh migrated PGlite, with the
 * fakes `TestCore` uses for every other external port. `runSqlCore` mirrors core's `runCore`
 * (packages/core/test/helpers/run.ts), so the e2e scenarios ported here run unchanged against
 * the SQL store; directory users are seeded into `auth.user` instead of the fake directory.
 */
import { type AddressBookProbeJobs, CoreModulesLive, type NotificationTimers } from "@kvitbit/core";
import {
  AddressBookProbeJobsMemory,
  AlertJobsMemory,
  ApiKeyGeneratorFake,
  BankMailTokensFake,
  BrandingPreviewFake,
  CaptureEmailSender,
  CaptureInvitationDelivery,
  DeliveryJobsMemory,
  DisabledPushSender,
  DisabledWebhookSender,
  DocumentRendererFake,
  FakeCompanyRegistry,
  FakeExportWorkflow,
  FakeRemoteBookLayer,
  FakeReportPdfRenderer,
  FixtureRates,
  IdGeneratorTest,
  ImportSessionJobsMemory,
  InvitationTokensFake,
  MemoryBlobStorage,
  NotificationTimersMemory,
  PushTokenCipherTest,
  RecurringWakeupsMemory,
  SecretBoxTest,
  ShareLinkKeysTest,
  type TestCoreOptions,
  WebhookSecretCipherTest,
  WebhookSecretGeneratorTest,
} from "@kvitbit/core/testing";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { PersistenceLive, PgliteTestDatabase } from "../../../src/persistence";

/** 2026-11-23T09:00:00Z, as core's `TEST_NOW`. */
const TEST_NOW = Date.UTC(2026, 10, 23, 9, 0, 0);

const seedUsers = (users: NonNullable<TestCoreOptions["users"]>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const user of users) {
        yield* sql`insert into auth."user" (id, name, email)
          values (${user.userId}, ${user.name}, ${user.email})`;
      }
    }).pipe(Effect.orDie),
  );

export interface SqlTestCoreOptions extends TestCoreOptions {
  /** Exact-time wake starters in place of the recording twins (e.g. on a memory engine). */
  readonly wakes?: Layer.Layer<AddressBookProbeJobs | NotificationTimers>;
}

/** `TestCore`, with `PersistenceLive` over PGlite in place of the memory store and repos. */
export const SqlTestCore = (options: SqlTestCoreOptions = {}) => {
  const wakes: Layer.Layer<AddressBookProbeJobs | NotificationTimers> =
    options.wakes ?? Layer.mergeAll(NotificationTimersMemory, AddressBookProbeJobsMemory);
  const database = PgliteTestDatabase.pipe(Layer.orDie);
  const persistence = Layer.merge(PersistenceLive, seedUsers(options.users ?? [])).pipe(
    Layer.provideMerge(database),
  );
  const fakes = Layer.mergeAll(
    ApiKeyGeneratorFake,
    CaptureInvitationDelivery.layer,
    InvitationTokensFake,
    BankMailTokensFake(),
    BrandingPreviewFake,
    DocumentRendererFake,
    FakeReportPdfRenderer.layer,
    DeliveryJobsMemory,
    AlertJobsMemory,
    NotificationTimersMemory,
    AddressBookProbeJobsMemory,
    RecurringWakeupsMemory,
    FakeExportWorkflow.layer,
    ImportSessionJobsMemory,
    ShareLinkKeysTest,
    FakeRemoteBookLayer,
    SecretBoxTest,
    DisabledPushSender,
    PushTokenCipherTest,
    DisabledWebhookSender,
    WebhookSecretCipherTest,
    WebhookSecretGeneratorTest,
    // Later layers win: live wake starters replace the recording twins when given.
    wakes,
  );
  const ports = Layer.mergeAll(
    IdGeneratorTest,
    FakeCompanyRegistry.layer(options.registry),
    FixtureRates.layer(options.fixings),
    CaptureEmailSender.layer,
    MemoryBlobStorage.layer,
  );
  return CoreModulesLive.pipe(
    Layer.provideMerge(Layer.mergeAll(persistence, fakes)),
    Layer.provideMerge(ports),
  );
};

export type SqlTestCoreServices = Layer.Success<ReturnType<typeof SqlTestCore>>;

/** Runs a core program against fresh SQL persistence. */
export const runSqlCore = <A, E>({
  effect,
  options = {},
}: {
  readonly effect: Effect.Effect<A, E, SqlTestCoreServices>;
  readonly options?: TestCoreOptions;
}): Promise<Exit.Exit<A, E>> =>
  Effect.andThen(TestClock.setTime(TEST_NOW), effect).pipe(
    Effect.provide(Layer.merge(SqlTestCore(options), TestClock.layer())),
    Effect.runPromiseExit,
  );
