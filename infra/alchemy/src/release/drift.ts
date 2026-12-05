import { resolveNs } from "node:dns/promises";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { parseOptionalBoolean } from "../deploy-preflight";
import { observeResendDomain } from "../resources/resend";
import type { CloudRunTarget } from "./cloud-run";
import { command, config, decode, failure, json, request, responseJson } from "./support";

const dnsZones = decode(
  Schema.Array(
    Schema.Struct({
      dnsName: Schema.String,
      nameServers: Schema.Array(Schema.String),
    }),
  ),
  "Invalid Cloud DNS zone data",
);
const neonBranch = decode(
  Schema.Struct({
    branch: Schema.Struct({ id: Schema.String, name: Schema.String, default: Schema.Boolean }),
  }),
  "Invalid Neon branch data",
);
const githubVariable = decode(
  Schema.Struct({ value: Schema.String }),
  "Invalid GitHub variable data",
);

const trailingDot = /\.$/;
const repositoryPattern = /^[\w.-]+\/[\w.-]+$/;
const normalize = (name: string) => Str.replace(Str.toLowerCase(name), trailingDot, "");
const nsSet = (names: readonly string[]) => Arr.join(Arr.map(names, normalize).sort(), ",");

interface DriftReaders {
  readonly shell: typeof command;
  readonly nameservers: typeof resolveNs;
}

const driftReaders: DriftReaders = { shell: command, nameservers: resolveNs };

const checkDns = Effect.fn(function* (
  project: string,
  domains: readonly string[],
  readers: DriftReaders,
) {
  if (domains.length === 0) return;
  const zones = yield* readers
    .shell(["gcloud", "dns", "managed-zones", "list", "--project", project, "--format=json"])
    .pipe(Effect.flatMap(json), Effect.flatMap(dnsZones));
  yield* Effect.forEach(
    domains,
    Effect.fn(function* (domain) {
      const observed = yield* Effect.tryPromise({
        try: () => readers.nameservers(domain),
        catch: () => failure(`Cannot resolve registrar delegation for ${domain}`),
      });
      const matching = Arr.filter(zones, (zone) => normalize(zone.dnsName) === normalize(domain));
      const expected = matching[0]?.nameServers;
      if (matching.length !== 1 || nsSet(expected ?? []) !== nsSet(observed)) {
        return yield* failure(`Registrar nameserver delegation differs for ${domain}`);
      }
    }),
    { discard: true, concurrency: "unbounded" },
  );
});

const oauthEnabled = Effect.fn(function* (provider: string) {
  const name = `KVITBIT_ENABLE_${Str.toUpperCase(provider)}_OAUTH_SECRETS`;
  const raw = yield* config(Config.String(name).pipe(Config.withDefault("")));
  const parsed = parseOptionalBoolean(raw, false);
  if (!parsed.ok) return yield* failure(`Invalid OAuth secret flag ${name}`);
  return parsed.value;
});

const checkOAuth = (target: CloudRunTarget, shell: typeof command) =>
  Effect.forEach(
    ["google", "github", "gitlab", "chatgpt"],
    Effect.fn(function* (provider) {
      const enabled =
        provider === "google" ? target.stage === "prod" : yield* oauthEnabled(provider);
      if (!enabled) return;
      for (const suffix of ["id", "secret"]) {
        const secret = `kvitbit-${target.stage}-${provider}-client-${suffix}`;
        const state = yield* shell([
          "gcloud",
          "secrets",
          "versions",
          "describe",
          "latest",
          "--secret",
          secret,
          "--project",
          target.project,
          "--format=value(state)",
        ]);
        if (state !== "ENABLED")
          return yield* failure(`Latest OAuth version is disabled for ${secret}`);
      }
    }),
    { discard: true, concurrency: "unbounded" },
  );

export const checkNeon = Effect.fn(function* (
  project: string,
  branch: string,
  apiKey: string,
  fetcher?: Parameters<typeof request>[2],
) {
  const observed = yield* request(
    `https://console.neon.tech/api/v2/projects/${encodeURIComponent(project)}/branches/${encodeURIComponent(branch)}`,
    { headers: { Authorization: `Bearer ${apiKey}` } },
    fetcher,
  ).pipe(Effect.flatMap(responseJson), Effect.flatMap(neonBranch));
  if (
    observed.branch.id !== branch ||
    !observed.branch.default ||
    observed.branch.name !== "main"
  ) {
    return yield* failure("Neon production branch differs from the declared default main branch");
  }
});

