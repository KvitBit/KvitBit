import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import type { ReleaseManifest } from "./ledger";
import type { AlchemyPort } from "./orchestrator";
import { gateDeploymentPlan } from "./plan-gate";
import { command, failure } from "./support";

const releaseInputs = new Set([
  "KVITBIT_APP_ORIGIN",
  "KVITBIT_EDGE_DOMAINS",
  "KVITBIT_DNS_ZONES",
  "KVITBIT_RUNNER_COUNT",
  "KVITBIT_MAIL_DOMAIN",
  "KVITBIT_MAIL_ZONE",
  "KVITBIT_MAIL_REGION",
  "KVITBIT_MAIL_CIDR",
  "KVITBIT_MAIL_MX_HOST",
  "KVITBIT_MAIL_FORWARD_TO",
  "KVITBIT_MAIL_FORWARD_FROM",
  "KVITBIT_MAIL_ALIASES",
  "KVITBIT_MAIL_RELAY_MODE",
  "KVITBIT_MAIL_RESEND_DKIM_TXT",
  "KVITBIT_MAIL_RESEND_SEND_MX",
  "KVITBIT_MAIL_RESEND_SEND_SPF_TXT",
  "KVITBIT_MAIL_APEX_SPF_TXT",
  "KVITBIT_MAIL_DMARC_TXT",
  "KVITBIT_RUNNER_MACHINE_TYPE",
  "KVITBIT_SERVER_MIN_INSTANCES",
  "KVITBIT_SERVER_MAX_INSTANCES",
  "KVITBIT_EMAIL_FROM",
  "KVITBIT_EMAIL_MODE",
]);

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const revisionPattern = /^[a-z][a-z0-9-]{0,62}$/;
const releaseIdPattern = /^[a-zA-Z0-9_-]{1,60}$/;

export const validateManifest = Effect.fn(function* (release: ReleaseManifest) {
  if (
    !(
      digestPattern.test(release.imageDigest) &&
      revisionPattern.test(release.revision) &&
      releaseIdPattern.test(release.releaseId)
    )
  ) {
    return yield* failure("Invalid release ID, image digest, or Cloud Run revision");
  }
  if (Arr.some(Record.keys(release.inputs), (key) => !releaseInputs.has(key))) {
    return yield* failure("Release manifest contains an unsupported input");
  }
});

export function makeAlchemyRelease(stage: string): AlchemyPort & {
  readonly preflight: AlchemyPort["stage"];
} {
  const run = Effect.fn(function* (
    action: "plan" | "deploy",
    release: ReleaseManifest,
    active: ReleaseManifest,
    staged: boolean,
  ) {
    yield* validateManifest(release);
    yield* validateManifest(active);
    if (staged && release.revision === active.revision) {
      return yield* failure("Candidate and active revisions must differ");
    }
    const overrides = Arr.map(
      Record.toEntries({
        ...release.inputs,
        CI: "true",
        NO_COLOR: "1",
        KVITBIT_IMAGE_DIGEST: release.imageDigest,
        KVITBIT_SERVER_REVISION: release.revision,
        KVITBIT_SERVER_ACTIVE_REVISION: active.revision,
        KVITBIT_SERVER_STAGED_REVISION: staged ? release.revision : "",
      }),
      ([key, value]) => `${key}=${value}`,
    );
    const args = ["env", ...overrides, "bunx", "alchemy", action, "--stage", stage] as const;
    return yield* command(action === "deploy" ? [...args, "--yes"] : args, {
      cwd: new URL("../../", import.meta.url).pathname,
      label: `Alchemy ${action}`,
    });
  });

  const preflight = Effect.fn(function* (candidate: ReleaseManifest, active: ReleaseManifest) {
    const keys = Record.keys(candidate.inputs);
    if (
      keys.length !== Record.keys(active.inputs).length ||
      Arr.some(keys, (key) => !Record.has(active.inputs, key))
    ) {
      return yield* failure("Candidate and active manifests must record the same release settings");
    }
    const plan = yield* run("plan", candidate, active, true);
    yield* gateDeploymentPlan(plan);
  });

  const apply = (release: ReleaseManifest, active: ReleaseManifest, staged: boolean) =>
    run("plan", release, active, staged).pipe(
      Effect.flatMap(gateDeploymentPlan),
      Effect.andThen(run("deploy", release, active, staged)),
      Effect.asVoid,
    );

  return {
    preflight,
    stage: (candidate, active) => apply(candidate, active, true),
    activate: (release) => apply(release, release, false),
  };
}
