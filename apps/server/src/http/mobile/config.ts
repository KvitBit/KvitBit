/**
 * Configuration for the mobile updates, Android releases, and App Links routes
 * (http-mcp-contracts section 5, board contract #929).
 */
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type KvitbitEnv, loadKvitbitEnv, loadValidatedAppOrigin } from "../../config-contract";

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Fn.flow(encodeJsonValue, Result.getOrThrow);

type MobileStorageConfig =
  | { readonly _tag: "local"; readonly dir: string }
  | {
      readonly _tag: "gcs";
      readonly bucket: string;
      readonly endpoint?: string | undefined;
    };

export interface MobileConfigValues {
  /** Public origin, no trailing slash (APP_ORIGIN). */
  readonly appOrigin: string;
  /** PEM private key for Expo Updates RSA-SHA256 signing (KVITBIT_MOBILE_UPDATES_SIGNING_KEY). */
  readonly signingKeyPem: Option.Option<Redacted.Redacted<string>>;
  /** Where mobile update manifests, assets, and Android releases are stored. */
  readonly storage: MobileStorageConfig;
  /** Uppercase colon-separated SHA-256 cert fingerprints for /.well-known/assetlinks.json. */
  readonly androidAssetLinksSha256: ReadonlyArray<string>;
}

export class MobileConfig extends Context.Service<MobileConfig, MobileConfigValues>()(
  "@kvitbit/server/http/mobile/config/MobileConfig",
) {}

const DEFAULT_BLOB_DIR = "/var/lib/kvitbit/blobs";

const hex64Pattern = /^[0-9a-fA-F]{64}$/;
const escapedNewline = /\\n/g;
const encodeString = Schema.encodeResult(Schema.fromJsonString(Schema.String));
const quote = (value: string): string =>
  Result.getOrThrowWith(encodeString(value), (error) => error);
const colonHexPattern = /^([0-9a-fA-F]{2}:){31}[0-9a-fA-F]{2}$/;

/**
 * Normalizes an Android signing certificate SHA-256 fingerprint to the uppercase colon-separated
 * form expected by `/.well-known/assetlinks.json` (`AA:BB:...`), or returns `undefined` if invalid.
 */
export const normalizeFingerprint = (raw: string): string | undefined => {
  const trimmed = Str.trim(raw);
  if (colonHexPattern.test(trimmed)) return Str.toUpperCase(trimmed);
  if (hex64Pattern.test(trimmed)) {
    const upper = Str.toUpperCase(trimmed);
    const pairs: Array<string> = [];
    for (let i = 0; i < upper.length; i += 2) {
      pairs.push(Str.slice(i, i + 2)(upper));
    }
    return Arr.join(pairs, ":");
  }
  return undefined;
};

const nonEmptyOption = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (value) => {
        const trimmed = Str.trim(value);
        return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
      }),
    ),
  );

const normalizePem = Str.replace(escapedNewline, "\n");

const configError = (message: string) =>
  new Config.ConfigError(new ConfigProvider.SourceError({ message }));

const makeMobileConfig = (input: Partial<MobileConfigValues> = {}): MobileConfigValues => ({
  appOrigin: new URL(input.appOrigin ?? "https://kvitbit.test").origin,
  signingKeyPem: input.signingKeyPem ?? Option.none(),
  storage: input.storage ?? { _tag: "local", dir: DEFAULT_BLOB_DIR },
  androidAssetLinksSha256: input.androidAssetLinksSha256 ?? [],
});

const failConfig = (message: string) => Effect.fail(configError(message));

interface MobileStorageSettings {
  readonly mobileBucket: string | undefined;
  readonly mobileDir: string | undefined;
  readonly blobDriver: string | undefined;
  readonly blobBucket: string | undefined;
  readonly blobDir: string | undefined;
  readonly gcsEndpoint: string | undefined;
}

const gcsStorage = (bucket: string, endpoint: string | undefined) =>
  Effect.succeed({ _tag: "gcs", bucket, endpoint } satisfies MobileStorageConfig);

const localStorage = (dir = DEFAULT_BLOB_DIR) =>
  Effect.succeed({ _tag: "local", dir } satisfies MobileStorageConfig);

const explicitGcsStorage = ({ blobBucket, gcsEndpoint }: MobileStorageSettings) =>
  blobBucket === undefined
    ? failConfig("KVITBIT_BLOB_BUCKET is required when KVITBIT_BLOB_DRIVER=gcs")
    : gcsStorage(blobBucket, gcsEndpoint);

const productionMobileStorage = (settings: MobileStorageSettings) => {
  const { blobDriver, mobileBucket, blobBucket, gcsEndpoint } = settings;
  if (blobDriver !== undefined && blobDriver !== "gcs") {
    return failConfig(
      `Non-production KVITBIT_BLOB_DRIVER=${encodeJson(blobDriver)} is forbidden in production`,
    );
  }
  if (mobileBucket !== undefined) return gcsStorage(mobileBucket, gcsEndpoint);
  if (blobDriver === "gcs" && blobBucket !== undefined) {
    return gcsStorage(blobBucket, gcsEndpoint);
  }
  return failConfig(
    "KVITBIT_MOBILE_STORAGE_BUCKET (or KVITBIT_BLOB_DRIVER=gcs with KVITBIT_BLOB_BUCKET) is required when KVITBIT_ENV=production",
  );
};

