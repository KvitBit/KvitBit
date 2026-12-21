import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import type { ReleaseError, ReleaseManifest } from "./ledger";
import type { AlchemyPort, ConvergencePort } from "./orchestrator";
import { type CommandRunner, config, failure, makeCommand } from "./support";

const RELEASE_INPUT_KEYS: ReadonlyArray<string> = [
  "CLOUDFLARE_ACCOUNT_ID",
  "KVITBIT_ALERT_EMAIL",
  "KVITBIT_ANDROID_ASSETLINKS_SHA256",
  "KVITBIT_APP_ORIGIN",
  "KVITBIT_BANK_MAIL_DOMAIN",
  "KVITBIT_BLOB_DRIVER",
  "KVITBIT_BOT_PROTECTION_MODE",
  "KVITBIT_DNS_ZONES",
  "KVITBIT_EDGE_DOMAINS",
  "KVITBIT_EDGE_PROVIDER",
  "KVITBIT_EDGE_RESTRICT_DIRECT_INGRESS",
  "KVITBIT_EDGE_STATIC_CDN",
  "KVITBIT_EDGE_WAF_PREVIEW",
  "KVITBIT_EMAIL_FROM",
  "KVITBIT_EMAIL_MODE",
  "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
  "KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET",
  "KVITBIT_ENABLE_CHATGPT_OAUTH_SECRETS",
  "KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET",
  "KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS",
  "KVITBIT_ENABLE_GITLAB_OAUTH_SECRETS",
  "KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET",
  "KVITBIT_ENABLE_RESEND_SECRET",
  "KVITBIT_ENABLE_SECRETS_KEYS_SECRET",
  "KVITBIT_ENABLE_SMTP_SECRET",
  "KVITBIT_ENABLE_TURBO_CACHE",
  "KVITBIT_FEEDBACK_GITHUB_REPO",
  "KVITBIT_FEEDBACK_OWNER_EMAILS",
  "KVITBIT_MAIL_ALIASES",
  "KVITBIT_MAIL_APEX_SPF_TXT",
  "KVITBIT_MAIL_ARCHIVE_BUCKET",
  "KVITBIT_MAIL_CIDR",
  "KVITBIT_MAIL_DMARC_TXT",
  "KVITBIT_MAIL_DOMAIN",
  "KVITBIT_MAIL_FORWARD_FROM",
  "KVITBIT_MAIL_FORWARD_TO",
  "KVITBIT_MAIL_MX_HOST",
  "KVITBIT_MAIL_REGION",
  "KVITBIT_MAIL_RELAY_MODE",
  "KVITBIT_MAIL_RESEND_DKIM_TXT",
  "KVITBIT_MAIL_RESEND_SEND_MX",
  "KVITBIT_MAIL_RESEND_SEND_SPF_TXT",
  "KVITBIT_MAIL_ZONE",
  "KVITBIT_MANAGE_RESEND_DOMAIN",
  "KVITBIT_POSTHOG_HOST",
  "KVITBIT_POSTHOG_KEY",
  "KVITBIT_PUSH_MODE",
  "KVITBIT_RUNNER_COUNT",
  "KVITBIT_RUNNER_MACHINE_TYPE",
  "KVITBIT_SECRETS_ACTIVE_KID",
  "KVITBIT_SERVER_MAX_INSTANCES",
  "KVITBIT_SERVER_MIN_INSTANCES",
  "KVITBIT_SHARE_KEY_VERSION",
  "KVITBIT_TRUSTED_PROXY_HOPS",
  "KVITBIT_TURBO_CACHE_IMAGE",
  "KVITBIT_TURBO_CACHE_MAX_INSTANCES",
  "KVITBIT_TURBO_CACHE_TTL_DAYS",
];

const releaseInputs = new Set<string>(RELEASE_INPUT_KEYS);
const sealKey = "configSha256";
// Only releases sealed before the foundation/workload stack split record this key. Current code
// would replay their image with new wiring, and their fingerprint no longer matches.
const preSplitKey = "replayInputsVersion";
const preSplitVersions = new Set(["1", "2"]);
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const revisionPattern = /^[a-z][a-z0-9-]{0,62}$/;
const releaseIdPattern = /^[a-zA-Z0-9_-]{1,60}$/;
const recordedKeys = new Set<string>([...RELEASE_INPUT_KEYS, sealKey, preSplitKey]);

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
  if (Arr.some(Record.keys(release.inputs), (key) => !recordedKeys.has(key))) {
    return yield* failure("Release manifest contains an unsupported input");
  }
  const version = release.inputs[preSplitKey];
  if (version !== undefined && !preSplitVersions.has(version)) {
    return yield* failure("Release manifest contains an unsupported replay input version");
  }
});

