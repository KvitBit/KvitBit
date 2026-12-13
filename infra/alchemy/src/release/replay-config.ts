import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type KvitbitStackConfig, loadStackConfig } from "../config";
import { failure } from "./support";

// Only native replay of pre-SSE manifests selects the historical binding. Both
// the seal and the deployed graph must use it, including on rollback.
export const DirectDatabaseBinding = Context.Reference<"shared" | "runner-only">(
  "kvitbit/release/DirectDatabaseBinding",
  { defaultValue: () => "shared" },
);

export const releaseWorkloadConfig = Effect.fn(function* (config: KvitbitStackConfig) {
  if ((yield* DirectDatabaseBinding) === "shared") return config;
  return {
    ...config,
    secrets: Arr.map(config.secrets, (secret) =>
      secret.environmentVariable === "DATABASE_URL_UNPOOLED"
        ? { ...secret, consumers: ["runner"] as const }
        : secret,
    ),
  };
});

const cloudflareAccountIdPattern = /^[a-f0-9]{32}$/i;

export const releaseConfigurationFingerprint = Effect.fn(
  function* () {
    const {
      serverActiveRevision: _active,
      serverStagedRevision: _staged,
      ...config
    } = yield* loadStackConfig.pipe(Effect.flatMap(releaseWorkloadConfig));
    const resend = yield* Config.Boolean("KVITBIT_MANAGE_RESEND_DOMAIN").pipe(
      Config.withDefault(false),
    );
    const github = yield* Config.option(Config.String("KVITBIT_MANAGED_GITHUB_REPO"));
    const database = yield* Config.option(Config.String("KVITBIT_NEON_DATABASE_NAME"));
    const owner = yield* Config.option(Config.String("KVITBIT_NEON_OWNER_ROLE"));

    const cloudflareAccount =
      config.edge?.provider === "cloudflare"
        ? [
            yield* Config.schema(
              Schema.Trim.check(Schema.isPattern(cloudflareAccountIdPattern)),
              "CLOUDFLARE_ACCOUNT_ID",
            ),
          ]
        : [];

    // Provider credentials never enter the serialized configuration.
    const normalized = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([
      1,
      config,
      resend,
      Option.getOrNull(github),
      Option.getOrNull(database),
      Option.getOrNull(owner),
      ...cloudflareAccount,
    ]);
    return `sha256:${new Bun.CryptoHasher("sha256").update(normalized).digest("hex")}`;
  },
  Effect.mapError(() => failure("Invalid effective release configuration")),
);
