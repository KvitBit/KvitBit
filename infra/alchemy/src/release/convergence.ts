import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { KVITBIT_PROD_DEFAULTS } from "../config";
import type { CloudRunTarget } from "./cloud-run";
import type { ConvergencePort } from "./orchestrator";
import { type CommandRunner, config, decode, failure, json, makeCommand } from "./support";

class StaleAcknowledgement extends Schema.TaggedError<
  StaleAcknowledgement,
  { readonly brand: unique symbol }
>()("StaleAcknowledgement", {}) {}

const whitespace = /\s+/;

const instanceMetadata = decode(
  Schema.Struct({
    status: Schema.String,
    metadata: Schema.Struct({
      items: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })),
    }),
  }),
  "Invalid Compute Engine instance metadata",
);

type ConvergenceTarget = CloudRunTarget & { readonly shell?: CommandRunner };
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

const instance = Effect.fn(function* (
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
  const recheck = probe.pipe(Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 35 }));
  const verify = mailbox
    ? recheck
    : probe.pipe(
        Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 35 }),
        // This port is called by release staging, promotion, and rollback.
        Effect.catchTag("StaleAcknowledgement", () =>
          shell(["gcloud", "compute", "instances", "reset", name, ...flags, "--quiet"]).pipe(
            Effect.andThen(recheck),
          ),
        ),
      );
  yield* verify.pipe(
    Effect.catchTag("StaleAcknowledgement", () =>
      failure(`Release target has not converged on ${name}`),
    ),
  );
});

const verifyRunnerInventory = Effect.fn(function* (target: BoundConvergenceTarget, zone: string) {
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
  const countText = yield* config(
    Config.String("KVITBIT_RUNNER_COUNT").pipe(Config.withDefault("")),
  );
  const count = Str.trim(countText) === "" ? KVITBIT_PROD_DEFAULTS.runnerCount : Number(countText);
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

export const makeConvergence = Effect.fn(function* (target: ConvergenceTarget) {
  const bound: BoundConvergenceTarget = {
    ...target,
    shell: target.shell ?? (yield* makeCommand()),
  };
  const port: ConvergencePort = {
    verify: Effect.fn(function* (release) {
      const zone = yield* config(Config.String("KVITBIT_GCP_ZONE"));
      const configured = yield* verifyRunnerInventory(bound, zone);
      yield* Effect.forEach(
        configured,
        (name) => instance(bound, name, zone, false, release.imageDigest),
        {
          concurrency: 4,
          discard: true,
        },
      );
      const mailDomain =
        release.inputs["KVITBIT_MAIL_DOMAIN"] ??
        (yield* config(Config.String("KVITBIT_MAIL_DOMAIN").pipe(Config.withDefault(""))));
      if (mailDomain !== "") {
        const mailZone =
          release.inputs["KVITBIT_MAIL_ZONE"] ??
          (yield* config(
            Config.String("KVITBIT_MAIL_ZONE").pipe(Config.withDefault("us-east1-b")),
          ));
        yield* instance(
          bound,
          `kvitbit-${bound.stage}-mail-ingress`,
          mailZone || "us-east1-b",
          true,
          release.imageDigest,
        );
      }
    }),
  };
  return port;
});
