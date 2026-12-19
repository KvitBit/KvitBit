/**
 * Read-only VM convergence verification and separate explicit VM remediation (`L-27`).
 *
 * `ConvergencePort.verify` is strictly read-only: it never resets Compute Engine instances and
 * reads runner count from `release.inputs["KVITBIT_RUNNER_COUNT"]` rather than ambient env.
 * Operators or explicit remediation workflows invoke `remediateRunnerInstance` separately.
 */

import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { KVITBIT_PROD_DEFAULTS } from "../config";
import type { CloudRunTarget } from "./cloud-run";
import type { ReleaseError, ReleaseManifest } from "./ledger";
import type { ConvergencePort } from "./orchestrator";
import { type CommandRunner, config, decode, failure, json, makeCommand } from "./support";

class StaleAcknowledgement extends Schema.TaggedError<
  StaleAcknowledgement,
  { readonly brand: unique symbol }
>()("StaleAcknowledgement", {}) {}

const whitespace = /\s+/;
const digitsOnlyPattern = /^\d+$/;

const instanceMetadata = decode(
  Schema.Struct({
    status: Schema.String,
    metadata: Schema.Struct({
      items: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })),
    }),
  }),
  "Invalid Compute Engine instance metadata",
);

export type ConvergenceTarget = CloudRunTarget & { readonly shell?: CommandRunner };
type BoundConvergenceTarget = CloudRunTarget & { readonly shell: CommandRunner };

const describeTarget = Effect.fn(
  function* (
    target: BoundConvergenceTarget,
    name: string,
    zone: string,
    mailbox: boolean,
    digest: string,
  ) {
    const flags = ["--project", target.project, "--zone", zone] as const;
    const { shell } = target;
    const { metadata, status } = yield* shell([
      "gcloud",
      "compute",
      "instances",
      "describe",
      name,
      ...flags,
      "--format=json(status,metadata.items)",
    ]).pipe(Effect.flatMap(json), Effect.flatMap(instanceMetadata));
    const values = new Map(Arr.map(metadata.items, ({ key, value }) => [key, value] as const));
    const keys = mailbox
      ? ["kvitbit-mail-image-digest", "kvitbit-mail-config-sha", "kvitbit-mail-script-sha"]
      : ["kvitbit-worker-config-sha"];
    const expected = Arr.map(keys, (key) => values.get(key) ?? "");
    if (
      status !== "RUNNING" ||
      Arr.some(expected, (value) => value === "") ||
      (!mailbox && values.get("kvitbit-image-digest") !== digest)
    ) {
      return yield* failure(`Incomplete release metadata on ${name}`);
    }

    return Arr.join(mailbox ? expected : [digest, ...expected], "|");
  },
  Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 17 }),
);

const probeInstance = Effect.fn("Convergence.probeInstance")(function* (
  target: BoundConvergenceTarget,
  name: string,
  zone: string,
  mailbox: boolean,
  digest: string,
) {
  const flags = ["--project", target.project, "--zone", zone] as const;
  const { shell } = target;
  const expected = yield* describeTarget(target, name, zone, mailbox, digest);
  const probe = shell([
    "gcloud",
    "compute",
    "instances",
    "get-guest-attributes",
    name,
    ...flags,
    mailbox ? "--query-path=kvitbit/mail-active-target" : "--query-path=kvitbit/active-target",
    "--format=value(value)",
  ]).pipe(
    Effect.flatMap((observed) =>
      observed === expected ? Effect.void : Effect.fail(StaleAcknowledgement.make({})),
    ),
  );
  yield* probe.pipe(
    Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 35 }),
    Effect.catchTag("StaleAcknowledgement", () =>
      failure(`Release target has not converged on ${name}`),
    ),
  );
});

const configuredRunnerCount = (release: ReleaseManifest): Effect.Effect<number, ReleaseError> => {
  const raw = Str.trim(release.inputs["KVITBIT_RUNNER_COUNT"] ?? "");
  if (raw === "") return Effect.succeed(KVITBIT_PROD_DEFAULTS.runnerCount);
  if (!digitsOnlyPattern.test(raw)) {
    return Effect.fail(failure(`Invalid KVITBIT_RUNNER_COUNT '${raw}' in release manifest`));
  }
  const count = Number.parseInt(raw, 10);
  return count >= 1 && count <= 10
    ? Effect.succeed(count)
    : Effect.fail(failure(`KVITBIT_RUNNER_COUNT '${raw}' in release manifest must be 1..10`));
};

const verifyRunnerInventory = Effect.fn("Convergence.verifyRunnerInventory")(function* (
  target: BoundConvergenceTarget,
  zone: string,
  release: ReleaseManifest,
) {
  const { shell } = target;
  const names = yield* shell([
    "gcloud",
    "compute",
    "instances",
    "list",
    "--project",
    target.project,
    "--zones",
    zone,
    `--filter=labels.app=kvitbit AND labels.stage=${target.stage} AND labels.workload=runner`,
    "--format=value(name)",
  ]);
  const count = yield* configuredRunnerCount(release);
  const configured = Arr.makeBy(count, (index) => `kvitbit-${target.stage}-runner-${index}`);
  const deployed = names === "" ? [] : Str.split(names, whitespace);
  if (
    deployed.length !== configured.length ||
    Arr.some(configured, (name) => !Arr.contains(deployed, name))
  ) {
    return yield* failure("Deployed Kvitbit runners differ from the release configuration");
  }
  return configured;
});

/** Strictly read-only convergence verification for runners and optional mail ingress VM. */
export const makeConvergence = Effect.fn("Convergence.make")(function* (target: ConvergenceTarget) {
  const bound: BoundConvergenceTarget = {
    ...target,
    shell: target.shell ?? (yield* makeCommand()),
  };
  const port: ConvergencePort = {
    verify: Effect.fn("Convergence.verify")(function* (release) {
      const zone = yield* config(Config.String("KVITBIT_GCP_ZONE"));
      const configured = yield* verifyRunnerInventory(bound, zone, release);
      yield* Effect.forEach(
        configured,
        (name) => probeInstance(bound, name, zone, false, release.imageDigest),
        {
          concurrency: 4,
          discard: true,
        },
      );
      const mailDomain = release.inputs["KVITBIT_MAIL_DOMAIN"] ?? "";
      if (mailDomain !== "") {
        const mailZone = Str.trim(release.inputs["KVITBIT_MAIL_ZONE"] ?? "") || "us-east1-b";
        yield* probeInstance(
          bound,
          `kvitbit-${bound.stage}-mail-ingress`,
          mailZone,
          true,
          release.imageDigest,
        );
      }
    }),
  };
  return port;
});

/** Explicit mutating VM remediation kept strictly separate from read-only `ConvergencePort.verify`. */
export const remediateRunnerInstance = Effect.fn("Convergence.remediateRunnerInstance")(function* (
  target: ConvergenceTarget,
  params: {
    readonly instanceName: string;
    readonly zone: string;
    readonly imageDigest: string;
  },
) {
  const bound: BoundConvergenceTarget = {
    ...target,
    shell: target.shell ?? (yield* makeCommand()),
  };
  const flags = ["--project", bound.project, "--zone", params.zone] as const;
  yield* bound.shell([
    "gcloud",
    "compute",
    "instances",
    "reset",
    params.instanceName,
    ...flags,
    "--quiet",
  ]);
  yield* probeInstance(bound, params.instanceName, params.zone, false, params.imageDigest);
});