const replayInputs = (release: ReleaseManifest) =>
  Record.filter(release.inputs, (_, key) => releaseInputs.has(key));

const replayKeys = (release: ReleaseManifest) =>
  new Set(
    Arr.filter(
      RELEASE_INPUT_KEYS,
      (key) => key !== "CLOUDFLARE_ACCOUNT_ID" || release.inputs[key] !== undefined,
    ),
  );

export const releaseReplayConfig = Effect.fn(function* (release: ReleaseManifest) {
  const ambient = yield* ConfigProvider.ConfigProvider;
  const keys = replayKeys(release);
  const pinned = ConfigProvider.fromEnv({ env: replayInputs(release) });
  return ConfigProvider.make((path) => {
    const key = path[0];
    const provider = keys.has(String(key)) ? pinned : ambient;
    return provider.load(path);
  });
});

export const makeAlchemyRelease = Effect.fn(function* (stage: string) {
  const shell = yield* makeCommand();
  const seal = Effect.fn(function* (release: ReleaseManifest) {
    yield* validateManifest(release);
    if (isPreSplitManifest(release)) {
      return yield* failure("Release manifest draft must not record a replay input version");
    }
    if (release.inputs[sealKey] !== undefined) {
      return yield* failure("Release manifest already records its configuration fingerprint");
    }
    const ambient = yield* Config.all(
      Record.fromEntries(
        Arr.map(RELEASE_INPUT_KEYS, (key) => [key, Config.option(Config.String(key))] as const),
      ),
    ).pipe(Effect.mapError(() => failure("Could not read release settings")));
    const recorded = {
      ...release,
      inputs: { ...Record.getSomes(ambient), ...release.inputs },
    };
    const fingerprint = yield* runRelease(shell, stage, "seal", recorded, recorded, false);
    if (!digestPattern.test(fingerprint)) {
      return yield* failure("Alchemy returned an invalid release configuration fingerprint");
    }
    return { ...recorded, inputs: { ...recorded.inputs, [sealKey]: fingerprint } };
  });

  const verify = (release: ReleaseManifest) => verifyRelease(shell, stage, release);

  const port: AlchemyPort & {
    readonly preflight: AlchemyPort["stage"];
    readonly seal: (release: ReleaseManifest) => Effect.Effect<ReleaseManifest, ReleaseError>;
    readonly verify: (release: ReleaseManifest) => Effect.Effect<void, ReleaseError>;
  } = {
    seal,
    verify,
    preflight: Effect.fn(function* (candidate, active) {
      const current = releaseEdgeProvider(active);
      const next = releaseEdgeProvider(candidate);
      if (current !== next && !(yield* edgeCutoverEnabled)) {
        return yield* failure("Changing the edge provider requires an explicit edge cutover");
      }
      if (
        current === "cloudflare" &&
        active.inputs["CLOUDFLARE_ACCOUNT_ID"] !== candidate.inputs["CLOUDFLARE_ACCOUNT_ID"]
      ) {
        return yield* failure("Keep the serving Cloudflare account configured through cutback");
      }
      yield* verify(active);
      yield* runRelease(shell, stage, "plan", candidate, active, true);
    }),
    stage: (candidate, active) =>
      runRelease(shell, stage, "apply", candidate, active, true).pipe(Effect.asVoid),
    adopt: (release) =>
      runRelease(shell, stage, "adopt", release, release, false).pipe(Effect.asVoid),
    activate: (release) =>
      runRelease(shell, stage, "apply", release, release, false).pipe(Effect.asVoid),
  };
  return port;
});

const edgeCutoverEnabled = config(
  Config.Boolean("KVITBIT_EDGE_CUTOVER").pipe(Config.withDefault(false)),
);

// The serving release stays checkable as `active` after the split; only its replay is skipped.
const verifyRelease = Effect.fn(function* (
  shell: CommandRunner,
  stage: string,
  release: ReleaseManifest,
) {
  if (!isPreSplitManifest(release)) {
    return yield* Effect.asVoid(runRelease(shell, stage, "verify", release, release, false));
  }
  yield* validateManifest(release);
  yield* Console.error(`${preSplitNotice(release)}; replay verification is skipped`);
});

