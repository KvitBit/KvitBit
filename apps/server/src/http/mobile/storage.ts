/**
 * Read-only storage port for mobile updates, assets, and Android releases
 * (http-mcp-contracts section 5, board contract #929).
 *
 * Delegates local-disk and Google Cloud Storage reads/listings to `@kvitbit/adapters/blob`.
 */
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import {
  type BucketObjectNotFound,
  type BucketReaderShape,
  GcsAccessTokens,
  GcsBlobStorage,
  LocalDiskBlobStorage,
} from "@kvitbit/adapters/blob";
import type { BlobUnavailable } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { MobileConfig } from "./config";

class MobileStorageNotFound extends Schema.TaggedError<
  MobileStorageNotFound,
  { readonly brand: unique symbol }
>()("MobileStorageNotFound", { key: Schema.String }) {}

export class MobileStorageUnavailable extends Schema.TaggedError<
  MobileStorageUnavailable,
  { readonly brand: unique symbol }
>()("MobileStorageUnavailable", { cause: Schema.optionalKey(Schema.Unknown) }) {}

interface MobileStorageStream {
  readonly stream: Stream.Stream<Uint8Array, MobileStorageUnavailable>;
  readonly size?: number | undefined;
  readonly contentType?: string | undefined;
}

export interface MobileStorageShape {
  /** Lists all relative object keys starting with `prefix`. Missing prefix returns `[]`. */
  readonly list: (prefix: string) => Effect.Effect<ReadonlyArray<string>, MobileStorageUnavailable>;
  /** Reads an object as UTF-8 text. */
  readonly getText: (
    key: string,
  ) => Effect.Effect<string, MobileStorageNotFound | MobileStorageUnavailable>;
  /** Opens a byte stream for an object; fails eagerly with `MobileStorageNotFound` if absent. */
  readonly getStream: (
    key: string,
  ) => Effect.Effect<MobileStorageStream, MobileStorageNotFound | MobileStorageUnavailable>;
}

export class MobileStorage extends Context.Service<MobileStorage, MobileStorageShape>()(
  "@kvitbit/server/http/mobile/storage/MobileStorage",
) {}

const toUnavailable = (error: BlobUnavailable) =>
  MobileStorageUnavailable.make({ cause: error.cause });

const mapReadError = (
  error: BucketObjectNotFound | BlobUnavailable,
): MobileStorageNotFound | MobileStorageUnavailable =>
  error._tag === "BucketObjectNotFound"
    ? MobileStorageNotFound.make({ key: error.key })
    : toUnavailable(error);

const fromBucketReader = (reader: BucketReaderShape): MobileStorageShape => ({
  list: (prefix) =>
    Stream.runCollect(reader.list({ prefix, symlinks: "reject" })).pipe(
      Effect.mapBoth({
        onFailure: toUnavailable,
        onSuccess: (entries) =>
          Arr.sort(
            Arr.map(entries, (entry) => entry.key),
            Str.Order,
          ),
      }),
    ),
  getText: (key) => reader.readText(key).pipe(Effect.mapError(mapReadError)),
  getStream: (key) =>
    reader.read(key).pipe(
      Effect.mapBoth({
        onFailure: mapReadError,
        onSuccess: ({ stream, size, contentType }): MobileStorageStream => ({
          stream: stream.pipe(Stream.mapError(toUnavailable)),
          size,
          contentType,
        }),
      }),
    ),
});

/** Builds a local-disk `MobileStorage` rooted at `rootDir` with strict symlink/traversal checks. */
export const makeLocalMobileStorage = Effect.fnUntraced(function* (rootDir: string) {
  const reader = yield* LocalDiskBlobStorage.makeReader({ root: rootDir });
  return fromBucketReader(reader);
});

/** Local-disk `MobileStorage` layer for self-hosted deployments and tests. */
export const MobileStorageLocal = (rootDir: string): Layer.Layer<MobileStorage> =>
  Layer.effect(MobileStorage, makeLocalMobileStorage(rootDir)).pipe(
    Layer.provide([BunFileSystem.layer, BunPath.layer]),
  );

export interface MobileStorageGcsOptions {
  readonly bucket: string;
  readonly endpoint?: string | undefined;
  readonly timeout?: Duration.Input | undefined;
}

/** GCS-backed `MobileStorage` layer using `@kvitbit/adapters/blob`'s GCS bucket reader. */
export const MobileStorageGcs = (options: MobileStorageGcsOptions) =>
  GcsBlobStorage.makeReader(options).pipe(
    Effect.map(fromBucketReader),
    Layer.effect(MobileStorage),
  );

/**
 * Selects local disk or GCS `MobileStorage` from `MobileConfig`.
 * Uses `FetchHttpClient` and `GcsAccessTokens.metadataServer` when GCS is active.
 */
export const MobileStorageLive: Layer.Layer<MobileStorage, never, MobileConfig> = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* MobileConfig;
    if (config.storage._tag === "local") {
      return MobileStorageLocal(config.storage.dir);
    }
    const gcsLayer = MobileStorageGcs({
      bucket: config.storage.bucket,
      endpoint: config.storage.endpoint,
    }).pipe(Layer.provide(GcsAccessTokens.metadataServer), Layer.provide(FetchHttpClient.layer));
    return gcsLayer;
  }),
);
