/**
 * BlobStorage on the local filesystem for self-hosted installs (ADR 0003, core-ports section
 * 10). Each key maps to a file under `root`; writes go to `root/.partial/` and are renamed into
 * place, so a reader sees either the old or the new complete object, never a partial one.
 *
 * Containment: keys cannot name a path outside `root` (see `keyProblem`), and no operation
 * follows a symlink below `root`. Directories on a key's path are checked with `lstat` and
 * created one at a time, and files open with `O_NOFOLLOW`, so a symlink in a restored tree
 * fails the operation with `BlobUnavailable` instead of reaching outside. `root` itself may be
 * a symlink; it is resolved once at startup. The checks do not defend against a process that
 * swaps directories for symlinks concurrently: only this adapter may write under `root`.
 *
 * Keys must be prefix-free: `a` and `a/b` cannot both exist, as `a` would be both a file and a
 * directory. Core keys end in a file name, so they never collide; MemoryBlobStorage enforces
 * the same rule so tests catch a violation. A directory left empty by deletes is replaced when
 * its path is stored as a key.
 */

import { rmdir } from "node:fs/promises"; // FileSystem.remove cannot remove only an empty directory.
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { type BlobKey, BlobMissing, BlobStorage, BlobUnavailable } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import {
  type BucketListOptions,
  type BucketObjectEntry,
  BucketObjectNotFound,
  type BucketObjectRead,
  type BucketObjectStat,
  type BucketReader,
  checkKey,
  consumeBounded,
  partialDir,
  type RawObjectKey,
  rawKeySegments,
  rawPrefixSegments,
} from "./common";

export interface LocalDiskBlobStorageOptions {
  /** Directory holding the objects; created if missing. */
  readonly root: string;
}

class UnsafePath extends Schema.TaggedError<UnsafePath, { readonly brand: unique symbol }>()(
  "UnsafePath",
  {
    path: Schema.String,
    reason: Schema.Literals(["symlink", "not a directory", "not empty"]),
  },
) {}

const decodeErrno = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }));
const errorCode = (error: PlatformError.PlatformError) =>
  Option.getOrUndefined(decodeErrno(error.reason.cause))?.code;

/** Missing file, or a key whose parent is a file rather than a directory. */
const isAbsent = (error: PlatformError.PlatformError) => {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
};

const unavailable = (cause: PlatformError.PlatformError | UnsafePath) =>
  BlobUnavailable.make({ cause });

interface Disk {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly root: string;
  readonly partial: string;
}

/** The directories from root to the key's parent, and the key's own path. */
const pathsOf = ({ path, root }: Disk, key: BlobKey) =>
  checkKey(key).pipe(
    Effect.map((segments) => {
      const dirs: Array<string> = [];
      let current = root;
      for (const segment of segments.slice(0, -1)) {
        current = path.join(current, segment);
        dirs.push(current);
      }
      return { dirs, target: path.join(current, segments.at(-1) ?? "") };
    }),
  );

const statIfPresent = (fs: FileSystem.FileSystem, target: string) =>
  fs.lstat(target).pipe(
    Effect.asSome,
    Effect.catchIf(isAbsent, (error) =>
      Effect.logDebug("Local blob path is absent", error).pipe(Effect.andThen(Effect.succeedNone)),
    ),
  );

/** Checks the existing parent directories without following a symlink. */
const ancestorsExist = Effect.fn("LocalDiskBlobStorage.ancestorsExist")(function* (
  fs: FileSystem.FileSystem,
  dirs: ReadonlyArray<string>,
) {
  for (const dir of dirs) {
    const stats = yield* statIfPresent(fs, dir);
    if (Option.isNone(stats)) return false;
    if (stats.value.type === "SymbolicLink") {
      return yield* UnsafePath.make({ path: dir, reason: "symlink" });
    }
    if (stats.value.type !== "Directory") return false;
  }
  return true;
});

