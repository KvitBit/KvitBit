import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { loadStackConfig } from "../config";
import { failure } from "./support";

export const releaseConfigurationFingerprint = Effect.fn(
  function* () {
    const {
      serverActiveRevision: _active,
      serverStagedRevision: _staged,
      ...config
    } = yield* loadStackConfig;
    const resend = yield* Config.Boolean("KVITBIT_MANAGE_RESEND_DOMAIN").pipe(
      Config.withDefault(false),
    );
    const github = yield* Config.option(Config.String("KVITBIT_MANAGED_GITHUB_REPO"));
    const database = yield* Config.option(Config.String("KVITBIT_NEON_DATABASE_NAME"));
    const owner = yield* Config.option(Config.String("KVITBIT_NEON_OWNER_ROLE"));

    // Provider credentials never enter the serialized configuration.
    const normalized = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([
      1,
      config,
      resend,
      Option.getOrNull(github),
      Option.getOrNull(database),
      Option.getOrNull(owner),
    ]);
    return `sha256:${new Bun.CryptoHasher("sha256").update(normalized).digest("hex")}`;
  },
  Effect.mapError(() => failure("Invalid effective release configuration")),
);
