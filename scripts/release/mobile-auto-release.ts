#!/usr/bin/env bun
/**
 * Decides whether a commit on `main` should trigger a mobile release (OTA or
 * native APK + OTA), guards against stale reruns superseding newer commits, and
 * resolves whether the native runtime fingerprint changed (requiring a new APK
 * build with an auto-incremented version) or stayed identical (OTA-only).
 *
 * Mirrors Deskohub's `mobile-ota-trigger.ts` closure filtering and live-main
 * guarantees, extended with automatic native APK builds when app core changes.
 */
import { parseArgs } from "node:util";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import {
  androidVersionCode,
  apkFileName,
  assertRuntimeVersion,
  latestRelease,
  nextAutoReleaseVersion,
  parseAppVersion,
  parseReleaseInfo,
  parseReleaseRuntimeMeta,
  type ReleaseInfo,
  releaseInfoObjectKey,
  releasePrefix,
  releaseRuntimeObjectKey,
} from "../../apps/mobile/release/storage-layout";

export interface LockfileWorkspace {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

export interface LockfilePackageMeta {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalPeers?: readonly string[];
}

export interface LockfilePackageEntry {
  readonly specifier: string;
  readonly integrity: string;
  readonly meta: LockfilePackageMeta;
}

export interface ParsedBunLock {
  readonly workspaces: Readonly<Record<string, LockfileWorkspace>>;
  readonly packages: Readonly<Record<string, LockfilePackageEntry>>;
  readonly patchedDependencies: Readonly<Record<string, string>>;
}

export interface MobileChangeInput {
  readonly changedFiles: readonly string[];
  readonly beforeLockfile?: string | null;
  readonly afterLockfile?: string | null;
  readonly beforePatchedDependencies?: Readonly<Record<string, string>> | null;
  readonly afterPatchedDependencies?: Readonly<Record<string, string>> | null;
}

export interface MobileDecision {
  readonly shouldPublish: boolean;
  readonly reason: string;
}

export interface PublishedReleaseState {
  readonly version: string;
  readonly runtimeVersion: string | null;
}

export interface AutoReleasePlan {
  readonly mode: "apk-and-ota" | "ota-only";
  readonly version: string;
  readonly versionCode: number;
  readonly apkName: string;
  readonly runtimeVersion: string;
  readonly reason: string;
}

class AutoReleaseError extends Schema.TaggedError<
  AutoReleaseError,
  { readonly brand: unique symbol }
>()("AutoReleaseError", { message: Schema.String }) {}

const StringRecordSchema = Schema.Record(Schema.String, Schema.String);

const RawWorkspaceSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  dependencies: Schema.optional(StringRecordSchema),
  optionalDependencies: Schema.optional(StringRecordSchema),
});

const RawPackageMetaSchema = Schema.Struct({
  dependencies: Schema.optional(StringRecordSchema),
  optionalDependencies: Schema.optional(StringRecordSchema),
  peerDependencies: Schema.optional(StringRecordSchema),
  optionalPeers: Schema.String.pipe(Schema.Array, Schema.optional),
});

const RawPackageTupleSchema = Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Unknown]);

const RawBunLockSchema = Schema.Struct({
  workspaces: Schema.optional(Schema.Record(Schema.String, RawWorkspaceSchema)),
  packages: Schema.optional(Schema.Record(Schema.String, RawPackageTupleSchema)),
  patchedDependencies: Schema.optional(StringRecordSchema),
});

const RawRootPackageJsonSchema = Schema.Struct({
  patchedDependencies: Schema.optional(StringRecordSchema),
});

const decodeBunLock = Schema.decodeUnknownOption(RawBunLockSchema);
const decodePackageMeta = Schema.decodeUnknownOption(RawPackageMetaSchema);
const decodeRootPackageJson = Schema.decodeOption(Schema.fromJsonString(RawRootPackageJsonSchema));

const MOBILE_WORKSPACE_PATH = "apps/mobile";
const DEFAULT_ORIGIN = "https://kvitbit.com";
const TEST_FILE_RE = /\.(?:test|spec)\.[^/]+$/;
const WEB_ONLY_RE = /\.web\.[^/]+$/;
const ZERO_SHA_RE = /^0+$/;
const TRAILING_SLASHES = /\/+$/;