/** Creates the directories one level at a time, refusing symlinks and files. */
const ensureAncestors = Effect.fn("LocalDiskBlobStorage.ensureAncestors")(function* (
  fs: FileSystem.FileSystem,
  dirs: ReadonlyArray<string>,
) {
  for (const dir of dirs) {
    yield* fs.makeDirectory(dir).pipe(
      Effect.asVoid,
      Effect.catchIf(
        (error) => errorCode(error) === "EEXIST",
        (error) => Effect.logDebug("Local blob directory already exists", error),
      ),
    );
    const stats = yield* fs.lstat(dir);
    if (stats.type === "SymbolicLink")
      return yield* UnsafePath.make({ path: dir, reason: "symlink" });
    if (stats.type !== "Directory")
      return yield* UnsafePath.make({ path: dir, reason: "not a directory" });
  }
});

/** Removes only empty directories, even if another writer adds an object under the prefix. */
const removeEmptyTree: (disk: Disk, dir: string) => Effect.Effect<void, BlobUnavailable> =
  Effect.fn("LocalDiskBlobStorage.removeEmptyTree")(function* (disk, dir) {
    const { fs, path } = disk;
    const entries = yield* fs.readDirectory(dir).pipe(Effect.mapError(unavailable));
    for (const entry of entries) {
      const child = path.join(dir, entry);
      const stats = yield* fs.lstat(child).pipe(Effect.mapError(unavailable));
      if (stats.type !== "Directory") {
        return yield* unavailable(UnsafePath.make({ path: dir, reason: "not empty" }));
      }
      yield* removeEmptyTree(disk, child);
    }
    yield* Effect.tryPromise({
      try: () => rmdir(dir),
      catch: (cause) => BlobUnavailable.make({ cause }),
    });
  });

/** Moves the finished temp file into place, replacing an empty former prefix. */
const commit = Effect.fn("LocalDiskBlobStorage.commit")(function* (
  disk: Disk,
  temp: string,
  dirs: ReadonlyArray<string>,
  target: string,
) {
  const { fs } = disk;
  yield* ensureAncestors(fs, dirs).pipe(Effect.mapError(unavailable));
  yield* fs.rename(temp, target).pipe(
    Effect.catchIf(
      (error) => {
        const code = errorCode(error);
        return code === "EISDIR" || code === "ENOTEMPTY" || code === "EEXIST";
      },
      Effect.fnUntraced(function* (error) {
        const stats = yield* fs.lstat(target).pipe(Effect.mapError(unavailable));
        if (stats.type !== "Directory") return yield* unavailable(error);
        yield* removeEmptyTree(disk, target);
        yield* fs.rename(temp, target).pipe(Effect.mapError(unavailable));
      }),
    ),
    Effect.mapError((error) => (error._tag === "BlobUnavailable" ? error : unavailable(error))),
  );
});

const makePut = (disk: Disk): BlobStorage["Service"]["put"] =>
  Effect.fn("LocalDiskBlobStorage.put")(function* <E = never>(
    key: BlobKey,
    body: Stream.Stream<Uint8Array, E>,
    meta: { readonly contentType: string; readonly maxBytes: number },
  ) {
    const { fs, path, partial } = disk;
    const { dirs, target } = yield* pathsOf(disk, key);
    const temporaryDir = yield* Effect.acquireRelease(
      fs.makeTempDirectory({ directory: partial }).pipe(Effect.mapError(unavailable)),
      (dir) => fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
    );
    const temp = path.join(temporaryDir, "object");
    const written = yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fs.open(temp, { flag: "wx" }).pipe(Effect.mapError(unavailable));
        // The platform callbacks cannot be cancelled. Wait for each I/O before closing the descriptor.
        const bytes = yield* consumeBounded(body, meta.maxBytes, (chunk) =>
          file.writeAll(chunk).pipe(Effect.uninterruptible, Effect.mapError(unavailable)),
        );
        yield* file.sync.pipe(Effect.uninterruptible, Effect.mapError(unavailable));
        return bytes;
      }),
    );
    // Wait for the rename before releasing the temporary directory on interruption.
    yield* Effect.uninterruptible(commit(disk, temp, dirs, target));
    return { key, bytes: written.bytes, sha256: written.sha256 };
  }, Effect.scoped);

