import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { PlatformOperationFailed, tryPlatform } from "../platform-effect";
import { type FileUriRef, fileUriRef, type SavedFileRef } from "../transfer/http";
import {
  activeCaptureUserId,
  isCaptureEphemeral,
  registerCapturePurgeHook,
} from "./capture-session";
import {
  isSafeKey,
  RECEIPT_ROOT,
  receiptPaths,
  resolveReceiptFilename,
  STAGING_SEGMENT,
} from "./receipt-paths";

const fs = fromMobilePromise(() => import("expo-file-system"));

const purgeAllFiles = (): Promise<void> =>
  runMobileEffect(
    fs.pipe(
      Effect.flatMap(({ Directory, Paths }) =>
        tryPlatform(() => {
          const root = new Directory(Paths.document, RECEIPT_ROOT);
          if (root.exists) root.delete();
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    ),
  );

const purgeOtherUserFiles = (userId: string): Promise<void> =>
  runMobileEffect(
    fs.pipe(
      Effect.flatMap(({ Directory, Paths }) =>
        tryPlatform(() => {
          const root = new Directory(Paths.document, RECEIPT_ROOT);
          if (!root.exists) return;
          for (const entry of root.list()) {
            if (entry.name !== userId) entry.delete();
          }
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    ),
  );

registerCapturePurgeHook({
  purgeAll: purgeAllFiles,
  purgeOtherUsers: purgeOtherUserFiles,
});

const read = Effect.fn("ReceiptFiles.read")(function* (ref: SavedFileRef, limit: number) {
  if (ref._tag !== "FileUri") return null;
  const { File, Paths } = yield* fs;
  const file = yield* tryPlatform(() => new File(ref.uri));
  if (!file.exists && Option.isSome(receiptPaths(Paths.document.uri).locate(ref.uri))) return null;
  return file.size > limit ? null : yield* fromMobilePromise(() => file.bytes());
});

const unsafeKey = PlatformOperationFailed.make({ cause: "Unsafe receipt path segment" });

// Bytes are written under `<user>/.staging/<key>` and only renamed into `<user>/<key>/`
// once complete, so a published ref never names a partial file. A crash leaves at
// most an unreferenced staging file or renamed file for `collectReceiptFiles`.
const save = Effect.fn("ReceiptFiles.save")(function* (
  key: string,
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  if (isCaptureEphemeral()) {
    return yield* PlatformOperationFailed.make({
      cause: "Capture persistence disabled in shared-device mode",
    });
  }
  if (!isSafeKey(key)) return yield* unsafeKey;
  const { Directory, File, Paths } = yield* fs;
  const userSegment = activeCaptureUserId();
  if (userSegment === null || !isSafeKey(userSegment)) return yield* unsafeKey;
  const userRoot = yield* tryPlatform(
    () => new Directory(Paths.document, RECEIPT_ROOT, userSegment),
  );
  const staged = yield* tryPlatform(() => {
    const staging = new Directory(userRoot, STAGING_SEGMENT);
    staging.create({ idempotent: true, intermediates: true });
    const file = new File(staging, key);
    if (file.exists) file.delete();
    return file;
  });
  const discardStaged = Effect.ignore(
    tryPlatform(() => {
      if (staged.exists) staged.delete();
    }),
  );
  yield* fromMobilePromise(() => staged.write(bytes)).pipe(
    Effect.tapError((error) =>
      Effect.logDebug("Receipt staging write failed", error).pipe(Effect.andThen(discardStaged)),
    ),
  );
  // A short write (for example on low space) must not be published.
  if (staged.size !== bytes.byteLength) {
    yield* discardStaged;
    return yield* PlatformOperationFailed.make({ cause: "Receipt file was not saved" });
  }
  return yield* tryPlatform(() => {
    const directory = new Directory(userRoot, key);
    directory.create({ idempotent: true, intermediates: true });
    const target = new File(directory, resolveReceiptFilename(name));
    if (target.exists) return null;
    staged.moveSync(target);
    return fileUriRef(target.uri);
  }).pipe(
    Effect.filterOrFail(
      (saved) => saved !== null,
      () => unsafeKey,
    ),
    Effect.tapError((error) =>
      Effect.logDebug("Receipt publish failed", error).pipe(Effect.andThen(discardStaged)),
    ),
  );
});

// Only a ref inside the receipt root may delete its key directory.
const remove = Effect.fn("ReceiptFiles.remove")(function* (ref: SavedFileRef) {
  if (ref._tag !== "FileUri") return;
  const { Directory, Paths } = yield* fs;
  const location = receiptPaths(Paths.document.uri).locate(ref.uri);
  if (Option.isNone(location)) return;
  const { user, key } = location.value;
  yield* tryPlatform(() => {
    const directory = new Directory(Paths.document, RECEIPT_ROOT, user, key);
    if (directory.exists) directory.delete();
  });
});

const validRef = Effect.fn("ReceiptFiles.validRef")(function* (
  userId: string,
  key: string,
  ref: SavedFileRef,
) {
  if (ref._tag !== "FileUri") return false;
  const { Paths } = yield* fs;
  return receiptPaths(Paths.document.uri).owns(userId, key, ref.uri);
});

type FileSystem = typeof import("expo-file-system");

// Keeps only referenced files directly inside a key directory, then drops it if empty.
const collectKeyDirectory = (
  { Directory }: FileSystem,
  directory: InstanceType<FileSystem["Directory"]>,
  isKept: (uri: string) => boolean,
): void => {
  for (const entry of directory.list()) {
    if (entry instanceof Directory || !isKept(entry.uri)) entry.delete();
  }
  if (directory.list().length === 0) directory.delete();
};

const collect = Effect.fn("ReceiptFiles.collect")(function* (
  userId: string,
  refs: ReadonlySet<string>,
) {
  if (!isSafeKey(userId)) return;
  const module = yield* fs;
  const { Directory, Paths } = module;
  const isKept = receiptPaths(Paths.document.uri).referencedBy(userId, refs);
  yield* tryPlatform(() => {
    const userRoot = new Directory(Paths.document, RECEIPT_ROOT, userId);
    if (!userRoot.exists) return;
    for (const entry of userRoot.list()) {
      if (entry instanceof Directory && entry.name !== STAGING_SEGMENT) {
        collectKeyDirectory(module, entry, isKept);
      } else {
        entry.delete();
      }
    }
  });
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
  (name: string, bytes: Uint8Array<ArrayBuffer>): (key: string) => Promise<FileUriRef>;
  (key: string, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<FileUriRef>;
} = Fn.dual(
  3,
  (key: string, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<FileUriRef> =>
    runMobileEffect(save(key, name, bytes)),
);

export const removeReceiptBytes = (ref: SavedFileRef): Promise<void> =>
  runMobileEffect(remove(ref));

/**
 * Whether `ref` is the receipt path for exactly this user and key. Checks path
 * ownership only: a ref whose file is missing is still valid.
 */
export const validReceiptRef: {
  (key: string, ref: SavedFileRef): (userId: string) => Promise<boolean>;
  (userId: string, key: string, ref: SavedFileRef): Promise<boolean>;
} = Fn.dual(
  3,
  (userId: string, key: string, ref: SavedFileRef): Promise<boolean> =>
    runMobileEffect(validRef(userId, key, ref)),
);

/**
 * Deletes every file under `userId`'s receipt directory that no ref names, including
 * staging leftovers. Never touches another user's directory. Call under the native
 * capture lock with the refs of every committed job for that user.
 */
export const collectReceiptFiles: {
  (refs: ReadonlySet<string>): (userId: string) => Promise<void>;
  (userId: string, refs: ReadonlySet<string>): Promise<void>;
} = Fn.dual(
  2,
  (userId: string, refs: ReadonlySet<string>): Promise<void> =>
    runMobileEffect(collect(userId, refs)),
);