const DIRECT_RUNTIME_PREFIXES = [
  "apps/mobile/app/",
  "apps/mobile/assets/",
  "apps/mobile/code-signing/",
  "apps/mobile/plugins/",
  "apps/mobile/src/",
  "assets/brand/mobile/",
  "packages/api-contract/src/",
  "packages/brand/src/",
  "packages/domain/src/",
  "packages/local-adapters/src/",
  "packages/ui-port/src/",
] as const;

const DIRECT_RUNTIME_EXACT_FILES = new Set<string>([
  ".github/workflows/mobile-release.yml",
  "scripts/release/mobile-release.ts",
  "scripts/release/mobile-auto-release.ts",
  "apps/mobile/app.config.ts",
  "apps/mobile/app.json",
  "apps/mobile/global.css",
  "apps/mobile/index.ts",
  "apps/mobile/metro.config.cjs",
  "apps/mobile/package.json",
  "apps/mobile/tsconfig.json",
  "packages/api-contract/package.json",
  "packages/brand/package.json",
  "packages/domain/package.json",
  "packages/local-adapters/package.json",
  "packages/ui-port/package.json",
]);

export const isExcludedMobilePath = (filePath: string): boolean =>
  Str.endsWith(".md")(filePath) ||
  TEST_FILE_RE.test(filePath) ||
  Str.includes("/testing/")(filePath) ||
  WEB_ONLY_RE.test(filePath);

export const isDirectMobileRuntimePath = (filePath: string): boolean =>
  !isExcludedMobilePath(filePath) &&
  (DIRECT_RUNTIME_EXACT_FILES.has(filePath) ||
    Arr.some(DIRECT_RUNTIME_PREFIXES, (prefix) => Str.startsWith(prefix)(filePath)));

export const parseBunLock = (text: string): ParsedBunLock => {
  const decoded = decodeBunLock(Bun.JSONC.parse(text));
  if (Option.isNone(decoded)) {
    return { workspaces: {}, packages: {}, patchedDependencies: {} };
  }
  const workspaces: Record<string, LockfileWorkspace> = {};
  for (const [wsPath, entry] of Rec.toEntries(decoded.value.workspaces ?? {})) {
    const ws: LockfileWorkspace =
      entry.name === undefined
        ? {
            dependencies: entry.dependencies ?? {},
            optionalDependencies: entry.optionalDependencies ?? {},
          }
        : {
            name: entry.name,
            dependencies: entry.dependencies ?? {},
            optionalDependencies: entry.optionalDependencies ?? {},
          };
    workspaces[wsPath] = ws;
  }
  const packages: Record<string, LockfilePackageEntry> = {};
  for (const [pkgKey, tuple] of Rec.toEntries(decoded.value.packages ?? {})) {
    const meta = Option.getOrUndefined(decodePackageMeta(tuple[2]));
    const rawIntegrity = tuple[3];
    packages[pkgKey] = {
      specifier: tuple[0],
      integrity: Str.isString(rawIntegrity) ? rawIntegrity : "",
      meta: {
        dependencies: meta?.dependencies ?? {},
        optionalDependencies: meta?.optionalDependencies ?? {},
        peerDependencies: meta?.peerDependencies ?? {},
        optionalPeers: meta?.optionalPeers ?? [],
      },
    };
  }
  return {
    workspaces,
    packages,
    patchedDependencies: decoded.value.patchedDependencies ?? {},
  };
};

const splitPackageSegments = (packageKey: string): readonly string[] => {
  const parts = Str.split(packageKey, "/");
  const segments: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === undefined) continue;
    const next = parts[index + 1];
    if (Str.startsWith("@")(part) && next !== undefined) {
      segments.push(`${part}/${next}`);
      index += 1;
    } else {
      segments.push(part);
    }
  }
  return segments;
};