const deployedMobileStorage = Effect.fnUntraced(function* (
  env: "staging" | "preview",
  settings: MobileStorageSettings,
) {
  const { blobDriver, mobileBucket, mobileDir, blobDir, gcsEndpoint } = settings;
  if (blobDriver !== undefined && blobDriver !== "gcs" && blobDriver !== "local") {
    return yield* failConfig(`Unsupported KVITBIT_BLOB_DRIVER: ${encodeJson(blobDriver)}`);
  }
  if (mobileBucket !== undefined) return yield* gcsStorage(mobileBucket, gcsEndpoint);
  if (blobDriver === "gcs") return yield* explicitGcsStorage(settings);
  if (blobDriver === "local") return yield* localStorage(mobileDir ?? blobDir);
  return yield* failConfig(
    `Mobile storage must be explicitly configured via KVITBIT_MOBILE_STORAGE_BUCKET or KVITBIT_BLOB_DRIVER ('gcs' or 'local') when KVITBIT_ENV=${env}`,
  );
});

const developmentMobileStorage = Effect.fnUntraced(function* (settings: MobileStorageSettings) {
  const { blobDriver, mobileBucket, mobileDir, blobBucket, blobDir, gcsEndpoint } = settings;
  if (mobileBucket !== undefined) return yield* gcsStorage(mobileBucket, gcsEndpoint);
  if (mobileDir !== undefined) return yield* localStorage(mobileDir);
  if (blobDriver === "gcs") return yield* explicitGcsStorage(settings);
  if (blobDriver === "local") return yield* localStorage(blobDir);
  if (blobDriver !== undefined) {
    return yield* failConfig(`Unsupported KVITBIT_BLOB_DRIVER: ${quote(blobDriver)}`);
  }
  if (blobBucket !== undefined) return yield* gcsStorage(blobBucket, gcsEndpoint);
  return yield* localStorage(blobDir);
});

const storageSetting = (name: string) => Config.map(nonEmptyOption(name), Option.getOrUndefined);

const loadMobileStorage = Effect.fnUntraced(function* (env: KvitbitEnv) {
  const settings: MobileStorageSettings = {
    mobileBucket: yield* storageSetting("KVITBIT_MOBILE_STORAGE_BUCKET"),
    mobileDir: yield* storageSetting("KVITBIT_MOBILE_STORAGE_DIR"),
    blobDriver: yield* storageSetting("KVITBIT_BLOB_DRIVER"),
    blobBucket: yield* storageSetting("KVITBIT_BLOB_BUCKET"),
    blobDir: yield* storageSetting("KVITBIT_BLOB_DIR"),
    gcsEndpoint: yield* storageSetting("KVITBIT_GCS_ENDPOINT"),
  };
  if (env === "production") return yield* productionMobileStorage(settings);
  if (env === "staging" || env === "preview") return yield* deployedMobileStorage(env, settings);
  return yield* developmentMobileStorage(settings);
});

const loadAssetLinksFingerprints = Effect.gen(function* () {
  const raw = yield* nonEmptyOption("KVITBIT_ANDROID_ASSETLINKS_SHA256");
  if (Option.isNone(raw)) return [];

  const fingerprints = new Set<string>();
  for (const entry of Str.split(raw.value, ",")) {
    const trimmed = Str.trim(entry);
    if (trimmed.length === 0) continue;
    const normalized = normalizeFingerprint(trimmed);
    if (normalized === undefined) {
      return yield* failConfig(
        `Invalid SHA-256 fingerprint in KVITBIT_ANDROID_ASSETLINKS_SHA256: ${quote(trimmed)}`,
      );
    }
    fingerprints.add(normalized);
  }
  return Arr.fromIterable(fingerprints);
});

/** MobileConfig read from process environment variables. */
export const MobileConfigLive: Layer.Layer<MobileConfig, Config.ConfigError> = Layer.effect(
  MobileConfig,
  Effect.gen(function* () {
    const env = yield* loadKvitbitEnv;
    const appOrigin = yield* loadValidatedAppOrigin;

    const rawSigningKey = yield* nonEmptyOption("KVITBIT_MOBILE_UPDATES_SIGNING_KEY");
    const signingKeyPem = Option.map(rawSigningKey, (pem) => Redacted.make(normalizePem(pem)));

    const storage = yield* loadMobileStorage(env);
    const androidAssetLinksSha256 = yield* loadAssetLinksFingerprints;

    return {
      appOrigin,
      signingKeyPem,
      storage,
      androidAssetLinksSha256,
    } satisfies MobileConfigValues;
  }),
);

/** Fixed MobileConfig for tests. */
export const MobileConfigTest = (
  overrides: Partial<MobileConfigValues> = {},
): Layer.Layer<MobileConfig> => Layer.succeed(MobileConfig, makeMobileConfig(overrides));
