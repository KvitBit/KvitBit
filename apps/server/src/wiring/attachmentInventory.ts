import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import {
  type BucketReaderShape,
  GcsAccessTokens,
  GcsBlobStorage,
  LocalDiskBlobStorage,
} from "@kvitbit/adapters/blob";
import { BlobKey, type BlobUnavailable } from "@kvitbit/domain/ports";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { BlobWiringConfigSchema } from "./config";

/** Lists only old Expense attachment objects, including staged objects with no row yet. */
export class AttachmentInventory extends Context.Service<
  AttachmentInventory,
  { readonly olderThan: (cutoffMs: number) => Stream.Stream<BlobKey, BlobUnavailable> }
>()("@kvitbit/server/wiring/attachmentInventory") {}

const uuidPattern = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const attachmentKey = new RegExp(
  `^workspaces/${uuidPattern}/expenses/${uuidPattern}/attachments/${uuidPattern}$`,
  "i",
);

const ATTACHMENT_PREFIX = "workspaces/";
const ATTACHMENT_GLOB = "workspaces/*/expenses/*/attachments/*";

const fromBucketReader = (reader: BucketReaderShape) =>
  AttachmentInventory.of({
    olderThan: (cutoffMs) =>
      reader
        .list({
          prefix: ATTACHMENT_PREFIX,
          matchGlob: ATTACHMENT_GLOB,
          symlinks: "skip",
        })
        .pipe(
          Stream.filter(
            (entry) =>
              attachmentKey.test(entry.key) &&
              entry.timestampMs !== undefined &&
              entry.timestampMs < cutoffMs,
          ),
          Stream.map((entry) => BlobKey.make(entry.key)),
        ),
  });

export const localAttachmentInventory = (rootPath: string): Layer.Layer<AttachmentInventory> =>
  LocalDiskBlobStorage.makeReader({ root: rootPath }).pipe(
    Effect.map(fromBucketReader),
    Layer.effect(AttachmentInventory),
    Layer.provide([BunFileSystem.layer, BunPath.layer]),
  );

export const gcsAttachmentInventory = (bucket: string) =>
  GcsBlobStorage.makeReader({ bucket }).pipe(
    Effect.map(fromBucketReader),
    Layer.effect(AttachmentInventory),
  );

export const AttachmentInventoryLive = BlobWiringConfigSchema.pipe(
  Effect.map((config) =>
    config.driver === "local"
      ? localAttachmentInventory(config.localDir)
      : gcsAttachmentInventory(
          config.gcsBucket.pipe(
            Option.getOrElse(() => ""),
            Str.trim,
          ),
        ).pipe(Layer.provide(GcsAccessTokens.metadataServer), Layer.provide(FetchHttpClient.layer)),
  ),
  Layer.unwrap,
);