const neonEndpoints = decode(
  Schema.Struct({
    endpoints: Schema.Array(
      Schema.Struct({
        host: Schema.String,
        branch_id: Schema.String,
        type: Schema.String,
      }),
    ),
  }),
  "Invalid Neon branch endpoint data",
);

export const checkMigrationEndpoint = Effect.fn(function* (options: {
  readonly project: string;
  readonly branch: string;
  readonly apiKey: string;
  readonly database: Redacted.Redacted<string>;
  readonly identity?: { readonly databaseName: string; readonly ownerRole: string } | undefined;
  readonly fetch?: Parameters<typeof request>[2];
}) {
  const database = yield* Effect.try({
    try: () => {
      const url = new URL(Redacted.value(options.database));
      return {
        hostname: url.hostname,
        name: decodeURIComponent(Str.slice(1)(url.pathname)),
        role: decodeURIComponent(url.username),
      };
    },
    catch: () => failure("Invalid direct database connection configuration"),
  });
  if (
    options.identity !== undefined &&
    (options.identity.databaseName !== database.name ||
      options.identity.ownerRole !== database.role)
  ) {
    return yield* failure("Migration database or owner differs from the declared Neon identity");
  }
  const result = yield* request(
    `https://console.neon.tech/api/v2/projects/${encodeURIComponent(options.project)}/branches/${encodeURIComponent(options.branch)}/endpoints`,
    { headers: { Authorization: `Bearer ${options.apiKey}` } },
    options.fetch,
  ).pipe(Effect.flatMap(responseJson), Effect.flatMap(neonEndpoints));
  if (
    !Arr.some(
      result.endpoints,
      (endpoint) =>
        endpoint.host === database.hostname &&
        endpoint.branch_id === options.branch &&
        endpoint.type === "read_write",
    )
  ) {
    return yield* failure("Migration database is outside the configured Neon snapshot branch");
  }
});

const checkResend = Effect.fn(function* () {
  const enabled = yield* config(
    Config.Boolean("KVITBIT_MANAGE_RESEND_DOMAIN").pipe(Config.withDefault(false)),
  );
  if (!enabled) return;
  const name = yield* config(Config.String("KVITBIT_MAIL_DOMAIN"));
  const observed = yield* observeResendDomain(name).pipe(
    Effect.mapError((error) => failure(error.message)),
  );
  if (observed?.status !== "verified") {
    return yield* failure("Managed Resend sending domain is missing or unverified");
  }
});

const checkGitHub = Effect.fn(function* (target: CloudRunTarget, shell: typeof command) {
  const repository = yield* config(
    Config.String("KVITBIT_MANAGED_GITHUB_REPO").pipe(Config.withDefault("")),
  );
  if (repository === "") return;
  if (!repositoryPattern.test(repository)) return yield* failure("Invalid GitHub repository");
  const variables = {
    GCP_PROJECT_ID: target.project,
    GCP_REGION: target.region,
    GCP_PROJECT_NUMBER: yield* config(Config.String("KVITBIT_GCP_PROJECT_NUMBER")),
    GCP_ZONE: yield* config(Config.String("KVITBIT_GCP_ZONE")),
    ALCHEMY_STATE_BUCKET: yield* config(Config.String("KVITBIT_ALCHEMY_STATE_BUCKET")),
  };
  for (const [name, expected] of Record.toEntries(variables)) {
    const observed = yield* shell([
      "gh",
      "api",
      "--method",
      "GET",
      `repos/${repository}/actions/variables/${name}`,
    ]).pipe(Effect.flatMap(json), Effect.flatMap(githubVariable));
    if (observed.value !== expected)
      return yield* failure(`GitHub variable ${name} differs from release configuration`);
  }
});

export const checkConsoleDrift = Effect.fn(function* (
  target: CloudRunTarget,
  zones: string,
  readers: DriftReaders = driftReaders,
) {
  yield* checkDns(
    target.project,
    Arr.filter(Arr.map(Str.split(zones, ","), Str.trim), (domain) => domain !== ""),
    readers,
  );
  yield* checkOAuth(target, readers.shell);
  yield* checkResend();
  yield* checkGitHub(target, readers.shell);
});
