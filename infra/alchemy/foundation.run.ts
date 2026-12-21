import * as GCP from "@alchemy.run/gcp";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { declareKvitbitFoundationStack, KVITBIT_FOUNDATION_STACK_NAME } from "./src/bootstrap";
import { loadFoundationStackConfig, readAlchemyRawEnv, StackEnv } from "./src/config";
import { makeTransitionalGcsState } from "./src/state-encryption";

export const loadAlchemyFoundationConfig = loadFoundationStackConfig.pipe(
  Effect.provideServiceEffect(
    StackEnv,
    Effect.suspend(() =>
      readAlchemyRawEnv({ argv: process.argv, env: process.env, cwd: process.cwd() }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new Config.ConfigError(
            new ConfigProvider.SourceError({
              message: "Unable to read the Alchemy environment file",
              cause,
            }),
          ),
      ),
      // @effect-diagnostics-next-line strictEffectProvide:off -- Foundation stack entry point.
      Effect.provide(BunServices.layer),
    ),
  ),
);

const foundationConfig = loadAlchemyFoundationConfig.pipe(Effect.orDie);

/** The foundation stack's GCS state store; `src/foundation-deploy.ts` moves rows through it. */
export const foundationStateLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* foundationConfig;
    const passphrase = yield* Config.option(Config.Redacted("ALCHEMY_STATE_PASSPHRASE"));
    return makeTransitionalGcsState({
      bucketName: config.stateBucket,
      passphrase: Option.getOrUndefined(passphrase),
    });
  }).pipe(Effect.orDie),
);

/**
 * Pure-Alchemy GCP Foundation stack (`KvitbitFoundation`).
 *
 * Provisions long-lived project primitives (Artifact Registry, GCS buckets, runtime service
 * accounts, Secret Manager containers & IAM grants, Service Usage APIs, log exclusions) that the
 * workload stack (`alchemy.run.ts`) references via `Output.stackRef`.
 */
export default Alchemy.Stack(
  KVITBIT_FOUNDATION_STACK_NAME,
  {
    providers: GCP.providers(),
    state: foundationStateLayer,
  },
  foundationConfig.pipe(
    Effect.flatMap((config) => declareKvitbitFoundationStack(config)),
    Effect.orDie,
  ),
);