const resolveLockKey = (
  lock: ParsedBunLock,
  workspacePaths: ReadonlySet<string>,
  parentKey: string | undefined,
  dependency: string,
): string | undefined => {
  if (parentKey === undefined) {
    return lock.packages[dependency] !== undefined ? dependency : undefined;
  }
  if (workspacePaths.has(parentKey)) {
    const byPath = `${parentKey}/${dependency}`;
    if (lock.packages[byPath] !== undefined) return byPath;
    const wsName = lock.workspaces[parentKey]?.name;
    const byName = wsName === undefined ? undefined : `${wsName}/${dependency}`;
    if (byName !== undefined && lock.packages[byName] !== undefined) return byName;
    return lock.packages[dependency] !== undefined ? dependency : undefined;
  }
  const segments = splitPackageSegments(parentKey);
  for (let length = segments.length; length > 0; length -= 1) {
    const candidate = `${Arr.join(Arr.take(segments, length), "/")}/${dependency}`;
    if (lock.packages[candidate] !== undefined) return candidate;
  }
  return lock.packages[dependency] !== undefined ? dependency : undefined;
};

const nextDepsOf = (meta: LockfilePackageMeta): readonly string[] => {
  const optionalPeers = new Set(meta.optionalPeers ?? []);
  return [
    ...Rec.keys(meta.dependencies ?? {}),
    ...Rec.keys(meta.optionalDependencies ?? {}),
    ...Arr.filter(Rec.keys(meta.peerDependencies ?? {}), (peer) => !optionalPeers.has(peer)),
  ];
};

/** Resolves `apps/mobile`'s transitive production dependency closure from `bun.lock`. */
export const resolveMobileProductionClosure = (
  lock: ParsedBunLock,
): ReadonlyMap<string, { readonly specifier: string; readonly integrity: string }> => {
  const workspacePaths = new Set(Arr.filter(Rec.keys(lock.workspaces), (k) => k.length > 0));
  const visited = new Set<string>();
  const resolved = new Map<string, { readonly specifier: string; readonly integrity: string }>();
  const queue: string[] = [];

  const enqueueWorkspace = (workspacePath: string) => {
    const marker = `workspace:${workspacePath}`;
    if (visited.has(marker)) return;
    visited.add(marker);
    const ws = lock.workspaces[workspacePath];
    if (ws === undefined) return;
    for (const dep of [
      ...Rec.keys(ws.dependencies ?? {}),
      ...Rec.keys(ws.optionalDependencies ?? {}),
    ]) {
      const key = resolveLockKey(lock, workspacePaths, workspacePath, dep);
      if (key !== undefined && !visited.has(key)) queue.push(key);
    }
  };

  enqueueWorkspace(MOBILE_WORKSPACE_PATH);
  while (queue.length > 0) {
    const key = queue.shift();
    if (key === undefined || visited.has(key)) continue;
    visited.add(key);
    const entry = lock.packages[key];
    if (entry === undefined) continue;
    const markerIdx = Str.indexOf("@workspace:")(entry.specifier);
    if (Option.isSome(markerIdx)) {
      enqueueWorkspace(Str.slice(markerIdx.value + "@workspace:".length)(entry.specifier));
      continue;
    }
    resolved.set(key, { specifier: entry.specifier, integrity: entry.integrity });
    for (const dep of nextDepsOf(entry.meta)) {
      const nextKey = resolveLockKey(lock, workspacePaths, key, dep);
      if (nextKey !== undefined && !visited.has(nextKey)) queue.push(nextKey);
    }
  }
  return resolved;
};

const diffClosures = (
  before: ReadonlyMap<string, { readonly specifier: string; readonly integrity: string }>,
  after: ReadonlyMap<string, { readonly specifier: string; readonly integrity: string }>,
  beforePatched: Readonly<Record<string, string>>,
  afterPatched: Readonly<Record<string, string>>,
): readonly string[] => {
  const changed: string[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const prev = before.get(key);
    const next = after.get(key);
    const prevPatch = prev !== undefined ? beforePatched[prev.specifier] : undefined;
    const nextPatch = next !== undefined ? afterPatched[next.specifier] : undefined;
    if (
      prev?.specifier !== next?.specifier ||
      prev?.integrity !== next?.integrity ||
      prevPatch !== nextPatch
    ) {
      changed.push(key);
    }
  }
  return Arr.sort(changed, Order.String);
};

const summarizeList = (items: readonly string[]): string => {
  const sample = Arr.join(Arr.take(items, 3), ", ");
  return items.length > 3 ? `${sample} (+${items.length - 3} more)` : sample;
};

