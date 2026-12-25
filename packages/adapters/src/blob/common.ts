/**
 * Shared by the BlobStorage and bucket reader adapters: key validation and size-bounded,
 * hashing consumption of the `put` body.
 */

import { type BlobKey, BlobTooLarge, type BlobUnavailable } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

/**
 * A key no adapter accepts. Keys are core-chosen, so this is a programming error and adapters
 * raise it as a defect rather than a typed failure.
 */
export class InvalidBlobKey extends Schema.TaggedError<
  InvalidBlobKey,
  { readonly brand: unique symbol }
>()("InvalidBlobKey", { key: Schema.String, reason: Schema.String }) {}

/** Raw bucket key (need not satisfy core's Workspace-prefixed `BlobKey` brand). */
export type RawObjectKey = string;

export class BucketObjectNotFound extends Schema.TaggedError<
  BucketObjectNotFound,
  { readonly brand: unique symbol }
>()("BucketObjectNotFound", { key: Schema.String }) {}

export interface BucketObjectEntry {
  readonly key: RawObjectKey;
  /** Creation or modification time in epoch milliseconds (may be fractional on local disk). */
  readonly timestampMs?: number | undefined;
}

export interface BucketObjectStat {
  readonly key: RawObjectKey;
  readonly size?: number | undefined;
  readonly contentType?: string | undefined;
  readonly timestampMs?: number | undefined;
}

export interface BucketObjectRead {
  readonly stream: Stream.Stream<Uint8Array, BlobUnavailable>;
  readonly size?: number | undefined;
  readonly contentType?: string | undefined;
}

export interface BucketListOptions {
  readonly prefix?: string | undefined;
  // Segment glob filter (for example `workspaces/<star>/expenses/<star>/attachments/<star>`).
  readonly matchGlob?: string | undefined;
  /** Local-disk symlink policy while listing: `"reject"` (default) fails, `"skip"` ignores. */
  readonly symlinks?: "reject" | "skip" | undefined;
}

/** Read-only bucket operations over arbitrary object keys (outside `BlobStorage`). */
export interface BucketReader {
  readonly list: (options?: BucketListOptions) => Stream.Stream<BucketObjectEntry, BlobUnavailable>;
  readonly stat: (
    key: RawObjectKey,
  ) => Effect.Effect<BucketObjectStat, BucketObjectNotFound | BlobUnavailable>;
  readonly read: (
    key: RawObjectKey,
  ) => Effect.Effect<BucketObjectRead, BucketObjectNotFound | BlobUnavailable>;
  readonly readText: (
    key: RawObjectKey,
  ) => Effect.Effect<string, BucketObjectNotFound | BlobUnavailable>;
}

/** Directory under a LocalDisk root that holds in-progress writes; no key may start with it. */
export const partialDir = ".partial";

const hasInvalidKeyChars = (value: string): boolean => {
  for (const character of value) {
    if (character < " " || character === "\u007f" || character === "\\") return true;
  }
  return false;
};

/** Validates a raw object key into safe relative segments, or `undefined` when invalid. */
export const rawKeySegments = (key: RawObjectKey): ReadonlyArray<string> | undefined => {
  if (key.length === 0 || Str.startsWith("/")(key) || Str.endsWith("/")(key)) return;
  if (hasInvalidKeyChars(key)) return;
  const segments = Str.split(key, "/");
  if (Arr.some(segments, (segment) => segment === "" || segment === "." || segment === "..")) {
    return;
  }
  return segments;
};

/** Validates a raw listing prefix into safe relative segments, or `undefined` when invalid. */
export const rawPrefixSegments = (prefix: string): ReadonlyArray<string> | undefined => {
  if (Str.startsWith("/")(prefix) || hasInvalidKeyChars(prefix)) return;
  if (prefix === "") return [];
  const trimmed = Str.endsWith("/")(prefix) ? Str.slice(0, -1)(prefix) : prefix;
  const segments = Str.split(trimmed, "/");
  if (Arr.some(segments, (segment) => segment === "" || segment === "." || segment === "..")) {
    return;
  }
  return segments;
};

/**
 * Why `key` is unacceptable, or `undefined`. Accepts `/`-separated relative keys whose segments are non-empty, not `.` or `..`, and free of
 * backslashes and control characters. Every adapter applies the same rule, so a key that works
 * in tests works in production.
 */
const keyProblem = (key: string): string | undefined => {
  if (key.length === 0) return "empty";
  if (new TextEncoder().encode(key).byteLength > 1024) return "longer than 1024 UTF-8 bytes";
  if (Str.startsWith("/")(key)) return "absolute";
  if (hasInvalidKeyChars(key)) return "control character or backslash";
  const segments = Str.split(key, "/");
  if (Arr.some(segments, (segment) => segment === "")) return "empty segment";
  if (Arr.some(segments, (segment) => segment === "." || segment === "..")) return "dot segment";
  if (segments[0] === partialDir) return "reserved prefix";
  return undefined;
};

/** `keyProblem` as an effect: the key's segments, or a defect. */
export const checkKey = (key: BlobKey): Effect.Effect<ReadonlyArray<string>> => {
  const reason = keyProblem(key);
  return reason === undefined
    ? Effect.succeed(Str.split(key, "/"))
    : Effect.die(InvalidBlobKey.make({ key, reason }));
};

/**
 * An owned copy of `chunk`: a producer may reuse its buffer after emitting it, and
 * `Buffer#slice` would alias rather than copy.
 */
const copyOf = (chunk: Uint8Array): Uint8Array => new Uint8Array(chunk);

export interface Consumed {
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * Runs `body`, handing each chunk to `onChunk` after counting it. Fails with `BlobTooLarge` on
 * the first chunk that takes the total over `maxBytes`, which stops the upstream there, so an
 * oversized body is never read to the end. The hash covers exactly the bytes passed on.
 */
export const consumeBounded = Effect.fn("consumeBounded")(function* <E, R, EStream = never>(
  body: Stream.Stream<Uint8Array, EStream>,
  maxBytes: number,
  onChunk: (chunk: Uint8Array) => Effect.Effect<void, E, R>,
): Effect.fn.Return<Consumed, BlobTooLarge | E | EStream, R> {
  const hash = new Bun.CryptoHasher("sha256");
  let bytes = 0;
  yield* Stream.runForEach(body, (chunk): Effect.Effect<void, BlobTooLarge | E, R> => {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) return Effect.fail(BlobTooLarge.make({ maxBytes }));
    hash.update(chunk);
    return onChunk(chunk);
  });
  return { bytes, sha256: hash.digest("hex") };
});

/** Buffers `body` into one array, failing with `BlobTooLarge` as soon as it passes `maxBytes`. */
export const collectBounded = Effect.fn("collectBounded")(function* <EStream = never>(
  body: Stream.Stream<Uint8Array, EStream>,
  maxBytes: number,
): Effect.fn.Return<Consumed & { readonly data: Uint8Array }, BlobTooLarge | EStream> {
  const chunks: Array<Uint8Array> = [];
  const consumed = yield* consumeBounded(body, maxBytes, (chunk) =>
    Effect.sync(() => {
      chunks.push(copyOf(chunk));
    }),
  );
  const data = new Uint8Array(consumed.bytes);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ...consumed, data };
});