/** Rechecks the parents at consumption and opens the file without following its last component. */
const streamFile = (
  fs: FileSystem.FileSystem,
  dirs: ReadonlyArray<string>,
  target: string,
  key: BlobKey,
): Stream.Stream<Uint8Array, BlobUnavailable> => {
  const handle = Effect.gen(function* () {
    if (!(yield* ancestorsExist(fs, dirs))) return yield* BlobMissing.make({ key });
    return yield* fs.open(target, { noFollow: true });
  });
  return Stream.unwrap(
    handle.pipe(
      Effect.map((file) =>
        Stream.fromEffectRepeat(
          file.readAlloc(64 * 1024).pipe(
            Effect.uninterruptible,
            Effect.flatMap((chunk) =>
              Option.isSome(chunk) ? Effect.succeed(chunk.value) : Cause.done(),
            ),
          ),
        ),
      ),
    ),
  ).pipe(Stream.mapError((cause) => BlobUnavailable.make({ cause })));
};

const makeGet = (disk: Disk): BlobStorage["Service"]["get"] =>
  Effect.fn("LocalDiskBlobStorage.get")(function* (key) {
    const { fs } = disk;
    const { dirs, target } = yield* pathsOf(disk, key);
    const parentsPresent = yield* ancestorsExist(fs, dirs).pipe(Effect.mapError(unavailable));
    if (!parentsPresent) return yield* BlobMissing.make({ key });
    const stats = yield* statIfPresent(fs, target).pipe(Effect.mapError(unavailable));
    if (Option.isNone(stats)) return yield* BlobMissing.make({ key });
    if (stats.value.type === "SymbolicLink") {
      return yield* unavailable(UnsafePath.make({ path: target, reason: "symlink" }));
    }
    if (stats.value.type !== "File") return yield* BlobMissing.make({ key });
    return streamFile(fs, dirs, target, key);
  });

const makeDelete = (disk: Disk): BlobStorage["Service"]["delete"] =>
  Effect.fn("LocalDiskBlobStorage.delete")(function* (key) {
    const { fs } = disk;
    const { dirs, target } = yield* pathsOf(disk, key);
    const parentsPresent = yield* ancestorsExist(fs, dirs).pipe(Effect.mapError(unavailable));
    if (!parentsPresent) return;
    // A symlink is removed by name. A directory belongs to other keys and is left alone.
    yield* fs.remove(target).pipe(
      Effect.catch(
        Effect.fnUntraced(function* (error) {
          if (isAbsent(error)) return;
          const stats = yield* fs.lstat(target).pipe(Effect.option);
          if (Option.isNone(stats) || stats.value.type !== "Directory") return yield* error;
        }),
      ),
      Effect.mapError(unavailable),
    );
  });

export const makeLocalDiskBlobStorage = Effect.fn("LocalDiskBlobStorage.make")(function* (
  options: LocalDiskBlobStorageOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(options.root, { recursive: true }).pipe(Effect.mapError(unavailable));
  const root = yield* fs.realPath(options.root).pipe(Effect.mapError(unavailable));
  const partial = path.join(root, partialDir);
  yield* fs.makeDirectory(partial, { recursive: true }).pipe(Effect.mapError(unavailable));
  const staging = yield* fs.lstat(partial).pipe(Effect.mapError(unavailable));
  if (staging.type !== "Directory") {
    return yield* unavailable(UnsafePath.make({ path: partial, reason: "not a directory" }));
  }

  const disk: Disk = { fs, path, root, partial };
  return BlobStorage.of({
    put: makePut(disk),
    get: makeGet(disk),
    delete: makeDelete(disk),
  });
});

const STREAM_CHUNK_BYTES = 64 * 1024;

type SymlinkPolicy = "reject" | "skip";

const allowMissing = <A, R>(operation: Effect.Effect<A, PlatformError.PlatformError, R>) =>
  operation.pipe(
    Effect.catchIf(isAbsent, (error) =>
      Effect.logDebug("Local blob path is already absent", error).pipe(
        Effect.andThen(Effect.undefined),
      ),
    ),
    Effect.mapError(unavailable),
  );

// Bun's file finalizer reports close errors as defects. This scope owns only that descriptor.
const closeFileScope = (scope: Scope.Closeable, exit: Exit.Exit<unknown, unknown>) =>
  Scope.close(scope, exit).pipe(
    Effect.catchDefect((cause) =>
      PlatformError.isPlatformError(cause)
        ? cause.pipe(unavailable, Effect.fail)
        : Effect.die(cause),
    ),
  );