const matchedPatches = (
  changedPatchFiles: readonly string[],
  maps: readonly Readonly<Record<string, string>>[],
  activeSpecs: ReadonlySet<string>,
): readonly string[] => {
  const changedSet = new Set(changedPatchFiles);
  const found = new Set<string>();
  for (const map of maps) {
    for (const [spec, patchPath] of Rec.toEntries(map)) {
      if (changedSet.has(patchPath) && activeSpecs.has(spec)) found.add(`${spec} (${patchPath})`);
    }
  }
  return Arr.sort(Arr.fromIterable(found), Order.String);
};

const hasLockfileText = (value: string | null | undefined): value is string =>
  value !== undefined && value !== null && value.length > 0;

const evaluateLockfileChanges = (
  input: MobileChangeInput,
  lockOrManifestChanged: boolean,
  changedPatchFiles: readonly string[],
): MobileDecision => {
  if (!(hasLockfileText(input.beforeLockfile) && hasLockfileText(input.afterLockfile))) {
    return { shouldPublish: true, reason: "lockfile baseline unavailable; publishing defensively" };
  }
  const beforeLock = parseBunLock(input.beforeLockfile);
  const afterLock = parseBunLock(input.afterLockfile);
  const beforeClosure = resolveMobileProductionClosure(beforeLock);
  const afterClosure = resolveMobileProductionClosure(afterLock);
  const beforePatched = {
    ...beforeLock.patchedDependencies,
    ...(input.beforePatchedDependencies ?? {}),
  };
  const afterPatched = {
    ...afterLock.patchedDependencies,
    ...(input.afterPatchedDependencies ?? {}),
  };

  if (lockOrManifestChanged) {
    const depChanges = diffClosures(beforeClosure, afterClosure, beforePatched, afterPatched);
    if (depChanges.length > 0) {
      return {
        shouldPublish: true,
        reason: `mobile production dependencies changed: ${summarizeList(depChanges)}`,
      };
    }
  }
  if (changedPatchFiles.length > 0) {
    const activeSpecs = new Set([
      ...Arr.map(Arr.fromIterable(beforeClosure.values()), (v) => v.specifier),
      ...Arr.map(Arr.fromIterable(afterClosure.values()), (v) => v.specifier),
    ]);
    const patches = matchedPatches(changedPatchFiles, [beforePatched, afterPatched], activeSpecs);
    if (patches.length > 0) {
      return {
        shouldPublish: true,
        reason: `mobile dependency patch changed: ${Arr.join(patches, ", ")}`,
      };
    }
  }
  return {
    shouldPublish: false,
    reason:
      "lockfile, root package.json, or patch changes do not affect mobile production dependencies",
  };
};

export const evaluateMobileChange = (input: MobileChangeInput): MobileDecision => {
  const directMatches = Arr.sort(
    Arr.filter(input.changedFiles, isDirectMobileRuntimePath),
    Order.String,
  );
  if (directMatches.length > 0) {
    return {
      shouldPublish: true,
      reason: `mobile runtime files changed: ${summarizeList(directMatches)}`,
    };
  }
  const changedPatchFiles = Arr.filter(input.changedFiles, Str.startsWith("patches/"));
  const lockOrManifestChanged =
    input.changedFiles.includes("bun.lock") || input.changedFiles.includes("package.json");
  if (!lockOrManifestChanged && changedPatchFiles.length === 0) {
    return { shouldPublish: false, reason: "no mobile runtime files or dependencies changed" };
  }
  return evaluateLockfileChanges(input, lockOrManifestChanged, changedPatchFiles);
};

/**
 * Decides whether the current commit needs a new native APK build (because no
 * release exists yet or the native runtime fingerprint changed) or an OTA-only
 * update (fingerprint matches the latest published APK).
 */