const runRelease = Effect.fn(function* (
  shell: CommandRunner,
  stage: string,
  action: "seal" | "verify" | "plan" | "apply" | "adopt",
  release: ReleaseManifest,
  active: ReleaseManifest,
  staged: boolean,
) {
  yield* validateManifest(release);
  yield* validateManifest(active);
  // `active` only supplies the serving revision and edge settings, so it may predate the split.
  if (isPreSplitManifest(release)) {
    return yield* failure(`${preSplitNotice(release)}; deploy a new release instead`);
  }
  if (staged && release.revision === active.revision) {
    return yield* failure("Candidate and active revisions must differ");
  }
  const seal = release.inputs[sealKey];
  if (action !== "seal" && (seal === undefined || !digestPattern.test(seal))) {
    return yield* failure("Release manifest must record its effective configuration fingerprint");
  }
  const cutover = yield* edgeCutoverEnabled;
  const edgeActivation = cutover && !staged && action === "apply";
  const refreshedToken = cutover
    ? {
        GOOGLE_ACCESS_TOKEN: yield* shell(["gcloud", "auth", "print-access-token"], {
          cwd: new URL("../../", import.meta.url).pathname,
          label: "Refresh GCP access token",
        }),
      }
    : {};
  const envOverrides = {
    ...replayInputs(release),
    ...servingCloudflareAccount(release, active, staged),
    ...refreshedToken,
    CI: "true",
    NO_COLOR: "1",
    KVITBIT_STAGE: stage,
    KVITBIT_IMAGE_DIGEST: release.imageDigest,
    KVITBIT_SERVER_REVISION: release.revision,
    KVITBIT_SERVER_ACTIVE_REVISION: active.revision,
    KVITBIT_SERVER_STAGED_REVISION: staged ? release.revision : "",
    KVITBIT_STAGED_SERVING_EDGE_PROVIDER: staged ? releaseEdgeProvider(active) : "",
    KVITBIT_STAGED_RESTRICT_DIRECT_INGRESS: staged
      ? presentOr(
          Option.getOrUndefined(Record.get(active.inputs, "KVITBIT_EDGE_RESTRICT_DIRECT_INGRESS")),
          "true",
        )
      : "",
  } satisfies Record<string, string>;
  return yield* shell(
    [
      "bun",
      "--no-env-file",
      "src/release/native-release.ts",
      action,
      stage,
      seal ?? "",
      edgeActivation ? releaseEdgeProvider(release) : "",
      "--env-file=/dev/null",
    ],
    {
      cwd: new URL("../../", import.meta.url).pathname,
      unsetEnv: replayKeys(release),
      envOverrides,
      label: releaseLabel(action, staged),
      // Alchemy logs to stdout. Echoed lines go to stderr, as the CLI's stdout carries manifests.
      diagnosticStdout: true,
    },
  );
});

// Stage and activate both apply; name them apart so a failure says which one ran.
const releaseLabel = (action: string, staged: boolean) =>
  `Alchemy release ${action === "apply" ? `${staged ? "stage" : "activate"} ` : ""}${action}`;

const presentOr = (value: string | undefined, fallback: string) => {
  const trimmed = Str.trim(value ?? "");
  return trimmed === "" ? fallback : trimmed;
};

/** A release sealed before the Alchemy stack split: it can serve, and can never be replayed. */
export const isPreSplitManifest = (release: ReleaseManifest) =>
  release.inputs[preSplitKey] !== undefined;

/**
 * Rolling back to a pre-split release restores only its server revision. Runners keep the
 * attempted release's image, as during staging, until the next deploy replaces them.
 */
export const withPreSplitRollback = <Port extends AlchemyPort>(ports: {
  readonly alchemy: Port;
  readonly convergence: ConvergencePort;
  readonly restoreTraffic: (release: ReleaseManifest) => Effect.Effect<void, ReleaseError>;
}) => ({
  alchemy: {
    ...ports.alchemy,
    activate: (release: ReleaseManifest) =>
      isPreSplitManifest(release)
        ? Console.error(`${preSplitNotice(release)}; restoring its Cloud Run revision only`).pipe(
            Effect.andThen(ports.restoreTraffic(release)),
          )
        : ports.alchemy.activate(release),
  },
  convergence: {
    verify: (release: ReleaseManifest) =>
      isPreSplitManifest(release)
        ? Console.error(`${preSplitNotice(release)}; runner convergence is not checked`)
        : ports.convergence.verify(release),
  },
});

const preSplitNotice = (release: ReleaseManifest) =>
  `Release ${release.releaseId} was sealed before the Alchemy stack split and cannot be replayed`;

export const releaseEdgeProvider = (release: ReleaseManifest) =>
  presentOr(Option.getOrUndefined(Record.get(release.inputs, "KVITBIT_EDGE_PROVIDER")), "gcp");

const servingCloudflareAccount = (
  release: ReleaseManifest,
  active: ReleaseManifest,
  staged: boolean,
): Readonly<Record<string, string>> => {
  if (
    !staged ||
    releaseEdgeProvider(release) !== "gcp" ||
    releaseEdgeProvider(active) !== "cloudflare"
  ) {
    return {};
  }
  return { CLOUDFLARE_ACCOUNT_ID: active.inputs["CLOUDFLARE_ACCOUNT_ID"] ?? "" };
};
