import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import type { ReleaseError, ReleaseManifest } from "./ledger";
import type { AlchemyPort } from "./orchestrator";
import { type CommandRunner, config, failure, makeCommand } from "./support";

const expandedInputs = [
  "CLOUDFLARE_ACCOUNT_ID",
  "KVITBIT_ALERT_EMAIL",
  "KVITBIT_ANDROID_ASSETLINKS_SHA256",
  "KVITBIT_BANK_MAIL_DOMAIN",
  "KVITBIT_BLOB_DRIVER",
  "KVITBIT_BOT_PROTECTION_MODE",
  "KVITBIT_EDGE_RESTRICT_DIRECT_INGRESS",
  "KVITBIT_EDGE_STATIC_CDN",
  "KVITBIT_EDGE_WAF_PREVIEW",
  "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
  "KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET",
  "KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET",
  "KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET",
  "KVITBIT_ENABLE_RESEND_SECRET",
  "KVITBIT_ENABLE_SECRETS_KEYS_SECRET",
  "KVITBIT_ENABLE_SMTP_SECRET",
  "KVITBIT_ENABLE_TURBO_CACHE",
  "KVITBIT_FEEDBACK_GITHUB_REPO",
  "KVITBIT_FEEDBACK_OWNER_EMAILS",
  "KVITBIT_POSTHOG_HOST",
  "KVITBIT_POSTHOG_KEY",
  "KVITBIT_SECRETS_ACTIVE_KID",
  "KVITBIT_SHARE_KEY_VERSION",
  "KVITBIT_TRUSTED_PROXY_HOPS",
  "KVITBIT_TURBO_CACHE_IMAGE",
  "KVITBIT_TURBO_CACHE_MAX_INSTANCES",
  "KVITBIT_TURBO_CACHE_TTL_DAYS",
] as const;

const originalInputs = [
  "KVITBIT_APP_ORIGIN",
  "KVITBIT_MAIL_ARCHIVE_BUCKET",
  "KVITBIT_MANAGE_RESEND_DOMAIN",
  "KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS",
  "KVITBIT_ENABLE_GITLAB_OAUTH_SECRETS",
  "KVITBIT_ENABLE_CHATGPT_OAUTH_SECRETS",
  "KVITBIT_EDGE_DOMAINS",
  "KVITBIT_EDGE_PROVIDER",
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
] as const;

const releaseInputs = new Set<string>([...originalInputs, ...expandedInputs]);
const replayVersionKey = "replayInputsVersion";
const replayVersion = "2";
const sealKey = "configSha256";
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
  if (
    Arr.some(
      Record.keys(release.inputs),
      (key) => key !== sealKey && key !== replayVersionKey && !releaseInputs.has(key),
    )
  ) {
    return yield* failure("Release manifest contains an unsupported input");
  }
  const version = release.inputs[replayVersionKey];
  if (version !== undefined && version !== "1" && version !== replayVersion) {
    return yield* failure("Release manifest contains an unsupported replay input version");
  }
});

const replayInputs = (release: ReleaseManifest) =>
  Record.filter(release.inputs, (_, key) => releaseInputs.has(key));

// Older manifests sealed the newly pinned settings from the ambient deployment configuration.
const replayKeys = (release: ReleaseManifest) =>
  release.inputs[replayVersionKey] !== undefined
    ? new Set(
        Arr.filter(
          [...releaseInputs],
          (key) => key !== "CLOUDFLARE_ACCOUNT_ID" || release.inputs[key] !== undefined,
        ),
      )
    : new Set<string>([
        ...originalInputs,
        ...Arr.filter(expandedInputs, (key) => release.inputs[key] !== undefined),
      ]);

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
    if (release.inputs[sealKey] !== undefined) {
      return yield* failure("Release manifest already records its configuration fingerprint");
    }
    const ambient = yield* Config.all(
      Record.fromEntries(
        Arr.map([...releaseInputs], (key) => [key, Config.option(Config.String(key))]),
      ),
    ).pipe(Effect.mapError(() => failure("Could not read release settings")));
    const recorded = {
      ...release,
      inputs: { ...Record.getSomes(ambient), ...release.inputs, [replayVersionKey]: replayVersion },
    };
    const fingerprint = yield* runRelease(shell, stage, "seal", recorded, recorded, false);
    if (!digestPattern.test(fingerprint)) {
      return yield* failure("Alchemy returned an invalid release configuration fingerprint");
    }
    return { ...recorded, inputs: { ...recorded.inputs, [sealKey]: fingerprint } };
  });

  const verify = (release: ReleaseManifest) =>
    runRelease(shell, stage, "verify", release, release, false).pipe(Effect.asVoid);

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
  if (staged && release.revision === active.revision) {
    return yield* failure("Candidate and active revisions must differ");
  }
  const seal = release.inputs[sealKey];
  if (action !== "seal" && (seal === undefined || !digestPattern.test(seal))) {
    return yield* failure("Release manifest must record its effective configuration fingerprint");
  }
  const cutover = yield* edgeCutoverEnabled;
  const edgeActivation = cutover && !staged && action === "apply";
  const overrides = Arr.map(
    Record.toEntries({
      ...replayInputs(release),
      ...servingCloudflareAccount(release, active, staged),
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
            Option.getOrUndefined(
              Record.get(active.inputs, "KVITBIT_EDGE_RESTRICT_DIRECT_INGRESS"),
            ),
            "true",
          )
        : "",
    }),
    ([key, value]) => `${key}=${value}`,
  );
  return yield* shell(
    [
      "env",
      ...Arr.flatMap([...replayKeys(release)], (key) => ["-u", key]),
      ...overrides,
      ...(cutover ? refreshGoogleToken : []),
      "bun",
      "--no-env-file",
      "src/release/native-release.ts",
      action,
      stage,
      seal ?? "",
      edgeActivation ? releaseEdgeProvider(release) : "",
      release.inputs[replayVersionKey] === replayVersion ? "shared" : "runner-only",
      "--env-file=/dev/null",
    ],
    {
      cwd: new URL("../../", import.meta.url).pathname,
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

export const releaseEdgeProvider = (release: ReleaseManifest) =>
  presentOr(Option.getOrUndefined(Record.get(release.inputs, "KVITBIT_EDGE_PROVIDER")), "gcp");

// The cutover smoke can outlive the access token minted at job startup.
const refreshGoogleToken = [
  "bash",
  "-ec",
  'GOOGLE_ACCESS_TOKEN="$(gcloud auth print-access-token)"; export GOOGLE_ACCESS_TOKEN; exec "$@"',
  "kvitbit-alchemy",
];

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