export const planAutoRelease = ({
  currentRuntimeVersion,
  appJsonVersion,
  published,
}: {
  readonly currentRuntimeVersion: string;
  readonly appJsonVersion: string;
  readonly published: PublishedReleaseState | null;
}): AutoReleasePlan => {
  const runtimeVersion = assertRuntimeVersion(currentRuntimeVersion);
  parseAppVersion(appJsonVersion);

  if (published === null) {
    return {
      mode: "apk-and-ota",
      version: appJsonVersion,
      versionCode: androidVersionCode(appJsonVersion),
      apkName: apkFileName(appJsonVersion),
      runtimeVersion,
      reason: `no Android release published yet; building initial ${appJsonVersion}`,
    };
  }

  if (published.runtimeVersion === runtimeVersion) {
    return {
      mode: "ota-only",
      version: published.version,
      versionCode: androidVersionCode(published.version),
      apkName: apkFileName(published.version),
      runtimeVersion,
      reason: `native runtime fingerprint unchanged (${runtimeVersion}); publishing OTA only`,
    };
  }

  const nextVersion = nextAutoReleaseVersion(published.version, appJsonVersion);
  const previousLabel = published.runtimeVersion ?? "unknown";
  return {
    mode: "apk-and-ota",
    version: nextVersion,
    versionCode: androidVersionCode(nextVersion),
    apkName: apkFileName(nextVersion),
    runtimeVersion,
    reason: `native runtime fingerprint changed (${previousLabel} -> ${runtimeVersion}); building ${nextVersion}`,
  };
};

// --- Git and storage I/O ---

const runProcess = Effect.fn("MobileAutoRelease.runProcess")(function* (cmd: readonly string[]) {
  const [command, ...args] = cmd;
  if (command === undefined) return yield* AutoReleaseError.make({ message: "Missing command" });
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(ChildProcess.make(command, args, { stdin: "ignore" }));
  return yield* Effect.all(
    {
      stdout: handle.stdout.pipe(Stream.decodeText, Stream.mkString),
      stderr: handle.stderr.pipe(Stream.decodeText, Stream.mkString),
      exitCode: handle.exitCode,
    },
    { concurrency: "unbounded" },
  );
}, Effect.scoped);

const runGit = (args: readonly string[]) => runProcess(["git", ...args]);

const readGitFile = Effect.fnUntraced(function* (ref: string, path: string) {
  const result = yield* runGit(["show", `${ref}:${path}`]);
  return result.exitCode === 0 ? result.stdout : null;
});

const readPatchedDepsAtRef = Effect.fnUntraced(function* (ref: string) {
  const raw = yield* readGitFile(ref, "package.json");
  if (raw === null) return null;
  const parsed = decodeRootPackageJson(raw);
  return Option.isSome(parsed) ? (parsed.value.patchedDependencies ?? null) : null;
});

const resolveCommit = Effect.fnUntraced(function* (ref: string) {
  const result = yield* runGit(["rev-parse", "--verify", `${ref}^{commit}`]);
  if (result.exitCode !== 0) {
    return yield* AutoReleaseError.make({
      message: `Could not resolve commit ${ref}: ${Str.trim(result.stderr)}`,
    });
  }
  return Str.trim(result.stdout);
});

const isAncestor = (ancestor: string, descendant: string) =>
  Effect.map(
    runGit(["merge-base", "--is-ancestor", ancestor, descendant]),
    (r) => r.exitCode === 0,
  );

const evaluateGitRange = Effect.fnUntraced(function* (fromRef: string, toRef: string) {
  const diff = yield* runGit(["diff", "--no-renames", "--name-only", "-z", fromRef, toRef]);
  if (diff.exitCode !== 0) {
    return yield* AutoReleaseError.make({
      message: `git diff ${fromRef} ${toRef} failed: ${Str.trim(diff.stderr)}`,
    });
  }
  const changedFiles = Arr.filter(Str.split(diff.stdout, "\0"), (line) => line.length > 0);
  const needsLock =
    changedFiles.includes("bun.lock") ||
    changedFiles.includes("package.json") ||
    Arr.some(changedFiles, Str.startsWith("patches/"));
  if (!needsLock) return evaluateMobileChange({ changedFiles });
  return evaluateMobileChange({
    changedFiles,
    beforeLockfile: yield* readGitFile(fromRef, "bun.lock"),
    afterLockfile: yield* readGitFile(toRef, "bun.lock"),
    beforePatchedDependencies: yield* readPatchedDepsAtRef(fromRef),
    afterPatchedDependencies: yield* readPatchedDepsAtRef(toRef),
  });
});

