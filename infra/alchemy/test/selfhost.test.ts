import { describe, expect, test } from "bun:test";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { parseDeployWorkflow, parseNightlyWorkflow } from "./deploy-workflow";
import { runCommand, runSerial, systemPath } from "./process-fixture";

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Fn.flow(encodeJsonValue, Result.getOrThrow);

const environmentLibMkoptionPattern = /environment\s*=\s*lib\.mkOption\s*\{[\s\S]*?\n\s*\};/;
const blobdriverLibMkoptionPattern = /blobDriver\s*=\s*lib\.mkOption\s*\{[\s\S]*?\n\s*\};/;
const botprotectionmodeLibMkoptionPattern =
  /botProtectionMode\s*=\s*lib\.mkOption\s*\{[\s\S]*?\n\s*\};/;
const systemdServicesKvitbitPattern =
  /systemd\.services\.kvitbit\s*=\s*\{[\s\S]*?serviceConfig\s*=/;
const environmentPattern = /environment\s*=\s*\{([\s\S]*?)\}/;
const defaultPattern = /default\s*=\s*([^;]+);/;
const expressionPattern = /^\$\{\{ (.*) \}\}$/;
const literalPattern = /^'([^']*)'$/;
const referencePattern = /^(vars|inputs|env|secrets)\.(\w+)$/;

const fs = await FileSystem.FileSystem.pipe(Effect.provide(BunFileSystem.layer), Effect.runPromise);
const { join, resolve } = Path.Path.pipe(Effect.provide(Path.layer), Effect.runSync);
const repoRoot = resolve(import.meta.dir, "../../..");
const entrypointPath = join(repoRoot, "docker/entrypoint.sh");
const syntheticPassword = "synthetic";
const postgresDsn = (user: string) => (target: string) =>
  `postgres://${user}:${syntheticPassword}@${target}`;
const appDsn = postgresDsn("app");
const ownerDsn = postgresDsn("owner");
const onBundledDatabase = (query: string) => appDsn(`postgres:5432/kvitbit?${query}`);
const postgres17Version = /^17[0-9]{4}$/;
const ownershipDenied = /must be owner|permission denied/;
const shellReference = (text: string) => `\${${text}}`;

const runEntrypoint = (args: ReadonlyArray<string>, env: Record<string, string>) =>
  runCommand({ command: ["sh", entrypointPath, ...args], env: { PATH: systemPath, ...env } });

const environment = Schema.Record(Schema.String, Schema.String);
const dependsOn = Schema.Record(Schema.String, Schema.Struct({ condition: Schema.String }));
const Compose = Schema.Struct({
  services: Schema.Struct({
    postgres: Schema.Struct({ volumes: Schema.Array(Schema.String), environment }),
    migrate: Schema.Struct({ environment }),
    "reconcile-roles": Schema.Struct({
      depends_on: dependsOn,
      volumes: Schema.Array(Schema.String),
      environment,
    }),
    kvitbit: Schema.Struct({ depends_on: dependsOn, environment }),
  }),
});
const decodeCompose = Schema.decodeUnknownEffect(Compose);

const literalInterpolation = (expression: string): string => `\${${expression}}`;

describe("docker/entrypoint.sh dispatch contract (#878, #908, #913)", () => {
  test("exits 69 with clear stderr message when apps/server is absent", async () => {
    const sandbox = await Effect.runPromise(
      fs.makeTempDirectory({ prefix: "kvitbit-ep-missing-" }),
    );
    try {
      const serverRes = await runEntrypoint(["server"], { KVITBIT_APP_ROOT: sandbox });
      expect(serverRes.exitCode).toBe(69);
      expect(serverRes.stderr).toContain("apps/server/src/main.ts");

      const workerRes = await runEntrypoint(["worker"], { KVITBIT_APP_ROOT: sandbox });
      expect(workerRes.exitCode).toBe(69);
      expect(workerRes.stderr).toContain("apps/server/src/worker.ts");
    } finally {
      await Effect.runPromise(fs.remove(sandbox, { recursive: true, force: true }));
    }
  });

  test("dispatches server, worker, and migrate to bun with expected entrypoints", async () => {
    const sandbox = await Effect.runPromise(fs.makeTempDirectory({ prefix: "kvitbit-ep-ok-" }));
    try {
      const serverDir = join(sandbox, "apps/server/src");
      await Effect.runPromise(fs.makeDirectory(serverDir, { recursive: true }));
      await Effect.runPromise(fs.writeFileString(join(serverDir, "main.ts"), "// main\n"));
      await Effect.runPromise(fs.writeFileString(join(serverDir, "worker.ts"), "// worker\n"));
      await Effect.runPromise(fs.writeFileString(join(serverDir, "migrate.ts"), "// migrate\n"));

      const fakeBun = join(sandbox, "fake-bun.sh");
      await Effect.runPromise(fs.writeFileString(fakeBun, '#!/bin/sh\necho "FAKE_BUN:$*"\n'));
      await Effect.runPromise(fs.chmod(fakeBun, 0o755));

      const serverRes = await runEntrypoint(["server"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
      });
      expect(serverRes.exitCode).toBe(0);
      expect(Str.trim(serverRes.stdout)).toBe(`FAKE_BUN:${join(serverDir, "main.ts")}`);

      const workerRes = await runEntrypoint(["worker"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
      });
      expect(workerRes.exitCode).toBe(0);
      expect(Str.trim(workerRes.stdout)).toBe(`FAKE_BUN:${join(serverDir, "worker.ts")}`);

      const migrateNoDb = await runEntrypoint(["migrate"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
      });
      expect(migrateNoDb.exitCode).toBe(64);

      const migrateRuntimeOnly = await runEntrypoint(["migrate"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
        DATABASE_URL: "postgres://app:pw@external.invalid:5432/kvitbit",
      });
      expect(migrateRuntimeOnly.exitCode).toBe(64);
      expect(migrateRuntimeOnly.stderr).toContain("direct owner connection");

      const migrateOk = await runEntrypoint(["migrate"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
        DATABASE_URL_UNPOOLED: `postgres://user:${syntheticPassword}@localhost:5432/kvitbit`,
      });
      expect(migrateOk.exitCode).toBe(0);
      expect(Str.trim(migrateOk.stdout)).toBe(`FAKE_BUN:${join(serverDir, "migrate.ts")}`);

      // External DATABASE_URL with missing DATABASE_URL_UNPOOLED must fail fast instead of
      // silently falling back to bundled postgres.
      const migrateExternalMissingUnpooled = await runEntrypoint(["migrate"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
        KVITBIT_RUNTIME_DATABASE_URL: "postgres://app:pw@external.invalid:5432/kvitbit",
        KVITBIT_BUNDLED_MIGRATION_URL: `postgres://kvitbit:${syntheticPassword}@postgres:5432/kvitbit`,
      });
      expect(migrateExternalMissingUnpooled.exitCode).toBe(64);
      expect(migrateExternalMissingUnpooled.stderr).toContain("external database");

      // Bundled postgres fallback succeeds when runtime URL is unset
      const migrateBundled = await runEntrypoint(["migrate"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
        KVITBIT_BUNDLED_MIGRATION_URL: `postgres://kvitbit:${syntheticPassword}@postgres:5432/kvitbit`,
      });
      expect(migrateBundled.exitCode).toBe(0);
      expect(Str.trim(migrateBundled.stdout)).toBe(`FAKE_BUN:${join(serverDir, "migrate.ts")}`);
    } finally {
      await Effect.runPromise(fs.remove(sandbox, { recursive: true, force: true }));
    }
  });

  test("healthcheck verifies GET 127.0.0.1:$PORT/healthz and exec fallback runs arbitrary commands", async () => {
    let status = 200;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/healthz") {
          return new Response(status === 200 ? "ok" : "unhealthy", { status });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const ok = await runEntrypoint(["healthcheck"], {
        PORT: String(server.port),
        KVITBIT_BUN_BIN: process.execPath,
      });
      expect(ok.exitCode).toBe(0);

      status = 503;
      const fail = await runEntrypoint(["healthcheck"], {
        PORT: String(server.port),
        KVITBIT_BUN_BIN: process.execPath,
      });
      expect(fail.exitCode).not.toBe(0);
    } finally {
      server.stop(true);
    }

    const arbitrary = await runEntrypoint(["echo", "kvitbit-ok"], {});
    expect(arbitrary.exitCode).toBe(0);
    expect(Str.trim(arbitrary.stdout)).toBe("kvitbit-ok");
  });

  test("migrate and reconcile require the bundled host, port, and database before using owner credentials", async () => {
    const sandbox = await Effect.runPromise(
      fs.makeTempDirectory({ prefix: "kvitbit-ep-migrate-" }),
    );
    try {
      const serverDir = join(sandbox, "apps/server/src");
      await Effect.runPromise(fs.makeDirectory(serverDir, { recursive: true }));
      await Effect.runPromise(fs.writeFileString(join(serverDir, "migrate.ts"), "// migrate\n"));
      const fakeBun = join(sandbox, "fake-bun.sh");
      await Effect.runPromise(
        fs.writeFileString(fakeBun, '#!/bin/sh\nprintf "%s\\n" "$DATABASE_URL_UNPOOLED"\n'),
      );
      await Effect.runPromise(fs.chmod(fakeBun, 0o755));

      const bundledUrl = ownerDsn("postgres:5432/kvitbit");
      const ownerUrl = ownerDsn("postgres:5432/other");
      const migrate = (url: string, owner?: string) => {
        const env = {
          KVITBIT_APP_ROOT: sandbox,
          KVITBIT_BUN_BIN: fakeBun,
          KVITBIT_RUNTIME_DATABASE_URL: url,
          KVITBIT_BUNDLED_DATABASE_NAME: "kvitbit",
          KVITBIT_BUNDLED_MIGRATION_URL: bundledUrl,
        };
        return runEntrypoint(
          ["migrate"],
          owner === undefined ? env : { ...env, DATABASE_MIGRATION_URL: owner },
        );
      };

      const escapedCredentials = "app:p%40ss";
      const escapedDatabase = "kvit%62it";
      const unescapedTarget = "postgres:5432";
      const otherHost = "away.invalid";
      const same = await migrate(
        `postgresql://${escapedCredentials}@Postgres/${escapedDatabase}?sslmode=disable`,
      );
      expect(same.exitCode).toBe(0);
      expect(Str.trim(same.stdout)).toBe(bundledUrl);

      await runSerial([
        appDsn("postgres:5432/other"),
        appDsn("postgres:5433/kvitbit"),
        appDsn(`away.invalid:5432/kvitbit?application_name=@${unescapedTarget}`),
        onBundledDatabase("%68ost=away.invalid"),
        onBundledDatabase("port=5433"),
        onBundledDatabase(`host=${otherHost}&host=postgres`),
        onBundledDatabase("dbname=other"),
      ])(async (url) => {
        const rejected = await migrate(url);
        expect(rejected.exitCode).toBe(64);
        expect(rejected.stdout).toBe("");
        expect(rejected.stderr).not.toContain("synthetic");
      });

      const explicit = await migrate(appDsn("postgres:5432/other"), ownerUrl);
      expect(explicit.exitCode).toBe(0);
      expect(Str.trim(explicit.stdout)).toBe(ownerUrl);

      const invalidFallback = await runEntrypoint(["migrate"], {
        KVITBIT_APP_ROOT: sandbox,
        KVITBIT_BUN_BIN: fakeBun,
        KVITBIT_BUNDLED_DATABASE_NAME: "kvitbit",
        KVITBIT_BUNDLED_MIGRATION_URL: ownerUrl,
      });
      expect(invalidFallback.exitCode).toBe(64);
      expect(invalidFallback.stdout).toBe("");

      const runtimeUrl = appDsn("postgres:5432/second_db");
      const fakePsql = join(sandbox, "psql");
      await Effect.runPromise(
        fs.writeFileString(fakePsql, '#!/bin/sh\nprintf "%s\\n" "unexpected owner access"\n'),
      );
      await Effect.runPromise(fs.chmod(fakePsql, 0o755));
      await runSerial([{ DATABASE_URL: runtimeUrl }, { KVITBIT_RUNTIME_DATABASE_URL: runtimeUrl }])(
        async (runtime) => {
          const wrongDatabase = await runEntrypoint(["migrate"], {
            KVITBIT_APP_ROOT: sandbox,
            KVITBIT_BUN_BIN: fakeBun,
            KVITBIT_BUNDLED_DATABASE_NAME: "first_db",
            KVITBIT_BUNDLED_MIGRATION_URL: ownerDsn("postgres:5432/first_db"),
            ...runtime,
          });
          expect(wrongDatabase.exitCode).toBe(64);
          expect(wrongDatabase.stdout).toBe("");

          const roleResult = await runCommand({
            command: ["sh", join(repoRoot, "docker/reconcile-app-role.sh")],
            env: {
              PATH: `${sandbox}:${systemPath}`,
              PGHOST: "postgres",
              PGPORT: "5432",
              POSTGRES_DB: "first_db",
              ...runtime,
            },
          });
          expect(roleResult.exitCode).toBe(64);
          expect(roleResult.stdout).toBe("");
          expect(roleResult.stderr).toContain("different database");
        },
      );
    } finally {
      await Effect.runPromise(fs.remove(sandbox, { recursive: true, force: true }));
    }
  });
});

