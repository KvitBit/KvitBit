import { resolveNs } from "node:dns/promises";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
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
const resendDomain = decode(
  Schema.Struct({ name: Schema.String, status: Schema.String }),
  "Invalid Resend domain data",
);
const githubVariable = decode(
  Schema.Struct({ value: Schema.String }),
  "Invalid GitHub variable data",
);

const trailingDot = /\.$/;
const repositoryPattern = /^[\w.-]+\/[\w.-]+$/;
const normalize = (name: string) => Str.replace(Str.toLowerCase(name), trailingDot, "");
const nsSet = (names: readonly string[]) => Arr.join(Arr.map(names, normalize).sort(), ",");

const checkDns = Effect.fn(function* (project: string, domains: readonly string[]) {
  if (domains.length === 0) return;
  const zones = yield* command([
    "gcloud",
    "dns",
    "managed-zones",
    "list",
    "--project",
    project,
    "--format=json",
  ]).pipe(Effect.flatMap(json), Effect.flatMap(dnsZones));
  yield* Effect.forEach(
    domains,
    Effect.fn(function* (domain) {
      const observed = yield* Effect.tryPromise({
        try: () => resolveNs(domain),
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

const checkOAuth = (target: CloudRunTarget) =>
  Effect.forEach(
    ["github", "gitlab", "chatgpt"],
    Effect.fn(function* (provider) {
      const enabled = yield* config(
        Config.Boolean(`KVITBIT_ENABLE_${Str.toUpperCase(provider)}_OAUTH_SECRETS`).pipe(
          Config.withDefault(false),
        ),
      );
      if (!enabled) return;
      for (const suffix of ["id", "secret"]) {
        const secret = `kvitbit-${target.stage}-${provider}-client-${suffix}`;
        const state = yield* command([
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

export const checkNeon = Effect.fn(function* (project: string, branch: string, apiKey: string) {
  const observed = yield* request(
    `https://console.neon.tech/api/v2/projects/${encodeURIComponent(project)}/branches/${encodeURIComponent(branch)}`,
    { headers: { Authorization: `Bearer ${apiKey}` } },
  ).pipe(Effect.flatMap(responseJson), Effect.flatMap(neonBranch));
  if (
    observed.branch.id !== branch ||
    !observed.branch.default ||
    observed.branch.name !== "main"
  ) {
    return yield* failure("Neon production branch differs from the declared default main branch");
  }
});

const checkResend = Effect.fn(function* () {
  const id = yield* config(Config.String("KVITBIT_RESEND_DOMAIN_ID").pipe(Config.withDefault("")));
  if (id === "") return;
  const key = yield* config(Config.String("RESEND_API_KEY"));
  const expected = yield* config(Config.String("KVITBIT_RESEND_DOMAIN"));
  const observed = yield* request(`https://api.resend.com/domains/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${key}` },
  }).pipe(Effect.flatMap(responseJson), Effect.flatMap(resendDomain));
  if (observed.name !== expected || observed.status !== "verified") {
    return yield* failure("Resend sending domain differs from the verified release configuration");
  }
});

const checkGitHub = Effect.fn(function* (target: CloudRunTarget) {
  const repository = yield* config(
    Config.String("KVITBIT_MANAGED_GITHUB_REPO").pipe(Config.withDefault("")),
  );
  if (repository === "") return;
  if (!repositoryPattern.test(repository)) return yield* failure("Invalid GitHub repository");
  const variables = { GCP_PROJECT_ID: target.project, GCP_REGION: target.region };
  for (const [name, expected] of Record.toEntries(variables)) {
    const observed = yield* command([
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

export const checkConsoleDrift = Effect.fn(function* (target: CloudRunTarget, zones: string) {
  yield* checkDns(
    target.project,
    Arr.filter(Arr.map(Str.split(zones, ","), Str.trim), (domain) => domain !== ""),
  );
  yield* checkOAuth(target);
  yield* checkResend();
  yield* checkGitHub(target);
});