const checkHeadCurrentOnMain = Effect.fnUntraced(function* (headRef: string, mainRef: string) {
  const headSha = yield* resolveCommit(headRef);
  const mainSha = yield* resolveCommit(mainRef);
  if (!(yield* isAncestor(headSha, mainSha))) {
    return {
      shouldPublish: false,
      reason: `commit ${Str.slice(0, 12)(headSha)} is not on ${mainRef} (${Str.slice(0, 12)(mainSha)})`,
    };
  }
  if (headSha === mainSha) {
    return {
      shouldPublish: true,
      reason: `commit ${Str.slice(0, 12)(headSha)} is current on ${mainRef}`,
    };
  }
  const newer = yield* evaluateGitRange(headSha, mainSha);
  return newer.shouldPublish
    ? {
        shouldPublish: false,
        reason: `superseded by ${mainRef} (${Str.slice(0, 12)(mainSha)}): ${newer.reason}`,
      }
    : {
        shouldPublish: true,
        reason: `no newer mobile changes between ${Str.slice(0, 12)(headSha)} and ${mainRef}`,
      };
});

const verifyEventCommitOnMain = Effect.fnUntraced(function* (
  eventHeadRef: string,
  mainRef: string,
) {
  const eventSha = yield* resolveCommit(eventHeadRef);
  const mainSha = yield* resolveCommit(mainRef);
  if (!(yield* isAncestor(eventSha, mainSha))) {
    return {
      shouldPublish: false,
      reason: `event commit ${Str.slice(0, 12)(eventSha)} is not an ancestor of ${mainRef}`,
    };
  }
  return {
    shouldPublish: true,
    reason:
      eventSha === mainSha
        ? `publishing current ${mainRef} (${Str.slice(0, 12)(mainSha)})`
        : `publishing live ${mainRef} (${Str.slice(0, 12)(mainSha)}), superseding ${Str.slice(0, 12)(eventSha)}`,
  };
});

const readPublishedFromDir = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const dir = join(root, releasePrefix());
  const versions = yield* fs.readDirectory(dir).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "NotFound",
      () => Effect.succeed([]),
    ),
  );
  const releases: ReleaseInfo[] = [];
  for (const ver of versions) {
    const text = yield* fs
      .readFileString(join(root, releaseInfoObjectKey(ver)))
      .pipe(Effect.orElseSucceed(() => null));
    if (text !== null) releases.push(parseReleaseInfo(text));
  }
  const newest = latestRelease(releases);
  if (newest === undefined) return null;
  const runtimeJson = yield* fs
    .readFileString(join(root, releaseRuntimeObjectKey(newest.version)))
    .pipe(Effect.orElseSucceed(() => null));
  return {
    version: newest.version,
    runtimeVersion:
      runtimeJson === null ? null : parseReleaseRuntimeMeta(runtimeJson).runtimeVersion,
  } satisfies PublishedReleaseState;
});

const readGcsRuntimeVersion = Effect.fnUntraced(function* (bucket: string, version: string) {
  const key = releaseRuntimeObjectKey(version);
  const result = yield* runProcess(["gcloud", "storage", "cat", `gs://${bucket}/${key}`]);
  if (result.exitCode !== 0) return null;
  return parseReleaseRuntimeMeta(result.stdout).runtimeVersion;
});

const readPublishedFromOrigin = Effect.fnUntraced(function* (
  origin: string,
  bucket: string | undefined,
) {
  const base = Str.replace(TRAILING_SLASHES, "")(origin);
  const res = yield* HttpClient.get(`${base}/api/mobile/releases/latest`);
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    return yield* AutoReleaseError.make({
      message: `Latest release lookup failed with HTTP ${res.status}`,
    });
  }
  const body = yield* res.text;
  const newest = parseReleaseInfo(body);
  const runtimeVersion =
    bucket !== undefined && bucket.length > 0
      ? yield* readGcsRuntimeVersion(bucket, newest.version)
      : null;
  return { version: newest.version, runtimeVersion } satisfies PublishedReleaseState;
});

const writeLines = (entries: ReadonlyArray<readonly [string, string]>) => {
  for (const [key, value] of entries) {
    const clean = Str.replace(/[\r\n]+/g, " ")(value);
    process.stdout.write(`${key}=${clean}\n`);
  }
};

const isZeroSha = (sha: string | undefined): boolean =>
  sha === undefined || sha === "" || ZERO_SHA_RE.test(sha);

