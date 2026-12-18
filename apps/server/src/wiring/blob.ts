/**
 * Live `BlobStorage` port wiring: LocalDisk (`KVITBIT_BLOB_DRIVER=local`) or GCS (`gcs`),
 * validated against the discriminated typed-mode contract in `@kvitbit/config-contract`.
 */

import { GcsAccessTokens, GcsBlobStorage, LocalDiskBlobStorage } from "@kvitbit/adapters/blob";
import { BlobStorage, BlobUnavailable } from "@kvitbit/domain/ports";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import {
  type KvitbitEnv,
  loadKvitbitEnv,
  type ResolvedBlobConfig,
  resolveBlobConfig,
  toConfigError,
} from "../config-contract";
import { BlobWiringConfigSchema } from "./config";

/** Builds a `BlobStorage` layer from explicit discriminated config (used by live wiring and tests). */
const makeBlobStorageLayerImpl = (
  config: ResolvedBlobConfig,
  env: KvitbitEnv = "development",
): Layer.Layer<BlobStorage, BlobUnavailable | Config.ConfigError> => {
  const checked = resolveBlobConfig(
    env,
    config.driver === "gcs"
      ? { driver: "gcs", bucket: config.bucket, gcsProject: config.gcsProject }
      : { driver: "local", localDir: config.localDir },
  );
  if (!checked.ok) {
    const error: BlobUnavailable | Config.ConfigError =
      config.driver === "gcs" && Str.trim(config.bucket) === ""
        ? BlobUnavailable.make({ cause: checked.error.reason })
        : toConfigError(checked.error);
    return Layer.effect(BlobStorage, Effect.fail(error));
  }

  if (checked.value.driver === "gcs") {
    return GcsBlobStorage.layer({ bucket: checked.value.bucket }).pipe(
      Layer.provide(GcsAccessTokens.metadataServer),
      Layer.provide(FetchHttpClient.layer),
    );
  }
  return LocalDiskBlobStorage.layer({ root: checked.value.localDir });
};

export const makeBlobStorageLayer: {
  (env?: KvitbitEnv): (config: ResolvedBlobConfig) => ReturnType<typeof makeBlobStorageLayerImpl>;
  (config: ResolvedBlobConfig, env?: KvitbitEnv): ReturnType<typeof makeBlobStorageLayerImpl>;
} = Fn.dual((args) => Predicate.isObject(args[0]), makeBlobStorageLayerImpl);

/**
 * Live `BlobStorage` configured from `KVITBIT_ENV`/`NODE_ENV`, `KVITBIT_BLOB_DRIVER` (`local` | `gcs`),
 * `KVITBIT_BLOB_DIR`, `KVITBIT_BLOB_BUCKET`, and `KVITBIT_GCS_PROJECT`.
 */
export const BlobStorageLive: Layer.Layer<BlobStorage, BlobUnavailable | Config.ConfigError> =
  Layer.unwrap(
    Effect.gen(function* () {
      const env = yield* loadKvitbitEnv;
      const config = yield* BlobWiringConfigSchema;
      return makeBlobStorageLayer(
        config.driver === "local"
          ? config
          : {
              driver: "gcs",
              bucket: config.bucket,
              gcsProject: config.gcsProject._tag === "Some" ? config.gcsProject.value : undefined,
            },
        env,
      );
    }),
  );
