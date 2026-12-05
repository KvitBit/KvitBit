import { expect, test } from "bun:test";
import * as Neon from "@alchemy.run/neon";
import * as Provider from "alchemy/Provider";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { stateCodec } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { deriveNeonRuntimeUrl } from "../src/resources/adoption";
import { NeonProductionProvider, productionNeonProvider } from "../src/resources/neon";

const fixtureOrigin = {
  host: "db.example.test",
  port: 5432,
  user: "fixture",
  password: Redacted.make("fixture-password"),
  database: "fixture",
  scheme: "postgresql",
} satisfies Neon.PostgresOrigin;

const uri = "postgresql://fixture:fixture-password@db.example.test/fixture";
const fixtureProject = {
  projectId: "hidden-hall-00717862",
  projectName: "invoicarr",
  region: "aws-eu-central-1",
  pgVersion: 17,
  defaultBranchId: "br-lingering-poetry-bht3oywo",
  defaultBranchName: "main",
  databaseName: "fixture",
  roleName: "fixture",
  connectionUri: uri,
  pooledConnectionUri: uri,
  origin: fixtureOrigin,
  pooledOrigin: fixtureOrigin,
  historyRetentionSeconds: 86400,
  enableLogicalReplication: false,
  migrationsDir: undefined,
  migrationsTable: undefined,
  migrationsHashes: {},
  importHashes: {},
} satisfies Neon.Project["Attributes"];

const readNeonState = (project: Neon.Project["Attributes"] | undefined) =>
  Effect.gen(function* () {
    const provider = yield* productionNeonProvider;
    const codec = yield* stateCodec;
    const state = yield* provider.read?.({
      id: "KvitbitNeon",
      fqn: "KvitbitNeon",
      instanceId: "fixture",
      olds: { projectId: fixtureProject.projectId, databaseName: "fixture", ownerRole: "fixture" },
      output: undefined,
    }) ?? Effect.die("Missing Neon read");
    const scope = { stack: "Kvitbit", stage: "prod" };
    const sealed = yield* codec.encode(scope, state);
    const decoded = yield* codec.decode<typeof state>(scope, sealed, "test Neon state");
    return { sealed, decoded };
  }).pipe(
    Effect.provide(
      Layer.merge(
        NeonProductionProvider.pipe(
          Layer.provide(
            Provider.succeed(Neon.Project, {
              lookup: () => Effect.succeed(project),
              reconcile: () => Effect.die("Unexpected Neon reconcile"),
              delete: () => Effect.die("Unexpected Neon delete"),
            }),
          ),
        ),
        passphraseEncryption({ passphrase: Redacted.make("test-state-passphrase") }),
      ),
    ),
  );

test("production Neon state seals connection URIs and omits the native origin attributes", async () => {
  const { sealed, decoded } = await Effect.runPromise(readNeonState(fixtureProject));
  expect(sealed).not.toContain("fixture-password");
  expect(sealed).not.toContain("postgresql://");
  expect(decoded?.projectId).toBe(fixtureProject.projectId);
  expect(decoded).not.toHaveProperty("origin");
  expect(decoded?.connectionUri.pipe(Redacted.value)).toBe(uri);
  expect(decoded?.pooledConnectionUri.pipe(Redacted.value)).toBe(uri);
});

test("production Neon adoption fails if the project is missing or has the wrong identity", async () => {
  await expect(readNeonState(undefined).pipe(Effect.runPromise)).rejects.toThrow(
    "Expected Neon project",
  );
  await expect(
    readNeonState({ ...fixtureProject, projectId: "wrong-project" }).pipe(Effect.runPromise),
  ).rejects.toThrow("Expected Neon project");
  await expect(
    readNeonState({ ...fixtureProject, databaseName: "unrelated" }).pipe(Effect.runPromise),
  ).rejects.toThrow("Expected Neon project");
  await expect(
    readNeonState({ ...fixtureProject, roleName: "unrelated" }).pipe(Effect.runPromise),
  ).rejects.toThrow("Expected Neon project");
});

test("uses Neon endpoint settings without copying the owner login into runtime credentials", async () => {
  const owner = Redacted.make("postgres://owner:owner-token@db.example.test/app?sslmode=require");
  const runtime = Redacted.make("postgres://runtime:runtime-token@old.example.test/app");
  const result = await deriveNeonRuntimeUrl({ owner, runtime }).pipe(Effect.runPromise);
  expect(result.pipe(Redacted.value)).toBe(
    "postgres://runtime:runtime-token@db.example.test/app?sslmode=require",
  );
  await expect(
    deriveNeonRuntimeUrl({ owner, runtime: owner }).pipe(Effect.runPromise),
  ).rejects.toThrow("separate login");
});