const cmdDecide = Effect.fnUntraced(function* (values: {
  readonly event?: string;
  readonly before?: string;
  readonly head: string;
  readonly main: string;
}) {
  const current = yield* checkHeadCurrentOnMain(values.head, values.main);
  if (!current.shouldPublish) {
    writeLines([
      ["should-publish", "false"],
      ["reason", current.reason],
    ]);
    return;
  }
  if (values.event === "workflow_dispatch") {
    writeLines([
      ["should-publish", "true"],
      ["reason", `manual dispatch on current main (${current.reason})`],
    ]);
    return;
  }
  const beforeRef = isZeroSha(values.before)
    ? `${values.head}~1`
    : (values.before ?? `${values.head}~1`);
  const beforeOk =
    (yield* runGit(["rev-parse", "--verify", `${beforeRef}^{commit}`])).exitCode === 0;
  if (!beforeOk) {
    writeLines([
      ["should-publish", "true"],
      ["reason", `baseline commit ${beforeRef} unavailable; publishing defensively`],
    ]);
    return;
  }
  const decision = yield* evaluateGitRange(beforeRef, values.head);
  writeLines([
    ["should-publish", String(decision.shouldPublish)],
    ["reason", decision.reason],
  ]);
});

const cmdResolveRelease = Effect.fnUntraced(function* (values: {
  readonly "runtime-version"?: string;
  readonly "app-version"?: string;
  readonly origin: string;
  readonly bucket?: string;
  readonly "storage-dir"?: string;
}) {
  const currentRuntimeVersion = Str.trim(values["runtime-version"] ?? "");
  const appJsonVersion = Str.trim(values["app-version"] ?? "");
  if (currentRuntimeVersion === "" || appJsonVersion === "") {
    return yield* AutoReleaseError.make({
      message: "resolve-release requires --runtime-version and --app-version",
    });
  }
  const storageDir = Str.trim(values["storage-dir"] ?? "");
  const envBucket = yield* Config.String("KVITBIT_MOBILE_STORAGE_BUCKET").pipe(
    Config.option,
    Effect.map(Option.getOrElse(() => "")),
  );
  const bucket = Str.trim(values.bucket ?? "") || Str.trim(envBucket);
  const published =
    storageDir.length > 0
      ? yield* readPublishedFromDir(storageDir)
      : yield* readPublishedFromOrigin(values.origin, bucket.length > 0 ? bucket : undefined);
  const plan = planAutoRelease({ currentRuntimeVersion, appJsonVersion, published });
  writeLines([
    ["mode", plan.mode],
    ["version", plan.version],
    ["version-code", String(plan.versionCode)],
    ["apk-name", plan.apkName],
    ["runtime-version", plan.runtimeVersion],
    ["reason", plan.reason],
  ]);
});

const main = Effect.fn("MobileAutoRelease.main")(function* (argv: readonly string[]) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: [...rest],
    options: {
      event: { type: "string" },
      before: { type: "string" },
      head: { type: "string", default: "HEAD" },
      "event-head": { type: "string" },
      main: { type: "string", default: "origin/main" },
      "runtime-version": { type: "string" },
      "app-version": { type: "string" },
      origin: { type: "string", default: DEFAULT_ORIGIN },
      bucket: { type: "string" },
      "storage-dir": { type: "string" },
    },
  });

  if (command === "verify-on-main") {
    const decision = yield* verifyEventCommitOnMain(
      values["event-head"] ?? values.head,
      values.main,
    );
    writeLines([
      ["should-publish", String(decision.shouldPublish)],
      ["reason", decision.reason],
    ]);
    return 0;
  }
  if (command === "decide") {
    yield* cmdDecide(values);
    return 0;
  }
  if (command === "resolve-release") {
    yield* cmdResolveRelease(values);
    return 0;
  }
  process.stderr.write(
    "Usage: mobile-auto-release.ts decide|verify-on-main|resolve-release [options]\n",
  );
  return 1;
});

if (import.meta.main) {
  const program = main(Arr.drop(process.argv, 2)).pipe(
    Effect.tap((code) =>
      Effect.sync(() => {
        process.exitCode = code;
      }),
    ),
    Effect.asVoid,
    Effect.provide([BunServices.layer, FetchHttpClient.layer]),
  );
  BunRuntime.runMain(program);
}