const readFileChunks = (file: FileSystem.File) =>
  Stream.fromEffectRepeat(
    file.readAlloc(STREAM_CHUNK_BYTES).pipe(
      // Wait for the native read before releasing the descriptor on interruption.
      Effect.uninterruptible,
      Effect.mapError(unavailable),
      Effect.flatMap(Option.match({ onNone: () => Cause.done(), onSome: Effect.succeed })),
    ),
  );

const readFileText = Effect.fnUntraced(function* (file: FileSystem.File) {
  // Preserve the BOM the same way a UTF-8 file read does.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const text = yield* readFileChunks(file).pipe(
    Stream.runFold(
      () => "",
      (decoded, chunk) => decoded + decoder.decode(chunk, { stream: true }),
    ),
  );
  return text + decoder.decode();
});

const isMissingCause = (cause: BlobUnavailable["cause"]): boolean => {
  const code = Option.getOrUndefined(decodeErrno(cause))?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const bunStatIfPresent = (target: string) =>
  Effect.tryPromise({
    try: () => Bun.file(target).stat(),
    catch: (cause) => BlobUnavailable.make({ cause }),
  }).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => isMissingCause(error.cause),
      (error) =>
        Effect.logDebug("Local blob file is absent", error).pipe(
          Effect.andThen(Effect.succeedNone),
        ),
    ),
  );

interface LocalReader {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly resolveRoot: Effect.Effect<string | undefined, BlobUnavailable>;
}

interface LocalFileLocation {
  readonly root: string;
  readonly dirs: ReadonlyArray<string>;
  readonly target: string;
}

const checkReaderAncestors = Effect.fn("LocalDiskBucketReader.checkAncestors")(function* (
  { fs, path }: LocalReader,
  root: string,
  dirs: ReadonlyArray<string>,
  symlinks: SymlinkPolicy,
) {
  let current = root;
  for (const dir of dirs) {
    current = path.join(current, dir);
    const stats = yield* allowMissing(fs.lstat(current));
    if (stats === undefined) return false;
    if (stats.type === "SymbolicLink") {
      if (symlinks === "skip") return false;
      return yield* unavailable(UnsafePath.make({ path: current, reason: "symlink" }));
    }
    if (stats.type !== "Directory") return false;
  }
  return true;
});

const statRegularFile = Effect.fn("LocalDiskBucketReader.statRegularFile")(function* (
  fs: FileSystem.FileSystem,
  target: string,
  symlinks: SymlinkPolicy,
) {
  const file = yield* allowMissing(fs.lstat(target));
  if (file === undefined) return Option.none();
  if (file.type === "SymbolicLink") {
    if (symlinks === "skip") return Option.none();
    return yield* unavailable(UnsafePath.make({ path: target, reason: "symlink" }));
  }
  if (file.type !== "File") return Option.none();
  // Bun retains fractional mtime. Match the non-following stat to reject replacements.
  const stats = yield* bunStatIfPresent(target);
  if (
    Option.isNone(stats) ||
    !stats.value.isFile() ||
    file.dev !== BigInt(stats.value.dev) ||
    Option.getOrUndefined(file.ino) !== BigInt(stats.value.ino)
  ) {
    return Option.none();
  }
  return Option.some({ size: Number(file.size), timestampMs: stats.value.mtimeMs });
});

const withRegularFile = Effect.fn("LocalDiskBucketReader.withRegularFile")(function* <A>(
  reader: LocalReader,
  key: RawObjectKey,
  use: (
    file: FileSystem.File,
    location: LocalFileLocation,
    size: number,
  ) => Effect.Effect<A, BlobUnavailable>,
  reportCloseFailure: boolean,
) {
  const notFound = () => BucketObjectNotFound.make({ key });
  const segments = rawKeySegments(key);
  if (segments === undefined) return yield* notFound();
  const root = yield* reader.resolveRoot;
  if (root === undefined) return yield* notFound();
  const dirs = Arr.dropRight(segments, 1);
  if (!(yield* checkReaderAncestors(reader, root, dirs, "reject"))) return yield* notFound();
  const target = reader.path.join(root, ...segments);
  return yield* Effect.acquireUseRelease(
    Scope.make(),
    Effect.fnUntraced(function* (scope) {
      const file = yield* reader.fs.open(target, { noFollow: true }).pipe(
        Scope.provide(scope),
        allowMissing,
        Effect.filterOrFail((opened) => opened !== undefined, notFound),
      );
      const stats = yield* file.stat.pipe(Effect.uninterruptible, Effect.mapError(unavailable));
      if (stats.type !== "File") return;
      return yield* use(file, { root, dirs, target }, Number(stats.size));
    }),
    (scope, exit) => {
      const close = closeFileScope(scope, exit);
      return Exit.isSuccess(exit) && (reportCloseFailure || exit.value === undefined)
        ? close
        : Effect.ignore(close);
    },
  ).pipe(Effect.filterOrFail((result) => result !== undefined, notFound));
});