describe("Self-hosting and CI deploy artifacts", () => {
  test("Dockerfile includes static assets, Bun 1.4.2 multi-stage build, Chromium, non-root uid 10001, and tini entrypoint", async () => {
    const dockerfile = await Effect.runPromise(fs.readFileString(join(repoRoot, "Dockerfile")));
    const dockerignore = await Effect.runPromise(
      fs.readFileString(join(repoRoot, ".dockerignore")),
    );

    // Static assets (assets/brand) must be in Docker build context and copied before web/mobile builds
    const ignoredLines = Arr.filter(
      Arr.map(Str.split("\n")(dockerignore), (line) => Str.trim(line)),
      (line) => line.length > 0 && !Str.startsWith("#")(line),
    );
    expect(ignoredLines).not.toContain("assets");
    expect(ignoredLines).not.toContain("assets/brand");
    expect(dockerfile).toContain("COPY assets ./assets");
    expect(
      Option.getOrElse(Str.indexOf("COPY assets ./assets")(dockerfile), () => -1),
    ).toBeLessThan(
      Option.getOrElse(
        Str.indexOf(
          "bunx --no-install turbo run build --filter=@kvitbit/web --filter=@kvitbit/mobile",
        )(dockerfile),
        () => -1,
      ),
    );
    expect(dockerfile).toContain("--mount=type=secret,id=turbo_token,required=false");

    expect(dockerfile).toContain("ARG BUN_VERSION=1.4.2");
    expect(dockerfile).toContain("AS builder");
    expect(dockerfile).toContain("AS prod-deps");
    expect(dockerfile).toContain("AS runtime");
    expect(dockerfile).toContain("bun install --frozen-lockfile --production");
    expect(dockerfile).toContain("chromium");
    expect(dockerfile).toContain("USER 10001:10001");
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/kvitbit"]');
    expect(dockerfile).toContain("KVITBIT_CHROMIUM_PATH=/usr/bin/chromium");
    expect(dockerfile).toContain("KVITBIT_WEB_DIR=/app/public/web");
    expect(dockerfile).toContain("KVITBIT_PWA_DIR=/app/public/app");
    expect(dockerfile).toContain("KVITBIT_RUNNER_MODE=single");
  });

  test("docker-compose.yml separates migration owner credentials from DML-only app role, reconciles roles post-migration, and preserves DATABASE_URL_UNPOOLED (S5)", async () => {
    const compose = await Effect.runPromise(
      fs.readFileString(join(repoRoot, "docker-compose.yml")),
    );
    const initScriptPath = join(repoRoot, "docker/postgres-init/01-create-app-role.sh");
    const reconcileScriptPath = join(repoRoot, "docker/reconcile-app-role.sh");
    const targetScriptPath = join(repoRoot, "docker/database-target.sh");
    expect(await Effect.runPromise(fs.exists(initScriptPath))).toBe(true);
    expect(await Effect.runPromise(fs.exists(reconcileScriptPath))).toBe(true);

    await runSerial([initScriptPath, reconcileScriptPath, targetScriptPath])(async (scriptPath) => {
      const syntax = await runCommand({ command: ["sh", "-n", scriptPath] });
      expect(syntax.exitCode).toBe(0);
    });

    const parsed = decodeCompose(Bun.YAML.parse(compose)).pipe(Effect.runSync);
    expect(parsed.services.postgres.volumes).toContain(
      "./docker/postgres-init:/docker-entrypoint-initdb.d:ro",
    );
    expect(parsed.services.postgres.volumes).toContain(
      "./docker/reconcile-app-role.sh:/usr/local/bin/reconcile-app-role.sh:ro",
    );
    expect(parsed.services.migrate.environment["DATABASE_URL_UNPOOLED"]).toContain(
      "DATABASE_URL_UNPOOLED",
    );
    expect(parsed.services.migrate.environment["KVITBIT_BUNDLED_MIGRATION_URL"]).toContain(
      "POSTGRES_USER",
    );
    expect(parsed.services["reconcile-roles"].depends_on["migrate"]?.condition).toBe(
      "service_completed_successfully",
    );
    expect(parsed.services["reconcile-roles"].volumes).toContain(
      "./docker/reconcile-app-role.sh:/usr/local/bin/reconcile-app-role.sh:ro",
    );
    expect(parsed.services["reconcile-roles"].volumes).toContain(
      "./docker/database-target.sh:/usr/local/bin/database-target.sh:ro",
    );
    expect(parsed.services.kvitbit.depends_on["reconcile-roles"]?.condition).toBe(
      "service_completed_successfully",
    );
    expect(parsed.services.kvitbit.environment["DATABASE_URL"]).toContain("POSTGRES_APP_USER");
    expect(parsed.services.kvitbit.environment["DATABASE_URL_UNPOOLED"]).toBeUndefined();
    // Preserve production fail-fast behavior on upgrade (never silently downgrade to development/capture).
    expect(parsed.services.kvitbit.environment["NODE_ENV"]).toBe("production");
    expect(parsed.services.kvitbit.environment["KVITBIT_ENV"]).toBe(
      literalInterpolation("KVITBIT_ENV:-"),
    );
    expect(parsed.services.kvitbit.environment["KVITBIT_ENV"]).not.toContain("development");
    expect(parsed.services.kvitbit.environment["KVITBIT_BOT_PROTECTION_MODE"]).toBe(
      literalInterpolation("KVITBIT_BOT_PROTECTION_MODE:-"),
    );
    expect(parsed.services.kvitbit.environment["ALTCHA_HMAC_KEY"]).toBe(
      literalInterpolation("ALTCHA_HMAC_KEY:-"),
    );
    expect(compose).toContain("postgres:17-alpine");
    expect(compose).toContain('command: ["migrate"]');
    expect(compose).toContain("condition: service_completed_successfully");
    expect(compose).toContain("KVITBIT_RUNNER_MODE: single");
  });

  const makePostgresRoleSandbox = (container: string) => {
    const owner = "kvitbit";
    const ownerPassword = "synthetic-pg-owner";
    const passwordMarker = "synthetic-runtime-password-sentinel";
    const password = `${passwordMarker}-'quoted`;
    const fresh = "kvitbit_fresh";
    const existing = "kvitbit_existing";
    const migration = join(repoRoot, "packages/db/drizzle/20261123175822_init/migration.sql");
    const runDocker = (args: ReadonlyArray<string>) => runCommand({ command: ["docker", ...args] });
    const exec = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
      runDocker([
        "exec",
        ...Arr.flatMap(Record.toEntries(env), ([key, value]) => ["--env", `${key}=${value}`]),
        container,
        ...args,
      ]);
    const psql = (db: string, args: ReadonlyArray<string>, user = owner) =>
      exec(
        [
          "psql",
          "-XqAt",
          "-v",
          "ON_ERROR_STOP=1",
          "-h",
          "127.0.0.1",
          "-U",
          user,
          "-d",
          db,
          ...args,
        ],
        { PGPASSWORD: user === owner ? ownerPassword : password },
      );
    const sql = (db: string, statement: string, user?: string) => psql(db, ["-c", statement], user);
    const assertOk = (result: Awaited<ReturnType<typeof runDocker>>) => {
      if (result.exitCode !== 0)
        throw new Error(Str.replaceAll(password, "[redacted]")(result.stderr));
      return Str.trim(result.stdout);
    };
    const redactedOutput = (result: Awaited<ReturnType<typeof runDocker>>) =>
      !(Str.includes(passwordMarker)(result.stdout) || Str.includes(passwordMarker)(result.stderr));

    const start = async () => {
      assertOk(
        await runDocker([
          "run",
          "--detach",
          "--rm",
          "--name",
          container,
          "--env",
          `POSTGRES_USER=${owner}`,
          "--env",
          `POSTGRES_PASSWORD=${ownerPassword}`,
          "--env",
          `POSTGRES_DB=${fresh}`,
          "--env",
          `POSTGRES_APP_PASSWORD=${password}`,
          "--mount",
          `type=bind,src=${join(repoRoot, "docker/postgres-init")},dst=/docker-entrypoint-initdb.d,readonly`,
          "--mount",
          `type=bind,src=${join(repoRoot, "docker/reconcile-app-role.sh")},dst=/usr/local/bin/reconcile-app-role.sh,readonly`,
          "--mount",
          `type=bind,src=${join(repoRoot, "docker/database-target.sh")},dst=/usr/local/bin/database-target.sh,readonly`,
          "--mount",
          `type=bind,src=${migration},dst=/migration.sql,readonly`,
          "postgres:17-alpine",
        ]),
      );

      const probeVersion = async (attempts: number): Promise<string> => {
        const probe = await sql(fresh, "SHOW server_version_num");
        if (probe.exitCode === 0) return Str.trim(probe.stdout);
        if (attempts === 1) return "";
        await Bun.sleep(100);
        return probeVersion(attempts - 1);
      };
      const version = await probeVersion(50);
      if (version === "")
        throw new Error(
          Str.replaceAll(password, "[redacted]")((await runDocker(["logs", container])).stderr),
        );
      if (!postgres17Version.test(version))
        throw new Error(`Expected PostgreSQL 17, got ${version}`);
      const runtime = assertOk(await sql(fresh, "SELECT current_user", "kvitbit_app"));
      if (runtime !== "kvitbit_app") throw new Error(`Expected the runtime role, got ${runtime}`);
    };
    const init = "/docker-entrypoint-initdb.d/01-create-app-role.sh";
    const reconcile = "/usr/local/bin/reconcile-app-role.sh";
    const roleScript = (
      script: string,
      db: string,
      role: string,
      env: Record<string, string> = {},
    ) =>
      exec(["sh", script], {
        PGHOST: "127.0.0.1",
        PGPORT: "5432",
        PGPASSWORD: ownerPassword,
        POSTGRES_DB: db,
        POSTGRES_APP_USER: role,
        POSTGRES_APP_PASSWORD: password,
        ...env,
      });
    return {
      start,
      stop: () => runDocker(["rm", "-f", container]),
      logs: () => runDocker(["logs", container]),
      init,
      reconcile,
      roleScript,
      fresh,
      existing,
      owner,
      psql,
      sql,
      assertOk,
      redactedOutput,
    };
  };

  const withPostgresRoleSandbox = async (
    run: (fixture: ReturnType<typeof makePostgresRoleSandbox>) => Promise<void>,
  ) => {
    const fixture = makePostgresRoleSandbox(`kvitbit-pg-roles-${SecureRandom.uuidV4Unsafe()}`);
    try {
      await fixture.start();
      await run(fixture);
    } finally {
      await fixture.stop();
    }
  };

  test("PostgreSQL 17 init and reconcile keep runtime passwords out of stdout and stderr", async () => {
    await withPostgresRoleSandbox(
      async ({ init, reconcile, fresh, roleScript, logs, sql, assertOk, redactedOutput }) => {
        expect(redactedOutput(await logs())).toBe(true);
        assertOk(await sql(fresh, "CREATE ROLE elevated_privacy SUPERUSER"));
        await runSerial([init, reconcile])(async (script) => {
          const ok = await roleScript(script, fresh, "kvitbit_app");
          expect(redactedOutput(ok)).toBe(true);
          assertOk(ok);

          const rejected = await roleScript(script, fresh, "elevated_privacy");
          expect(redactedOutput(rejected)).toBe(true);
          expect(rejected.exitCode).not.toBe(0);
          expect(rejected.stderr).toContain("Refusing elevated runtime role");
        });
      },
    );
  }, 45_000);

  test("PostgreSQL 17 rejects runtime ownership of existing application tables", async () => {
    await withPostgresRoleSandbox(async ({ init, reconcile, fresh, roleScript, sql, assertOk }) => {
      assertOk(
        await sql(
          fresh,
          `
          CREATE ROLE legacy_app;
          CREATE ROLE legacy_member;
          CREATE ROLE legacy_inherit_member;
          CREATE ROLE legacy_set_inherit_bridge;
          CREATE ROLE legacy_set_inherit_member;
          CREATE ROLE legacy_admin_member;
          CREATE ROLE legacy_inherit_admin_bridge;
          CREATE ROLE legacy_inherit_admin_member;
          CREATE ROLE legacy_table_owner;
          CREATE TABLE public.legacy_table (id integer);
          ALTER TABLE public.legacy_table OWNER TO legacy_app;
          CREATE SCHEMA auth;
          CREATE TABLE auth.legacy_table (id integer);
          ALTER TABLE auth.legacy_table OWNER TO legacy_table_owner;
          GRANT legacy_table_owner TO legacy_member WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
          GRANT legacy_table_owner TO legacy_inherit_member WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
          GRANT legacy_table_owner TO legacy_set_inherit_bridge WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
          GRANT legacy_set_inherit_bridge TO legacy_set_inherit_member WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
          GRANT legacy_table_owner TO legacy_admin_member WITH INHERIT FALSE, SET FALSE, ADMIN TRUE;
          GRANT legacy_table_owner TO legacy_inherit_admin_bridge WITH INHERIT FALSE, SET FALSE, ADMIN TRUE;
          GRANT legacy_inherit_admin_bridge TO legacy_inherit_admin_member WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
        `,
        ),
      );

      await runSerial([
        "legacy_app",
        "legacy_member",
        "legacy_inherit_member",
        "legacy_set_inherit_member",
        "legacy_admin_member",
        "legacy_inherit_admin_member",
      ])(async (role) => {
        expect(
          assertOk(
            await sql(
              fresh,
              `
              SELECT has_database_privilege('${role}', current_database(), 'CREATE'),
                     has_schema_privilege('${role}', 'public', 'CREATE'),
                     has_schema_privilege('${role}', 'auth', 'CREATE')
            `,
            ),
          ),
        ).toBe("f|f|f");
        await runSerial([init, reconcile])(async (script) => {
          const result = await roleScript(script, fresh, role);
          expect(result.exitCode).not.toBe(0);
          expect(result.stderr).toContain("owns database object");
        });
        expect(
          assertOk(await sql(fresh, `SELECT rolcanlogin FROM pg_roles WHERE rolname = '${role}'`)),
        ).toBe("f");
      });
    });
  }, 45_000);

  test("PostgreSQL 17 allows inactive table-owner membership while keeping runtime DDL blocked", async () => {
    await withPostgresRoleSandbox(async ({ init, reconcile, fresh, roleScript, sql, assertOk }) => {
      assertOk(
        await sql(
          fresh,
          `
          CREATE ROLE relation_owner;
          CREATE ROLE report_reader;
          CREATE TABLE public.owned_records (id integer);
          ALTER TABLE public.owned_records OWNER TO relation_owner;
          GRANT relation_owner TO report_reader WITH INHERIT FALSE, SET FALSE, ADMIN FALSE;
        `,
        ),
      );

      expect(
        assertOk(
          await sql(
            fresh,
            `
            SELECT pg_has_role('report_reader', 'relation_owner', 'MEMBER'),
                   pg_has_role('report_reader', 'relation_owner', 'USAGE'),
                   pg_has_role('report_reader', 'relation_owner', 'SET')
          `,
          ),
        ),
      ).toBe("t|f|f");

      await runSerial([init, reconcile])(async (script) => {
        assertOk(await roleScript(script, fresh, "report_reader"));
      });

      expect(
        assertOk(
          await sql(
            fresh,
            "INSERT INTO public.owned_records (id) VALUES (1); SELECT count(*) FROM public.owned_records;",
            "report_reader",
          ),
        ),
      ).toBe("1");

      await runSerial([
        "ALTER TABLE public.owned_records ADD COLUMN extra integer",
        "DROP TABLE public.owned_records",
        "SET ROLE relation_owner",
        "GRANT relation_owner TO report_reader WITH SET TRUE",
      ])(async (ddl) => {
        const denied = await sql(fresh, ddl, "report_reader");
        expect(denied.exitCode).not.toBe(0);
        expect(denied.stderr).toMatch(ownershipDenied);
      });
    });
  }, 45_000);

  test("PostgreSQL 17 revokes database CREATE and enforces DML-only runtime roles", async () => {
    await withPostgresRoleSandbox(
      async ({ init, reconcile, fresh, existing, owner, roleScript, psql, sql, assertOk }) => {
        const runtimeUrl = `postgres://kvitbit_app:synthetic@127.0.0.1/${fresh}`;
        assertOk(await psql(fresh, ["-f", "/migration.sql"]));
        assertOk(
          await roleScript(reconcile, fresh, "kvitbit_app", {
            KVITBIT_RUNTIME_DATABASE_URL: runtimeUrl,
          }),
        );
        expect(
          assertOk(
            await sql(
              fresh,
              `
        INSERT INTO auth."user" (id, name, email, email_verified, created_at, updated_at)
        VALUES ('u1', 'Ada', 'ada@example.com', true, now(), now());
        INSERT INTO auth.account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('a1', 'acc1', 'credential', 'u1', now(), now());
        SELECT count(*) FROM auth.account;
        SELECT count(*) FROM public.workspaces;
      `,
              "kvitbit_app",
            ),
          ),
        ).toBe("1\n0");
        await runSerial([
          "CREATE SCHEMA should_fail",
          "CREATE TABLE public.should_fail (id int)",
          "CREATE TABLE auth.should_fail (id int)",
          "DROP TABLE auth.account",
        ])(async (ddl) => {
          expect((await sql(fresh, ddl, "kvitbit_app")).stderr).toMatch(ownershipDenied);
        });

        assertOk(await sql(fresh, `CREATE DATABASE ${existing}`));
        assertOk(await psql(existing, ["-f", "/migration.sql"]));
        assertOk(await roleScript(reconcile, existing, "new_app"));
        expect(assertOk(await sql(existing, "SELECT count(*) FROM auth.account", "new_app"))).toBe(
          "0",
        );

        const wrongDbUrl = { KVITBIT_RUNTIME_DATABASE_URL: `${runtimeUrl}_other` };
        const wrongDb = await roleScript(reconcile, fresh, "unselected_app", wrongDbUrl);
        expect(wrongDb.exitCode).toBe(64);
        expect(wrongDb.stderr).toContain("different database");
        assertOk(
          await roleScript(reconcile, fresh, "unselected_app", {
            ...wrongDbUrl,
            DATABASE_URL_UNPOOLED: ownerDsn("127.0.0.1/kvitbit_fresh_other"),
          }),
        );
        assertOk(
          await roleScript(reconcile, fresh, "unselected_app", {
            KVITBIT_RUNTIME_DATABASE_URL: `${runtimeUrl}?port=5433`,
          }),
        );
        expect(assertOk(await sql(fresh, "SELECT to_regrole('unselected_app') IS NULL"))).toBe("t");

        assertOk(
          await sql(
            existing,
            `
        CREATE ROLE actual_db_owner;
        ALTER DATABASE ${existing} OWNER TO actual_db_owner;
        CREATE ROLE owner_member;
        GRANT actual_db_owner TO owner_member WITH INHERIT FALSE, SET TRUE;
        CREATE ROLE configured_owner_member;
        GRANT ${owner} TO configured_owner_member WITH INHERIT FALSE, SET TRUE;
        CREATE ROLE superuser_member;
        CREATE ROLE member_bridge;
        CREATE ROLE elevated_superuser SUPERUSER;
        GRANT elevated_superuser TO member_bridge WITH INHERIT FALSE, SET TRUE;
        GRANT member_bridge TO superuser_member WITH INHERIT FALSE, SET TRUE;
        CREATE ROLE set_role_app;
        CREATE ROLE inherit_role_app;
        CREATE ROLE schema_creator;
        GRANT CREATE ON SCHEMA auth TO schema_creator;
        GRANT schema_creator TO set_role_app WITH INHERIT FALSE, SET TRUE;
        GRANT schema_creator TO inherit_role_app WITH INHERIT TRUE, SET FALSE;
        CREATE ROLE elevated_createdb CREATEDB;
        CREATE ROLE elevated_createrole CREATEROLE;
        CREATE ROLE elevated_bypassrls BYPASSRLS;
        CREATE ROLE elevated_replication REPLICATION;
      `,
          ),
        );

        await runSerial([
          [init, "init_app"],
          [reconcile, "reconcile_app"],
        ] as const)(async ([script, role]) => {
          assertOk(
            await sql(
              existing,
              `
          CREATE ROLE ${role};
          GRANT CREATE ON DATABASE ${existing} TO ${role};
          GRANT CREATE ON SCHEMA public, auth TO ${role};
        `,
            ),
          );
          assertOk(await roleScript(script, existing, role));
          expect(
            assertOk(
              await sql(
                existing,
                `
          SELECT has_database_privilege(current_user, current_database(), 'CREATE'),
                 has_schema_privilege(current_user, 'public', 'CREATE'),
                 has_schema_privilege(current_user, 'auth', 'CREATE')
        `,
                role,
              ),
            ),
          ).toBe("f|f|f");
          expect(
            assertOk(await sql(existing, "SELECT count(*) FROM public.workspaces", role)),
          ).toBe("0");

          await runSerial([
            [owner, "must name different roles"],
            ["actual_db_owner", "owns the database or belongs"],
            ["owner_member", "owns the database or belongs"],
            ["configured_owner_member", "owns the database or belongs"],
            ["superuser_member", "owns the database or belongs"],
            ["set_role_app", "effective CREATE privileges"],
            ["inherit_role_app", "effective CREATE privileges"],
            ...Arr.map(
              ["superuser", "createdb", "createrole", "bypassrls", "replication"],
              (flag) => [`elevated_${flag}`, "Refusing elevated runtime role"] as const,
            ),
          ] as const)(async ([invalidRole, diagnostic]) => {
            const result = await roleScript(script, existing, invalidRole);
            expect(result.stderr).toContain(diagnostic);
            expect(result.exitCode).not.toBe(0);
          });

          await runSerial([`DATABASE ${existing}`, "SCHEMA public"])(async (target) => {
            assertOk(
              await sql(
                existing,
                `
            GRANT CREATE ON DATABASE ${existing} TO ${role};
            GRANT CREATE ON ${target} TO PUBLIC;
          `,
              ),
            );
            const result = await roleScript(script, existing, role);
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr).toContain("effective CREATE privileges");
            assertOk(await sql(existing, `REVOKE CREATE ON ${target} FROM PUBLIC`));
            // A failed check rolls back the role script's direct grant changes.
            expect(
              assertOk(
                await sql(
                  existing,
                  `
            SELECT has_database_privilege('${role}', current_database(), 'CREATE')
          `,
                ),
              ),
            ).toBe("t");
            assertOk(await roleScript(script, existing, role));
          });
        });
      },
    );
  }, 45_000);

  test("flake.nix has valid bun.nix, writable OCI storage dirs for uid 10001, and separate NixOS migration credentials", async () => {
    const flake = await Effect.runPromise(fs.readFileString(join(repoRoot, "flake.nix")));
    const bunNixPath = join(repoRoot, "bun.nix");
    expect(await Effect.runPromise(fs.exists(bunNixPath))).toBe(true);
    const bunNix = await Effect.runPromise(fs.readFileString(bunNixPath));
    expect(bunNix).toContain("{ fetchurl }:");
    expect(bunNix).toContain("sha512-");

    expect(flake).toContain("bun2nix");
    expect(flake).toContain("nix2container");
    expect(flake).toContain("ociWritableDirs");
    expect(flake).toContain("/var/lib/kvitbit/blobs");
    expect(flake).toContain("/var/lib/kvitbit/mobile");
    expect(flake).toContain("uid = 10001;");
    expect(flake).toContain("gid = 10001;");
    expect(flake).toContain("migrationEnvironmentFile = lib.mkOption");
    expect(flake).toContain("cfg.migrationEnvironmentFile");
    expect(flake).toContain('KVITBIT_RUNNER_MODE = "single"');

    // Parse the exact option blocks so restoring `environment` or `blobDriver` defaults fails.
    const environmentOption = Option.getOrNull(Str.match(environmentLibMkoptionPattern)(flake));
    expect(environmentOption?.[0]).toBeDefined();
    expect(environmentOption?.[0]).toContain('default = "production";');

    const blobDriverOption = Option.getOrNull(Str.match(blobdriverLibMkoptionPattern)(flake));
    expect(blobDriverOption?.[0]).toBeDefined();
    expect(blobDriverOption?.[0]).toContain("lib.types.nullOr");
    expect(blobDriverOption?.[0]).toContain("default = null;");
    expect(blobDriverOption?.[0]).not.toContain('default = "local"');

    const botProtectionOption = Option.getOrNull(
      Str.match(botprotectionmodeLibMkoptionPattern)(flake),
    );
    expect(botProtectionOption?.[0]).toBeDefined();
    expect(botProtectionOption?.[0]).toContain("lib.types.nullOr");
    expect(botProtectionOption?.[0]).toContain("default = null;");
    expect(botProtectionOption?.[0]).not.toContain('default = "none"');

    // Verify the evaluated staging systemd service environment omits KVITBIT_BLOB_DRIVER when blobDriver is omitted.
    const kvitbitServiceBlock = Option.getOrNull(Str.match(systemdServicesKvitbitPattern)(flake));
    expect(kvitbitServiceBlock?.[0]).toBeDefined();
    const serviceText = kvitbitServiceBlock?.[0] ?? "";
    const unconditionalEnvMatch = Option.getOrNull(Str.match(environmentPattern)(serviceText));
    expect(unconditionalEnvMatch?.[1]).toBeDefined();
    expect(unconditionalEnvMatch?.[1]).not.toContain("KVITBIT_BLOB_DRIVER");
    expect(serviceText).toContain(
      "lib.optionalAttrs (cfg.blobDriver != null) { KVITBIT_BLOB_DRIVER = cfg.blobDriver; }",
    );
    const defaultBlobDriverMatch = defaultPattern.exec(blobDriverOption?.[0] ?? "");
    const stagingBlobDriverDefault = Str.trim(defaultBlobDriverMatch?.[1] ?? "");
    expect(stagingBlobDriverDefault).toBe("null");
    const KVITBITBLOBDRIVERFields =
      stagingBlobDriverDefault !== "null"
        ? { KVITBIT_BLOB_DRIVER: stagingBlobDriverDefault ?? "" }
        : {};
    const evaluatedStagingEnv = {
      NODE_ENV: "production",
      KVITBIT_ENV: "staging",
      ...KVITBITBLOBDRIVERFields,
    } satisfies Record<string, string>;
    expect(evaluatedStagingEnv["KVITBIT_BLOB_DRIVER"]).toBeUndefined();

    expect(flake).not.toContain('KVITBIT_BLOB_DRIVER = "local"');
    expect(flake).toContain("systemd.services.kvitbit-migrate");
    expect(flake).toContain("services.nginx = lib.mkIf cfg.nginx.enable");
  });

  test("deploy.yml validates GCP deployment variables after installing dependencies and before authenticating", async () => {
    const workflow = await Effect.runPromise(
      fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
    );
    const { steps } = parseDeployWorkflow(workflow).jobs.deploy;
    const stepIndex = (name: string) =>
      Option.getOrElse(
        Arr.findFirstIndex(steps, (step) => step.name === name),
        () => -1,
      );

    const install = stepIndex("Install dependencies");
    const preflight = stepIndex("Validate GCP deployment variables");
    const authenticate = stepIndex("Authenticate to Google Cloud (OIDC)");
    expect(install).toBeGreaterThanOrEqual(0);
    expect(preflight).toBeGreaterThan(install);
    expect(authenticate).toBeGreaterThan(preflight);
  });

  test(".github/workflows/deploy.yml stages production releases after preflight and immutable image push", async () => {
    const workflow = await Effect.runPromise(
      fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
    );
    const parsed = parseDeployWorkflow(workflow);
    expect(parsed).toBeDefined();

    // Production-only: no staging option pointing at prod secrets
    expect(parsed.on.workflow_dispatch.inputs["stage"]).toBeUndefined();
    expect(parsed.on.workflow_dispatch.inputs["deploy_stack"]).toBeDefined();
    expect(workflow).toContain("KVITBIT_STAGE: prod");
    expect(workflow).not.toContain("- staging");

    for (const varName of [
      "GCP_PROJECT_ID",
      "GCP_PROJECT_NUMBER",
      "GCP_REGION",
      "GCP_ZONE",
      "GCP_WORKLOAD_IDENTITY_PROVIDER",
      "GCP_DEPLOYER_SERVICE_ACCOUNT",
      "ALCHEMY_STATE_BUCKET",
      "KVITBIT_ENABLE_RESEND_SECRET",
      "KVITBIT_ENABLE_SMTP_SECRET",
      "KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET",
      "KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET",
      "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
      "KVITBIT_ENABLE_TURBO_CACHE",
      "KVITBIT_BOT_PROTECTION_MODE",
      "KVITBIT_WEBHOOK_MODE",
    ]) {
      expect(workflow).toContain(`vars.${varName}`);
    }

    expect(workflow).toContain("secrets.DATABASE_DIRECT_URL");
    expect(workflow).toContain("GOOGLE_ACCESS_TOKEN");
    expect(workflow).toContain("GOOGLE_PROJECT_ID");
    expect(workflow).toContain("gcloud artifacts repositories describe kvitbit");
    expect(workflow).toContain(
      `kvitbit-${shellReference("KVITBIT_STAGE")}-runner-database-url-unpooled`,
    );
    expect(workflow).toContain(
      `sha-${shellReference("GITHUB_SHA")}-run-${shellReference("GITHUB_RUN_ID")}-${shellReference("GITHUB_RUN_ATTEMPT")}`,
    );
    const alchemyStep = Option.getOrUndefined(
      Arr.findFirst(parsed.jobs.deploy.steps, (step) =>
        Str.includes("src/foundation-deploy.ts")(step.run ?? ""),
      ),
    );
    expect(alchemyStep?.name).toStartWith("Run pure-Alchemy GCP stack");
    expect(alchemyStep?.env).toMatchObject({
      KVITBIT_DNS_ZONES: `${shellReference("{ vars.KVITBIT_DNS_ZONES ")}}`,
      KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET: `${shellReference("{ env.KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET ")}}`,
      KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: literalInterpolation(
        "{ env.KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET }",
      ),
      KVITBIT_BOT_PROTECTION_MODE: literalInterpolation("{ env.KVITBIT_BOT_PROTECTION_MODE }"),
      KVITBIT_WEBHOOK_MODE: literalInterpolation("{ env.KVITBIT_WEBHOOK_MODE }"),
      KVITBIT_FEEDBACK_GITHUB_REPO: `${shellReference("{ vars.KVITBIT_FEEDBACK_GITHUB_REPO ")}}`,
      KVITBIT_FEEDBACK_OWNER_EMAILS: `${shellReference("{ vars.KVITBIT_FEEDBACK_OWNER_EMAILS ")}}`,
    });
    expect(workflow).toContain(
      `KVITBIT_ENABLE_RESEND_SECRET: ${shellReference("{ env.KVITBIT_ENABLE_RESEND_SECRET ")}}`,
    );
    expect(workflow).toContain(
      `KVITBIT_ENABLE_SMTP_SECRET: ${shellReference("{ env.KVITBIT_ENABLE_SMTP_SECRET ")}}`,
    );
    expect(workflow).toContain(
      `KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET: ${shellReference("{ env.KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET ")}}`,
    );
    expect(workflow).toContain(`kvitbit-${shellReference("KVITBIT_STAGE")}-feedback-github-token`);
    expect(workflow).toContain(`kvitbit-${literalInterpolation("KVITBIT_STAGE")}-altcha-hmac-key`);
    expect(workflow).toContain(
      `kvitbit-${shellReference("KVITBIT_STAGE")}-webhook-secret-encryption-key`,
    );
    const releaseStep = Option.getOrUndefined(
      Arr.findFirst(
        parsed.jobs.deploy.steps,
        (step) => step.name === "Execute production release operation",
      ),
    );
    expect(releaseStep?.env?.["KVITBIT_WEBHOOK_MODE"]).toBe(
      literalInterpolation("{ env.KVITBIT_WEBHOOK_MODE }"),
    );

    const preflightPos = Option.getOrElse(
      Str.indexOf("gcloud artifacts repositories describe kvitbit")(workflow),
      () => -1,
    );
    const pushPos = Option.getOrElse(Str.indexOf("docker push")(workflow), () => -1);
    const releasePos = Option.getOrElse(
      Str.indexOf("Execute production release operation")(workflow),
      () => -1,
    );
    expect(preflightPos).toBeGreaterThan(-1);
    expect(pushPos).toBeGreaterThan(preflightPos);
    expect(releasePos).toBeGreaterThan(pushPos);
  });

  test("deploy_stack selects the foundation or workload stack and Secret Manager preflight points at it", async () => {
    const workflow = parseDeployWorkflow(
      await Effect.runPromise(fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml"))),
    );
    const steps = workflow.jobs.deploy.steps;
    const getStep = (name: string) =>
      Option.getOrUndefined(Arr.findFirst(steps, (step) => Str.startsWith(name)(step.name ?? "")));
    expect(workflow.on.workflow_dispatch.inputs["deploy_stack"]).toEqual({
      description: expect.any(String),
      type: "choice",
      options: ["workload", "foundation"],
      default: "workload",
    });
    expect(
      Arr.filter(Record.keys(workflow.on.workflow_dispatch.inputs), Str.startsWith("bootstrap_")),
    ).toEqual([]);
    for (const name of [
      "Load release credentials from Secret Manager",
      "Preflight Artifact Registry and Secret Manager versions",
      "Configure Docker for Artifact Registry",
      "Build and push Kvitbit OCI image",
      "Execute production release operation",
    ]) {
      expect(getStep(name)?.if).toContain("env.DEPLOY_STACK == 'workload'");
    }
    expect(getStep("Authenticate to Google Cloud")?.if).toBeUndefined();

    const sandbox = await Effect.runPromise(
      fs.makeTempDirectory({ prefix: "kvitbit-deploy-stack-" }),
    );
    try {
      await Effect.runPromise(
        fs.writeFileString(
          join(sandbox, "gcloud"),
          `#!/bin/sh
set -eu
case "$1 $2 $3" in
  'artifacts repositories describe') exit 0 ;;
  'secrets versions describe')
    if [ "$8" = 'kvitbit-prod-feedback-github-token' ]; then
      [ -n "$FEEDBACK_VERSION_STATE" ] || exit 1
      printf '%s\\n' "$FEEDBACK_VERSION_STATE"
    elif [ "$8" = "$UNAVAILABLE_GOOGLE_SECRET" ]; then
      exit 1
    else
      printf 'ENABLED\\n'
    fi ;;
  *) exit 1 ;;
esac
`,
          { mode: 0o755 },
        ),
      );
      for (const tool of ["bun", "bunx"]) {
        await Effect.runPromise(
          fs.writeFileString(
            join(sandbox, tool),
            `#!/bin/sh
set -eu
printf '%s %s %s\\n' "${tool}" "\${KVITBIT_MANAGE_NEON_PROJECT:-unset}" "$*"
`,
            { mode: 0o755 },
          ),
        );
      }
      const run = (step: string, env: Record<string, string> = {}) => {
        const script = getStep(step)?.run;
        expect(script).toBeDefined();
        return runCommand({
          command: ["bash", "-c", script ?? ""],
          cwd: repoRoot,
          env: {
            PATH: `${sandbox}:${systemPath}`,
            GITHUB_SHA: "test-revision",
            GCP_PROJECT_ID: "kvitbit-prod",
            GCP_REGION: "europe-west3",
            KVITBIT_STAGE: "prod",
            KVITBIT_MANAGE_NEON_PROJECT: "true",
            KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET: "false",
            DEPLOY_STACK: "workload",
            DRY_RUN: "false",
            FEEDBACK_VERSION_STATE: "",
            UNAVAILABLE_GOOGLE_SECRET: "",
            ...env,
          },
        });
      };
      const stack = "Run pure-Alchemy GCP stack";
      const preflight = "Preflight Artifact Registry and Secret Manager versions";
      expect(getStep(stack)?.if).toBe("env.DRY_RUN == 'true' || env.DEPLOY_STACK == 'foundation'");
      await runSerial([
        [
          { DEPLOY_STACK: "foundation" },
          "bun unset --no-env-file src/foundation-deploy.ts deploy --env-file=/dev/null",
        ],
        [
          { DEPLOY_STACK: "foundation", DRY_RUN: "true" },
          "bun unset --no-env-file src/foundation-deploy.ts plan --env-file=/dev/null",
        ],
        [{ DRY_RUN: "true" }, "bunx true alchemy plan --stage prod"],
      ] as const)(async ([env, expected]) => {
        const result = await run(stack, env);
        expect(result.exitCode).toBe(0);
        expect(Str.trim(result.stdout.toString())).toBe(expected);
      });

      expect((await run(preflight)).exitCode).toBe(0);
      await runSerial(["kvitbit-prod-google-client-id", "kvitbit-prod-google-client-secret"])(
        async (secretId) => {
          const failed = await run(preflight, { UNAVAILABLE_GOOGLE_SECRET: secretId });
          expect(failed.exitCode).toBe(1);
          expect(failed.stdout.toString()).toContain(secretId);
        },
      );
      const enabled = { KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET: "true" };
      await runSerial(["", "DISABLED", "DESTROYED"])(async (state) => {
        const failed = await run(preflight, { ...enabled, FEEDBACK_VERSION_STATE: state });
        expect(failed.exitCode).toBe(1);
        expect(failed.stdout.toString()).toContain("deploy_stack=foundation");
      });
      expect(
        (await run(preflight, { ...enabled, FEEDBACK_VERSION_STATE: "ENABLED" })).exitCode,
      ).toBe(0);

      const exclusive = await run("Validate release operation", {
        ROLLBACK: "true",
        ADOPT_ACTIVE: "false",
        TARGET_RELEASE_ID: "",
        DEPLOY_STACK: "foundation",
      });
      expect(exclusive.exitCode).toBe(1);
      expect(exclusive.stdout.toString()).toContain("sole release operation");
    } finally {
      await Effect.runPromise(fs.remove(sandbox, { recursive: true, force: true }));
    }
  });

  test("the deploy job environment GitHub renders passes the workflow preflight", async () => {
    const workflow = parseDeployWorkflow(
      await Effect.runPromise(fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml"))),
    );
    const vars = new Map<string, string>(
      Record.toEntries({
        GCP_PROJECT_ID: "kvitbit-prod",
        GCP_PROJECT_NUMBER: "449188423567",
        GCP_REGION: "europe-west3",
        GCP_ZONE: "europe-west3-a",
        GCP_WORKLOAD_IDENTITY_PROVIDER:
          "projects/1/locations/global/workloadIdentityPools/gh/providers/gh",
        GCP_DEPLOYER_SERVICE_ACCOUNT: "deployer@kvitbit-prod.iam.gserviceaccount.com",
        ALCHEMY_STATE_BUCKET: "alchemy-state-kvitbit-prod",
        APP_ORIGIN: "https://kvitbit.com",
        EMAIL_FROM: "Kvitbit <no-reply@kvitbit.cz>",
        KVITBIT_EDGE_DOMAINS: "kvitbit.cz,kvitbit.app",
        KVITBIT_ENABLE_RESEND_SECRET: "true",
        KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
      }),
    );
    // Evaluates the expression forms deploy.yml uses in env blocks; anything else fails the test.
    const render = (
      value: string,
      context: { inputs: Record<string, string>; env: Record<string, string> },
    ) => {
      const operand = (term: string): string => {
        const literal = literalPattern.exec(term);
        if (literal !== null) return literal[1] ?? "";
        if (term === "toJSON(vars)") return encodeJson(Record.fromEntries(vars));
        const reference = referencePattern.exec(term);
        if (reference === null) throw new Error(`Unsupported expression ${term}`);
        const [, scope, name = ""] = reference;
        if (scope === "vars") return vars.get(name) ?? "";
        if (scope === "inputs") return context.inputs[name] ?? "";
        if (scope === "env") return context.env[name] ?? "";
        return "";
      };
      const evaluate = (source: string) =>
        Arr.reduce(Str.split(source, " || "), "", (found, alternative) =>
          found !== ""
            ? found
            : Arr.reduce(Str.split(alternative, " && "), "true", (prior, term) =>
                prior === "" ? "" : operand(Str.trim(term)),
              ),
        );
      const expression = expressionPattern.exec(value)?.[1];
      return expression === undefined ? value : evaluate(expression);
    };
    const jobEnv = workflow.jobs.deploy.env ?? {};
    expect(Arr.filter(Record.keys(jobEnv), Str.includes("BOOTSTRAP"))).toEqual([]);
    const validate = Option.getOrUndefined(
      Arr.findFirst(
        workflow.jobs.deploy.steps,
        (step) => step.name === "Validate GCP deployment variables",
      ),
    );
    const sandbox = await Effect.runPromise(fs.makeTempDirectory({ prefix: "kvitbit-job-env-" }));
    try {
      await runSerial([
        [{}, 0],
        [{ deploy_stack: "foundation" }, 0],
        [{ deploy_stack: "workload", dry_run: "true" }, 0],
        [{ deploy_stack: "bogus" }, 1],
      ] as const)(async ([inputs, exitCode]) => {
        const env = Record.map(jobEnv, (value) => render(value, { inputs, env: {} }));
        const stepEnv = Record.map(validate?.env ?? {}, (value) => render(value, { inputs, env }));
        const ghEnv = join(sandbox, "github_env");
        await Effect.runPromise(fs.writeFileString(ghEnv, ""));
        const result = await runCommand({
          command: ["bash", "-c", validate?.run ?? ""],
          cwd: repoRoot,
          env: { PATH: systemPath, GITHUB_ENV: ghEnv, ...env, ...stepEnv },
        });
        expect({
          inputs,
          exitCode: result.exitCode,
          stdout: result.stdout.toString(),
        }).toMatchObject({
          exitCode,
        });
      });
    } finally {
      await Effect.runPromise(fs.remove(sandbox, { recursive: true, force: true }));
    }
  });

  test("wires release operations, migration compatibility and scheduled drift", async () => {
    const [deploy, ci, nightly] = await Effect.runPromise(
      Effect.all(
        [
          fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
          fs.readFileString(join(repoRoot, ".github/workflows/ci.yml")),
          fs.readFileString(join(repoRoot, ".github/workflows/nightly.yml")),
        ],
        { concurrency: "unbounded" },
      ),
    );
    const parsed = parseDeployWorkflow(deploy);
    const { inputs } = parsed.on.workflow_dispatch;
    for (const name of ["rollback", "adopt_active"]) {
      expect(inputs[name]).toMatchObject({ type: "boolean", default: false });
    }
    expect(inputs["target_release_id"]).toMatchObject({ type: "string", default: "" });
    const findStep = (name: string) =>
      Option.getOrUndefined(Arr.findFirst(parsed.jobs.deploy.steps, (step) => step.name === name));
    const image = findStep("Build and push Kvitbit OCI image");
    expect(image?.if).toContain("env.ROLLBACK != 'true' && env.ADOPT_ACTIVE != 'true'");
    const credentials = findStep("Load release credentials from Secret Manager");
    expect(credentials?.run).toContain("::add-mask::");
    expect(credentials?.run).toContain("kvitbit-prod-neon-api-key NEON_API_KEY");
    const release = findStep("Execute production release operation");
    expect(release?.run).toContain("rollback");
    expect(release?.run).toContain('seal-manifest "$draft"');
    expect(release?.run).toContain("operation=deploy");
    expect(release?.run).toContain("operation=adopt-active");
    const releaseRun = release?.run ?? "";
    expect(releaseRun).toContain('preflight "$manifest"');
    // Only a deploy converges the foundation, and before sealing so the workload can reference it.
    const foundationDeploy =
      'if [[ "$operation" == deploy ]]; then\n  # Foundation grants and secret containers must exist before the workload references them.\n  (cd infra/alchemy && bun --no-env-file src/foundation-deploy.ts deploy --env-file=/dev/null)\nfi';
    const foundationIdx = Option.getOrElse(Str.indexOf(foundationDeploy)(releaseRun), () => -1);
    expect(foundationIdx).toBeGreaterThan(
      Option.getOrElse(Str.indexOf("operation=adopt-active")(releaseRun), () => -1),
    );
    expect(foundationIdx).toBeLessThan(
      Option.getOrElse(Str.indexOf('seal-manifest "$draft"')(releaseRun), () => -1),
    );
    expect(Str.split("foundation-deploy.ts")(releaseRun)).toHaveLength(2);
    const preflightIdx = Option.getOrElse(
      Str.indexOf('preflight "$manifest"')(releaseRun),
      () => -1,
    );
    const beginIdx = Option.getOrElse(
      Str.lastIndexOf("record-production-backend.sh begin")(releaseRun),
      () => -1,
    );
    const deployIdx = Option.getOrElse(
      Str.indexOf('"$operation" "$manifest"')(releaseRun),
      () => -1,
    );
    expect(preflightIdx).toBeGreaterThan(-1);
    expect(beginIdx).toBeGreaterThan(preflightIdx);
    expect(deployIdx).toBeGreaterThan(beginIdx);
    const recordSource = findStep("Record the serving production source");
    expect(recordSource?.if).toContain("steps.release.outputs.deployment-id");
    expect(Bun.YAML.parse(deploy)).toMatchObject({
      jobs: {
        deploy: {
          env: {
            KVITBIT_MANAGE_NEON_PROJECT: expect.stringContaining(
              "vars.KVITBIT_MANAGE_NEON_PROJECT",
            ),
            KVITBIT_MANAGE_RESEND_DOMAIN: expect.stringContaining(
              "vars.KVITBIT_MANAGE_RESEND_DOMAIN",
            ),
            KVITBIT_MANAGED_GITHUB_REPO: expect.stringContaining(
              "vars.KVITBIT_MANAGED_GITHUB_REPO",
            ),
          },
        },
      },
    });
    expect(Bun.YAML.parse(ci)).toMatchObject({
      on: { push: { branches: ["main"] } },
      jobs: {
        check: {
          steps: expect.arrayContaining([
            expect.objectContaining({ with: expect.objectContaining({ "fetch-depth": 0 }) }),
            expect.objectContaining({
              name: "Check SQL migration compatibility",
              run: expect.stringContaining('--base "$BASE_SHA"'),
            }),
          ]),
        },
      },
    });
    expect(ci).toContain("bun scripts/check-migration-compat.ts --all");
    const driftSteps = parseNightlyWorkflow(nightly).jobs["release-drift"].steps;
    const driftStepIndex = (predicate: (step: (typeof driftSteps)[number]) => boolean) =>
      Option.getOrElse(Arr.findFirstIndex(driftSteps, predicate), () => -1);
    // Without the dedicated account, auth federates as the bare GitHub principal and fails later.
    const guardIdx = driftStepIndex((step) => step.name === "Require the drift service account");
    const authIdx = driftStepIndex(
      (step) =>
        step.uses === "google-github-actions/auth@v3" &&
        step.with?.["service_account"] ===
          literalInterpolation("{ vars.GCP_DRIFT_SERVICE_ACCOUNT }"),
    );
    expect(guardIdx).toBeGreaterThan(-1);
    expect(authIdx).toBeGreaterThan(guardIdx);
    // The drift job may only load credentials the deploy job maintains; others never existed.
    const driftRun =
      driftSteps[driftStepIndex((step) => step.name === "Check production release drift")]?.run ??
      "";
    const driftSecrets = Arr.map(
      Array.from(Str.matchAll(/load_credential\s+([^\s)]+)/g)(driftRun)),
      (match) => Str.replaceAll(/["']/g, "")(match[1] ?? ""),
    );
    expect(driftSecrets).toEqual([
      "kvitbit-prod-neon-api-key",
      "kvitbit-prod-resend-api-key",
      "kvitbit-prod-github-access-token",
    ]);
    for (const secret of driftSecrets) expect(credentials?.run).toContain(`load_secret ${secret} `);
    expect(Bun.YAML.parse(nightly)).toMatchObject({
      jobs: {
        "release-drift": {
          if: "github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')",
          permissions: { contents: "read", "id-token": "write" },
          steps: expect.arrayContaining([
            expect.objectContaining({
              run: expect.stringContaining("bun infra/alchemy/src/release/cli.ts drift-check"),
            }),
          ]),
        },
      },
    });
  });

  test("scheduled deploy ignores adoption and retains a successful rollout after notification failure", async () => {
    const deploy = await Effect.runPromise(
      fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
    );
    const workflow = await Effect.runPromise(
      Schema.decodeUnknownEffect(
        Schema.Struct({
          jobs: Schema.Struct({
            "check-pending": Schema.Struct({
              steps: Schema.Array(
                Schema.Struct({
                  id: Schema.optionalKey(Schema.String),
                  run: Schema.optionalKey(Schema.String),
                }),
              ),
            }),
          }),
        }),
      )(Bun.YAML.parse(deploy)),
    );
    const check = Option.getOrUndefined(
      Arr.findFirst(workflow.jobs["check-pending"].steps, (step) => step.id === "check"),
    );
    expect(check?.run).toBeDefined();
    const script = `GITHUB_OUTPUT=$(mktemp)
    trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
    gh() {
      if [[ "$2" == *'&page=1' ]]; then
        jq -n '{workflow_runs: [range(100) | {display_title:"Production release maintenance",head_sha:"current",head_branch:"main",conclusion:"success"}]}'
      elif [[ "\${4:-}" == */runs/25/jobs?filter=all* ]]; then
        jq -n --arg status "$OLDER_DEPLOYMENT" '[{jobs:[{name:"Deploy (prod)",conclusion:$status,run_attempt:1},{name:"notify-mobile",conclusion:"failure",run_attempt:2}]}]'
      elif [[ "$OLDER_DEPLOYMENT" != absent ]]; then
        printf '%s\n' '{"workflow_runs":[{"id":25,"run_attempt":2,"display_title":"Deploy production release","head_sha":"current","head_branch":"main","conclusion":"failure"}]}'
      else
        printf '%s\n' '{"workflow_runs":[]}'
      fi
    }
    ${check?.run ?? ""}`;
    await runSerial(["success", "skipped", "absent"])(async (olderDeployment) => {
      const result = await runCommand({
        command: ["bash", "-c", script],
        cwd: repoRoot,
        env: {
          PATH: systemPath,
          GITHUB_EVENT_NAME: "push",
          GITHUB_REPOSITORY: "fixture/repo",
          GITHUB_SHA: "current",
          OLDER_DEPLOYMENT: olderDeployment,
        },
      });
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        `should_deploy=${olderDeployment === "success" ? "false" : "true"}`,
      );
    });
  });

  test("Cloudflare requires the Alchemy state passphrase and GCP reuses it when present", async () => {
    const deploy = await Effect.runPromise(
      fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
    );
    const { steps } = parseDeployWorkflow(deploy).jobs.deploy;
    const loader = Option.getOrUndefined(
      Arr.findFirst(steps, (step) => step.name === "Load Alchemy state passphrase"),
    );
    expect(loader?.run).toBeDefined();
    const script = `gcloud() {
      [[ "$6" == kvitbit-prod-alchemy-state-passphrase && "$STATE_AVAILABLE" == true ]] || return 1
      if [[ "$3" == describe ]]; then
        printf '%s' ENABLED
      else
        printf '%s' fixture-state-passphrase
      fi
    }
    GITHUB_ENV="$(mktemp)"
    trap 'rm -f -- "$GITHUB_ENV"' EXIT
    ${loader?.run ?? ""}
    cat "$GITHUB_ENV"`;
    for (const [provider, available, exitCode, loadsPassphrase] of [
      ["gcp", "false", 0, false],
      ["gcp", "true", 0, true],
      ["cloudflare", "false", 1, false],
      ["cloudflare", "true", 0, true],
    ] as const) {
      const result = await runCommand({
        command: ["bash", "-c", script],
        cwd: repoRoot,
        env: {
          PATH: systemPath,
          GCP_PROJECT_ID: "fixture",
          KVITBIT_EDGE_PROVIDER: provider,
          STATE_AVAILABLE: available,
        },
      });
      const label = `${provider}/available=${available}`;
      expect(result.exitCode, label).toBe(exitCode);
      expect(Str.includes("::add-mask::fixture-state-passphrase")(result.stdout), label).toBe(
        loadsPassphrase,
      );
      expect(
        Str.includes("ALCHEMY_STATE_PASSPHRASE=fixture-state-passphrase")(result.stdout),
        label,
      ).toBe(loadsPassphrase);
    }
  });

  test("release credentials skip unused providers and fail when a required credential is missing", async () => {
    const deploy = await Effect.runPromise(
      fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
    );
    const { steps } = parseDeployWorkflow(deploy).jobs.deploy;
    const loader = Option.getOrUndefined(
      Arr.findFirst(steps, (step) => step.name === "Load release credentials from Secret Manager"),
    );
    expect(loader?.run).toBeDefined();
    const env = {
      PATH: systemPath,
      DRY_RUN: "false",
      ROLLBACK: "false",
      ADOPT_ACTIVE: "false",
      GCP_PROJECT_ID: "fixture",
      GITHUB_ENV: "/dev/null",
      KVITBIT_MANAGE_NEON_PROJECT: "false",
      KVITBIT_MANAGED_GITHUB_REPO: "",
      RESEND_AVAILABLE: "false",
      EDGE_ORIGIN_AVAILABLE: "false",
    };
    const script = `gcloud() {
      if [[ "$6" == kvitbit-prod-edge-origin-secret ]]; then
        [[ "$EDGE_ORIGIN_AVAILABLE" == true ]] || return 1
        if [[ "$3" == describe ]]; then
          printf '%s' ENABLED
        else
          printf '%s' fixture-edge-origin
        fi
      elif [[ "$3" == describe && "$RESEND_AVAILABLE" == true ]]; then
        printf '%s' ENABLED
      elif [[ "$6" == kvitbit-prod-neon-api-key ]]; then
        printf '%s' fixture-neon
      elif [[ "$6" == kvitbit-prod-resend-api-key && "$RESEND_AVAILABLE" == true ]]; then
        printf '%s' fixture-resend
      elif [[ "$KVITBIT_MANAGE_NEON_PROJECT" == yes ]]; then
        printf '%s' fixture-managed-neon
      else
        return 1
      fi
    }
    ${loader?.run ?? ""}`;
    const unused = await runCommand({
      command: ["bash", "-c", script],
      cwd: repoRoot,
      env: { ...env, KVITBIT_MANAGE_RESEND_DOMAIN: "false" },
    });
    expect(unused.exitCode).toBe(0);
    const required = await runCommand({
      command: ["bash", "-c", script],
      cwd: repoRoot,
      env: { ...env, KVITBIT_MANAGE_RESEND_DOMAIN: "true" },
    });
    expect(required.exitCode).not.toBe(0);
    const replay = await runCommand({
      command: ["bash", "-c", script],
      cwd: repoRoot,
      env: { ...env, KVITBIT_MANAGE_RESEND_DOMAIN: "false", RESEND_AVAILABLE: "true" },
    });
    expect(replay.exitCode).toBe(0);
    expect(replay.stdout).toContain("::add-mask::fixture-resend");
    const managedNeon = await runCommand({
      command: ["bash", "-c", script],
      cwd: repoRoot,
      env: {
        ...env,
        DRY_RUN: "true",
        KVITBIT_MANAGE_RESEND_DOMAIN: "false",
        KVITBIT_MANAGE_NEON_PROJECT: "yes",
      },
    });
    expect(managedNeon.exitCode).toBe(0);
    expect(managedNeon.stdout).toContain("::add-mask::fixture-neon");
    expect(managedNeon.stdout).toContain("::add-mask::fixture-managed-neon");

    const captureEnv = `GITHUB_ENV="$(mktemp)"
    trap 'rm -f -- "$GITHUB_ENV"' EXIT
    ${script}
    cat "$GITHUB_ENV"`;
    for (const [provider, cutover, available, exitCode, loadsOrigin] of [
      ["gcp", "false", "true", 0, true],
      ["cloudflare", "false", "false", 1, false],
      ["cloudflare", "false", "true", 0, true],
      ["gcp", "true", "true", 0, true],
    ] as const) {
      const result = await runCommand({
        command: ["bash", "-c", captureEnv],
        cwd: repoRoot,
        env: {
          ...env,
          KVITBIT_MANAGE_RESEND_DOMAIN: "false",
          KVITBIT_EDGE_PROVIDER: provider,
          KVITBIT_EDGE_CUTOVER: cutover,
          EDGE_ORIGIN_AVAILABLE: available,
        },
      });
      const label = `${provider}/cutover=${cutover}/available=${available}`;
      expect(result.exitCode, label).toBe(exitCode);
      expect(Str.includes("::add-mask::fixture-edge-origin")(result.stdout), label).toBe(
        loadsOrigin,
      );
      expect(
        Str.includes("KVITBIT_EDGE_ORIGIN_SECRET=fixture-edge-origin")(result.stdout),
        label,
      ).toBe(loadsOrigin);
    }
  });

  test("deploy.yml preflight normalizes secret flags and rejects invalid production configuration", async () => {
    const workflow = await Effect.runPromise(
      fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml")),
    );
    const parsed = parseDeployWorkflow(workflow);

    const validateStep = Option.getOrUndefined(
      Arr.findFirst(
        parsed.jobs.deploy.steps,
        (s) => s.name === "Validate GCP deployment variables",
      ),
    );
    expect(validateStep?.run).toBeDefined();
    expect(validateStep?.env?.["KVITBIT_REPO_VARS_JSON"]).toBe(
      literalInterpolation("{ toJSON(vars) }"),
    );

    const sandbox = await Effect.runPromise(
      fs.makeTempDirectory({ prefix: "kvitbit-deploy-yml-" }),
    );
    try {
      // 1. Test boolean normalization step with YES / 1 / OFF and invalid value
      const ghEnv = join(sandbox, "github_env");
      await Effect.runPromise(fs.writeFileString(ghEnv, ""));
      const baseVars = {
        KVITBIT_STAGE: "prod",
        KVITBIT_DEPLOY_STACK: "workload",
        GCP_PROJECT_ID: "kvitbit-prod",
        GCP_PROJECT_NUMBER: String(449_188_423_567),
        GCP_REGION: "europe-west3",
        GCP_ZONE: "europe-west3-a",
        GCP_WORKLOAD_IDENTITY_PROVIDER:
          "projects/1/locations/global/workloadIdentityPools/gh/providers/gh",
        GCP_DEPLOYER_SERVICE_ACCOUNT: "deployer@kvitbit-prod.iam.gserviceaccount.com",
        ALCHEMY_STATE_BUCKET: "alchemy-state-kvitbit-prod",
        APP_ORIGIN: "https://kvitbit.com",
        EMAIL_FROM: "Kvitbit <no-reply@kvitbit.cz>",
        KVITBIT_EDGE_DOMAINS: "kvitbit.cz,kvitbit.app",
        KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "true",
        GITHUB_ENV: ghEnv,
      };
      const normOk = await runCommand({
        command: ["bash", "-c", validateStep?.run ?? ""],
        cwd: repoRoot,
        env: {
          PATH: systemPath,
          ...baseVars,
          KVITBIT_ENABLE_RESEND_SECRET: "YES",
          KVITBIT_ENABLE_SMTP_SECRET: "1",
          KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET: "OFF",
          KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET: " On ",
          KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "Yes",
        },
      });
      expect(normOk.exitCode).toBe(0);
      const exported = await Effect.runPromise(fs.readFileString(ghEnv));
      expect(exported).toContain("KVITBIT_ENABLE_RESEND_SECRET=true");
      expect(exported).toContain("KVITBIT_ENABLE_SMTP_SECRET=true");
      expect(exported).toContain("KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET=false");
      expect(exported).toContain("KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET=true");
      expect(exported).toContain("KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET=true");

      const normBad = await runCommand({
        command: ["bash", "-c", validateStep?.run ?? ""],
        cwd: repoRoot,
        env: {
          PATH: systemPath,
          ...baseVars,
          KVITBIT_ENABLE_RESEND_SECRET: "maybe",
        },
      });
      expect(normBad.exitCode).not.toBe(0);

      // Prod preflight fails fast when email secrets, APP_ORIGIN, EMAIL_FROM, or edge domains are missing or non-prod modes/opt-outs are set.
      for (const badOverride of [
        { KVITBIT_ENABLE_RESEND_SECRET: "false", KVITBIT_ENABLE_SMTP_SECRET: "false" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", APP_ORIGIN: "http://localhost:8080" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", APP_ORIGIN: "https://localhost." },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", APP_ORIGIN: "https://[::ffff:127.0.0.1]" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", EMAIL_FROM: "" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", EMAIL_FROM: "a..b@example.org" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", EMAIL_FROM: `a@${Str.repeat(64)("b")}.org` },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", EMAIL_FROM: `a@example.${Str.repeat(64)("c")}` },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_EDGE_DOMAINS: "" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_EMAIL_MODE: "capture" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_BLOB_DRIVER: "local" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET: "false" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_BOT_PROTECTION_MODE: "none" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_BOT_PROTECTION_MODE: "disabled" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_WEBHOOK_MODE: "capture" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_WEBHOOK_MODE: "console" },
        { KVITBIT_ENABLE_RESEND_SECRET: "true", KVITBIT_WEBHOOK_MODE: "smtp" },
        {
          KVITBIT_ENABLE_RESEND_SECRET: "true",
          KVITBIT_REPO_VARS_JSON: encodeJson({ KVITBIT_DISABLE_BOT_PROTECTION: "true" }),
        },
        {
          KVITBIT_ENABLE_RESEND_SECRET: "true",
          KVITBIT_REPO_VARS_JSON: encodeJson({ KVITBIT_PREVIEW_DISABLE_EMAIL: "true" }),
        },
        {
          KVITBIT_ENABLE_RESEND_SECRET: "true",
          KVITBIT_REPO_VARS_JSON: encodeJson({ KVITBIT_DISABLE_BLOB: "true" }),
        },
        {
          KVITBIT_ENABLE_RESEND_SECRET: "true",
          KVITBIT_REPO_VARS_JSON: encodeJson({ KVITBIT_DISABLE_HTTP_2: "true" }),
        },
      ]) {
        const rejected = await runCommand({
          command: ["bash", "-c", validateStep?.run ?? ""],
          cwd: repoRoot,
          env: {
            PATH: systemPath,
            ...baseVars,
            ...badOverride,
          },
        });
        expect(rejected.exitCode).not.toBe(0);
      }

      for (const okWebhookMode of ["disabled", "http"] as const) {
        const accepted = await runCommand({
          command: ["bash", "-c", validateStep?.run ?? ""],
          cwd: repoRoot,
          env: {
            PATH: systemPath,
            ...baseVars,
            KVITBIT_ENABLE_RESEND_SECRET: "true",
            KVITBIT_WEBHOOK_MODE: okWebhookMode,
          },
        });
        expect(accepted.exitCode).toBe(0);
      }
    } finally {
      await Effect.runPromise(fs.remove(sandbox, { recursive: true, force: true }));
    }
  });

  test("deploy.yml Secret Manager preflight enforces webhook secret key only when KVITBIT_WEBHOOK_MODE=http", async () => {
    const workflow = parseDeployWorkflow(
      await Effect.runPromise(fs.readFileString(join(repoRoot, ".github/workflows/deploy.yml"))),
    );
    const preflightStep = Option.getOrUndefined(
      Arr.findFirst(
        workflow.jobs.deploy.steps,
        (step) => step.name === "Preflight Artifact Registry and Secret Manager versions",
      ),
    );
    expect(preflightStep?.run).toBeDefined();

    const sandbox = await Effect.runPromise(
      fs.makeTempDirectory({ prefix: "kvitbit-webhook-preflight-" }),
    );
    try {
      await Effect.runPromise(
        fs.writeFileString(
          join(sandbox, "gcloud"),
          `#!/bin/sh
set -eu
case "$1 $2 $3" in
  'artifacts repositories describe') exit 0 ;;
  'secrets versions describe')
    if [ "$8" = 'kvitbit-prod-webhook-secret-encryption-key' ]; then
      [ -n "$WEBHOOK_KEY_VERSION_STATE" ] || exit 1
      printf '%s\\n' "$WEBHOOK_KEY_VERSION_STATE"
    else
      printf 'ENABLED\\n'
    fi ;;
  *) exit 1 ;;
esac
`,
          { mode: 0o755 },
        ),
      );

      const runPreflight = (env: Record<string, string>) =>
        runCommand({
          command: ["bash", "-c", preflightStep?.run ?? ""],
          cwd: repoRoot,
          env: {
            PATH: `${sandbox}:${systemPath}`,
            GCP_PROJECT_ID: "kvitbit-prod",
            GCP_REGION: "europe-west3",
            KVITBIT_STAGE: "prod",
            WEBHOOK_KEY_VERSION_STATE: "",
            ...env,
          },
        });

      expect((await runPreflight({ KVITBIT_WEBHOOK_MODE: "disabled" })).exitCode).toBe(0);

      for (const badState of ["", "DISABLED", "DESTROYED"] as const) {
        const failed = await runPreflight({
          KVITBIT_WEBHOOK_MODE: "http",
          WEBHOOK_KEY_VERSION_STATE: badState,
        });
        expect(failed.exitCode).toBe(1);
        expect(failed.stdout).toContain("kvitbit-prod-webhook-secret-encryption-key");
      }

      expect(
        (
          await runPreflight({
            KVITBIT_WEBHOOK_MODE: "http",
            WEBHOOK_KEY_VERSION_STATE: "ENABLED",
          })
        ).exitCode,
      ).toBe(0);
    } finally {
      await Effect.runPromise(fs.remove(sandbox, { recursive: true, force: true }));
    }
  });
});
