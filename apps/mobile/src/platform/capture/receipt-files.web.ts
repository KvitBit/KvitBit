import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { PlatformOperationFailed } from "../platform-effect";
import type { IndexedDbBlobRef, SavedFileRef } from "../transfer/http";
import { blobOf, putBlob } from "./blob-store";

const read = Effect.fn("ReceiptFiles.read")(function* (ref: SavedFileRef, limit: number) {
  const blob = yield* fromMobilePromise(() => blobOf(ref));
  if (blob === null)
    return yield* PlatformOperationFailed.make({ cause: "Receipt file unavailable" });
  if (blob.size > limit) return null;
  const bytes = yield* fromMobilePromise(() => blob.arrayBuffer());
  return new Uint8Array(bytes);
});

const save = Effect.fn("ReceiptFiles.save")(function* (
  key: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const ref = yield* fromMobilePromise(() => putBlob(key, new Blob([bytes])));
  const stored = yield* fromMobilePromise(() => blobOf(ref));
  if (stored?.size !== bytes.byteLength) {
    return yield* PlatformOperationFailed.make({ cause: "Receipt file was not saved" });
  }
  return ref;
});

export const readReceiptBytes: {
  (limit: number): (ref: SavedFileRef) => Promise<Uint8Array<ArrayBuffer> | null>;
  (ref: SavedFileRef, limit: number): Promise<Uint8Array<ArrayBuffer> | null>;
} = Fn.dual(
  2,
  (ref: SavedFileRef, limit: number): Promise<Uint8Array<ArrayBuffer> | null> =>
    runMobileEffect(read(ref, limit)),
);

export const saveReceiptBytes: {
  (_name: string, bytes: Uint8Array<ArrayBuffer>): (key: string) => Promise<IndexedDbBlobRef>;
  (key: string, _name: string, bytes: Uint8Array<ArrayBuffer>): Promise<IndexedDbBlobRef>;
} = Fn.dual(
  3,
  (key: string, _name: string, bytes: Uint8Array<ArrayBuffer>): Promise<IndexedDbBlobRef> =>
    runMobileEffect(save(key, bytes)),
);

export { deleteBlob as removeReceiptBytes } from "./blob-store";