const streamReaderFile = (reader: LocalReader, { root, dirs, target }: LocalFileLocation) =>
  Effect.map(Ref.make(false), (started) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Each read result represents one single-use read of the file.
        const alreadyStarted = yield* Ref.getAndSet(started, true);
        if (alreadyStarted) return Stream.empty;
        if (!(yield* checkReaderAncestors(reader, root, dirs, "reject"))) {
          return yield* BlobUnavailable.make({
            cause: new Error(`Missing parent directory for ${target}`),
          });
        }
        const scope = yield* Effect.acquireRelease(Scope.make(), (fileScope, exit) =>
          Effect.ignore(closeFileScope(fileScope, exit)),
        );
        const file = yield* reader.fs
          .open(target, { noFollow: true })
          .pipe(Scope.provide(scope), Effect.mapError(unavailable));
        return readFileChunks(file);
      }),
    ),
  );

interface WalkContext {
  readonly reader: LocalReader;
  readonly matchPrefix: string;
  readonly glob: ReadonlyArray<string> | undefined;
  readonly symlinks: SymlinkPolicy;
}

const matchesSegment = (pattern: string | undefined, name: string): boolean =>
  pattern === undefined || pattern === "*" || pattern === name;

const walkGlobEntry = (
  ctx: WalkContext,
  glob: ReadonlyArray<string>,
  target: string,
  rel: string,
  depth: number,
  entry: FileSystem.DirectoryEntry,
): Stream.Stream<BucketObjectEntry, BlobUnavailable> => {
  const pattern = glob[depth];
  if (pattern === undefined || !matchesSegment(pattern, entry.name)) return Stream.empty;
  const isLeaf = depth === glob.length - 1;
  if (entry.type === "Directory") {
    return isLeaf ? Stream.empty : walkDirectory(ctx, target, rel, depth + 1);
  }
  if (entry.type === "File" && isLeaf && Str.startsWith(ctx.matchPrefix)(rel)) {
    return statEntry(ctx, target, rel);
  }
  return Stream.empty;
};

const walkEntry = (
  ctx: WalkContext,
  dir: string,
  relPrefix: string,
  depth: number,
  entry: FileSystem.DirectoryEntry,
): Stream.Stream<BucketObjectEntry, BlobUnavailable> => {
  const target = ctx.reader.path.join(dir, entry.name);
  if (entry.type === "SymbolicLink") {
    return ctx.symlinks === "skip"
      ? Stream.empty
      : UnsafePath.make({ path: target, reason: "symlink" }).pipe(unavailable, Stream.fail);
  }
  const rel = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
  if (ctx.glob !== undefined) {
    return walkGlobEntry(ctx, ctx.glob, target, rel, depth, entry);
  }
  if (entry.type === "Directory") return walkDirectory(ctx, target, rel, depth + 1);
  if (entry.type === "File" && Str.startsWith(ctx.matchPrefix)(rel)) {
    return statEntry(ctx, target, rel);
  }
  return Stream.empty;
};

const statEntry = (ctx: WalkContext, target: string, key: RawObjectKey) =>
  Stream.fromEffect(statRegularFile(ctx.reader.fs, target, ctx.symlinks)).pipe(
    Stream.filter(Option.isSome),
    Stream.map(({ value }): BucketObjectEntry => ({ key, timestampMs: value.timestampMs })),
  );

const walkDirectory = (
  ctx: WalkContext,
  dir: string,
  relPrefix: string,
  depth: number,
): Stream.Stream<BucketObjectEntry, BlobUnavailable> =>
  ctx.reader.fs.readDirectoryEntries(dir).pipe(
    allowMissing,
    Effect.map((entries) =>
      entries === undefined
        ? Stream.empty
        : Stream.fromIterable(entries).pipe(
            Stream.flatMap((entry) => walkEntry(ctx, dir, relPrefix, depth, entry)),
          ),
    ),
    Stream.unwrap,
  );

const listReaderFiles = (
  reader: LocalReader,
  options?: BucketListOptions,
): Stream.Stream<BucketObjectEntry, BlobUnavailable> => {
  const prefix = options?.prefix ?? "";
  const symlinks: SymlinkPolicy = options?.symlinks ?? "reject";
  const segments = rawPrefixSegments(prefix);
  if (segments === undefined) return Stream.empty;
  const glob =
    options?.matchGlob === undefined || options.matchGlob === ""
      ? undefined
      : Str.split(options.matchGlob, "/");
  const dirSegments = Str.endsWith("/")(prefix) ? segments : Arr.dropRight(segments, 1);
  return Stream.unwrap(
    Effect.gen(function* () {
      const root = yield* reader.resolveRoot;
      if (root === undefined) return Stream.empty;
      if (!(yield* checkReaderAncestors(reader, root, dirSegments, symlinks))) return Stream.empty;
      const startDir = reader.path.join(root, ...dirSegments);
      const ctx: WalkContext = { reader, matchPrefix: prefix, glob, symlinks };
      return walkDirectory(ctx, startDir, Arr.join(dirSegments, "/"), dirSegments.length);
    }),
  );
};

const statReaderFile = Effect.fn("LocalDiskBucketReader.stat")(function* (
  reader: LocalReader,
  key: RawObjectKey,
) {
  const segments = rawKeySegments(key);
  if (segments === undefined) return yield* BucketObjectNotFound.make({ key });
  const root = yield* reader.resolveRoot;
  if (root === undefined) return yield* BucketObjectNotFound.make({ key });
  const dirs = Arr.dropRight(segments, 1);
  if (!(yield* checkReaderAncestors(reader, root, dirs, "reject"))) {
    return yield* BucketObjectNotFound.make({ key });
  }
  const target = reader.path.join(root, ...segments);
  const stats = yield* statRegularFile(reader.fs, target, "reject");
  if (Option.isNone(stats)) return yield* BucketObjectNotFound.make({ key });
  return {
    key,
    size: stats.value.size,
    timestampMs: stats.value.timestampMs,
  } satisfies BucketObjectStat;
});

/** Read-only bucket reader rooted at `options.root` without creating missing directories. */
const makeLocalDiskBucketReader = Effect.fn("LocalDiskBucketReader.make")(function* (
  options: LocalDiskBlobStorageOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const reader: LocalReader = {
    fs,
    path,
    resolveRoot: allowMissing(fs.realPath(path.resolve(options.root))),
  };
  return {
    list: (listOptions) => listReaderFiles(reader, listOptions),
    stat: (key) => statReaderFile(reader, key),
    read: (key) =>
      withRegularFile(
        reader,
        key,
        (_file, location, size) =>
          Effect.map(
            streamReaderFile(reader, location),
            (stream): BucketObjectRead => ({ stream, size }),
          ),
        true,
      ),
    readText: (key) => withRegularFile(reader, key, readFileText, false),
  } satisfies BucketReader;
});

const platform = Layer.merge(BunFileSystem.layer, BunPath.layer);

export const LocalDiskBlobStorage = {
  make: makeLocalDiskBlobStorage,
  makeReader: makeLocalDiskBucketReader,
  layer: (options: LocalDiskBlobStorageOptions): Layer.Layer<BlobStorage, BlobUnavailable> =>
    Layer.effect(BlobStorage, makeLocalDiskBlobStorage(options)).pipe(Layer.provide(platform)),
  /** Reads the root from `BLOB_LOCAL_ROOT`. */
  layerConfig: (
    root: Config.Config<string> = Config.NonEmptyString("BLOB_LOCAL_ROOT"),
  ): Layer.Layer<BlobStorage, BlobUnavailable | Config.ConfigError> =>
    root.pipe(
      Effect.flatMap((dir) => makeLocalDiskBlobStorage({ root: dir })),
      Layer.effect(BlobStorage),
      Layer.provide(platform),
    ),
} as const;
