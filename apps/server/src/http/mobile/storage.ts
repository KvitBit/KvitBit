/**
 * Read-only storage port for mobile updates, assets, and Android releases
 * (http-mcp-contracts section 5, board contract #929).
 *
 * Supports local disk (self-hosted) and Google Cloud Storage JSON API (hosted).
 */
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import { GcsAccessToken, GcsAccessTokens, signGcsV4UrlWithSigner } from "@kvitbit/adapters/blob";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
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

export interface MobileStorageDownloadOptions {
  readonly filename: string;
  readonly contentType: string;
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
  /**
   * Returns a short-lived direct download URL (e.g. a GCS V4 signed URL) when the backend
   * supports offloading large downloads such as APKs from the HTTP server.
   */
  readonly getDownloadUrl?:
    | ((
        key: string,
        options: MobileStorageDownloadOptions,
      ) => Effect.Effect<string, MobileStorageNotFound | MobileStorageUnavailable>)
    | undefined;
}

export class MobileStorage extends Context.Service<MobileStorage, MobileStorageShape>()(
  "@kvitbit/server/http/mobile/storage/MobileStorage",
) {}

const unavailable = (cause: unknown) => MobileStorageUnavailable.make({ cause });

const decodeErrno = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }));

const isAbsent = (error: PlatformError.PlatformError): boolean => {
  const code = Option.getOrUndefined(decodeErrno(error.reason.cause))?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const allowMissing = <A, R>(operation: Effect.Effect<A, PlatformError.PlatformError, R>) =>
  operation.pipe(
    Effect.catchIf(isAbsent, () => Effect.undefined),
    Effect.mapError(unavailable),
  );

const hasInvalidKeyCharacters = (key: string): boolean =>
  Arr.some(Arr.fromIterable(key), (char) => char < " " || char === "\u007f" || char === "\\");

const validateKeySegments = (key: string): ReadonlyArray<string> | undefined => {
  if (key.length === 0 || Str.startsWith("/")(key) || Str.endsWith("/")(key)) return;
  if (hasInvalidKeyCharacters(key)) return;
  const segments = Str.split(key, "/");
  if (Arr.some(segments, (s) => s === "" || s === "." || s === "..")) return;
  return segments;
};

const validatePrefixSegments = (prefix: string): ReadonlyArray<string> | undefined => {
  if (Str.startsWith("/")(prefix) || hasInvalidKeyCharacters(prefix)) return;
  if (prefix === "") return [];
  const trimmed = Str.endsWith("/")(prefix) ? Str.slice(0, -1)(prefix) : prefix;
  const segments = Str.split(trimmed, "/");
  if (Arr.some(segments, (s) => s === "" || s === "." || s === "..")) return;
  return segments;
};

const STREAM_CHUNK_BYTES = 64 * 1024;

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

interface LocalFileLocation {
  readonly root: string;
  readonly dirs: ReadonlyArray<string>;
  readonly target: string;
}

interface LocalStorage {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly resolveRoot: Effect.Effect<string | undefined, MobileStorageUnavailable>;
}

const checkAncestors = Effect.fn("MobileStorage.checkAncestors")(function* (
  { fs, path }: LocalStorage,
  root: string,
  dirs: ReadonlyArray<string>,
) {
  let current = root;
  for (const dir of dirs) {
    current = path.join(current, dir);
    const stats = yield* allowMissing(fs.lstat(current));
    if (stats === undefined) return false;
    if (stats.type === "SymbolicLink")
      return yield* unavailable(new Error(`Symlink rejected at ${current}`));
    if (stats.type !== "Directory") return false;
  }
  return true;
});

const withRegularFile = Effect.fn("MobileStorage.withRegularFile")(function* <A>(
  storage: LocalStorage,
  key: string,
  use: (
    file: FileSystem.File,
    location: LocalFileLocation,
    size: number,
  ) => Effect.Effect<A, MobileStorageUnavailable>,
  reportCloseFailure: boolean,
) {
  const notFound = () => MobileStorageNotFound.make({ key });
  const segments = validateKeySegments(key);
  if (segments === undefined) return yield* notFound();
  const root = yield* storage.resolveRoot;
  if (root === undefined) return yield* notFound();
  const dirs = Arr.dropRight(segments, 1);
  if (!(yield* checkAncestors(storage, root, dirs))) return yield* notFound();
  const target = storage.path.join(root, ...segments);
  return yield* Effect.acquireUseRelease(
    Scope.make(),
    Effect.fnUntraced(function* (scope) {
      const file = yield* storage.fs.open(target, { noFollow: true }).pipe(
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

const streamFilePath = (storage: LocalStorage, { root, dirs, target }: LocalFileLocation) =>
  Effect.map(Ref.make(false), (started) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Each getStream result represents one read of the file.
        const alreadyStarted = yield* Ref.getAndSet(started, true);
        if (alreadyStarted) return Stream.empty;
        if (!(yield* checkAncestors(storage, root, dirs)))
          return yield* unavailable(new Error(`Missing parent directory for ${target}`));
        const scope = yield* Effect.acquireRelease(Scope.make(), (fileScope, exit) =>
          Effect.ignore(closeFileScope(fileScope, exit)),
        );
        const file = yield* storage.fs
          .open(target, { noFollow: true })
          .pipe(Scope.provide(scope), Effect.mapError(unavailable));
        return readFileChunks(file);
      }),
    ),
  );

const walk = Effect.fn("MobileStorage.walk")(function* (
  storage: LocalStorage,
  dir: string,
  relPrefix: string,
  matchPrefix: string,
  out: Array<string>,
): Effect.fn.Return<void, MobileStorageUnavailable> {
  const entries = yield* allowMissing(storage.fs.readDirectoryEntries(dir));
  if (entries === undefined) return;
  for (const entry of entries) {
    const target = storage.path.join(dir, entry.name);
    if (entry.type === "SymbolicLink")
      return yield* unavailable(new Error(`Symlink rejected at ${target}`));
    const rel = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
    if (entry.type === "Directory") {
      yield* walk(storage, target, rel, matchPrefix, out);
    } else if (entry.type === "File" && Str.startsWith(matchPrefix)(rel)) {
      out.push(rel);
    }
  }
});

const listLocalFiles = Effect.fn("MobileStorageLocal.list")(function* (
  storage: LocalStorage,
  prefix: string,
) {
  const segments = validatePrefixSegments(prefix);
  if (segments === undefined) return [];
  const root = yield* storage.resolveRoot;
  if (root === undefined) return [];
  const dirSegments = Str.endsWith("/")(prefix) ? segments : Arr.dropRight(segments, 1);
  if (!(yield* checkAncestors(storage, root, dirSegments))) return [];
  const startDir = storage.path.join(root, ...dirSegments);
  const keys: Array<string> = [];
  yield* walk(storage, startDir, Arr.join(dirSegments, "/"), prefix, keys);
  return Arr.sort(keys, Str.Order);
});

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

/** Builds a local-disk `MobileStorage` rooted at `rootDir` with strict symlink/traversal checks. */
export const makeLocalMobileStorage = Effect.fnUntraced(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const storage = { fs, path, resolveRoot: allowMissing(fs.realPath(path.resolve(rootDir))) };
  return {
    list: (prefix) => listLocalFiles(storage, prefix),
    getText: (key) => withRegularFile(storage, key, readFileText, false),
    getStream: (key) =>
      withRegularFile(
        storage,
        key,
        (_file, location, size) =>
          Effect.map(streamFilePath(storage, location), (stream) => ({ stream, size })),
        true,
      ),
  } satisfies MobileStorageShape;
});

/** Local-disk `MobileStorage` layer for self-hosted deployments and tests. */
export const MobileStorageLocal = (rootDir: string): Layer.Layer<MobileStorage> =>
  Layer.effect(MobileStorage, makeLocalMobileStorage(rootDir)).pipe(
    Layer.provide([BunFileSystem.layer, BunPath.layer]),
  );

export interface GcsDownloadUrlSigner {
  readonly clientEmail: Effect.Effect<string, MobileStorageUnavailable>;
  readonly signHex: (
    clientEmail: string,
    stringToSign: string,
  ) => Effect.Effect<string, MobileStorageUnavailable>;
}

export interface MobileStorageGcsOptions {
  readonly bucket: string;
  readonly endpoint?: string | undefined;
  readonly timeout?: Duration.Input | undefined;
  readonly signer?: GcsDownloadUrlSigner | undefined;
  readonly signedUrlTtlSeconds?: number | undefined;
}

const GcsListResponse = Schema.Struct({
  items: Schema.Struct({ name: Schema.String }).pipe(Schema.Array, Schema.optional),
  nextPageToken: Schema.optional(Schema.String),
});

const trailingSlashes = /\/+$/;

const parseContentLength = (header: string | undefined): number | undefined => {
  if (header === undefined) return undefined;
  const parsed = Number(header);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

interface GcsStorage {
  readonly listUrl: string;
  readonly timeout: Duration.Input;
  readonly execute: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, MobileStorageUnavailable>;
}

const executeGcsRequest = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  tokens: GcsAccessToken["Service"],
  timeout: Duration.Input,
  request: HttpClientRequest.HttpClientRequest,
) {
  const executeWithToken = (accessToken: string) =>
    client
      .execute(HttpClientRequest.bearerToken(request, accessToken))
      .pipe(Effect.timeout(timeout), Effect.mapError(unavailable));

  const token = yield* tokens.get.pipe(Effect.mapError(unavailable));
  const response = yield* executeWithToken(token);
  if (response.status !== 401) return response;
  yield* Effect.ignore(response.arrayBuffer);
  yield* tokens.invalidate(token);
  const freshToken = yield* tokens.get.pipe(Effect.mapError(unavailable));
  return yield* executeWithToken(freshToken);
});

const checkGcsStatus = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
  operation: "list" | "getText" | "getStream" | "getDownloadUrl" | "signBlob",
) {
  if (response.status < 200 || response.status >= 300) {
    yield* Effect.ignore(response.arrayBuffer);
    return yield* MobileStorageUnavailable.make({ cause: { operation, status: response.status } });
  }
});

const readGcsListPage = Effect.fnUntraced(function* (
  storage: GcsStorage,
  prefix: string,
  pageToken: string | undefined,
) {
  const params: Array<readonly [string, string]> = [
    ["prefix", prefix],
    ["fields", "items/name,nextPageToken"],
  ];
  if (pageToken !== undefined) params.push(["pageToken", pageToken]);
  const request = HttpClientRequest.get(storage.listUrl).pipe(
    HttpClientRequest.setUrlParams(UrlParams.fromInput(params)),
  );
  const response = yield* storage.execute(request);
  yield* checkGcsStatus(response, "list");
  const json = yield* response.json.pipe(Effect.mapError(unavailable));
  return yield* Schema.decodeUnknownEffect(GcsListResponse)(json).pipe(
    Effect.mapError(unavailable),
  );
});

const listGcsObjects = Effect.fn("MobileStorageGcs.list")(function* (
  storage: GcsStorage,
  prefix: string,
) {
  if (validatePrefixSegments(prefix) === undefined) return [];
  const keys: Array<string> = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = yield* readGcsListPage(storage, prefix, pageToken);
    for (const item of page.items ?? []) {
      keys.push(item.name);
    }
    pageToken = page.nextPageToken;
    if (pageToken !== undefined && pageToken.length > 0) {
      if (seenTokens.has(pageToken)) {
        return yield* MobileStorageUnavailable.make({
          cause: "GCS list returned duplicate nextPageToken",
        });
      }
      seenTokens.add(pageToken);
    }
  } while (pageToken !== undefined && pageToken.length > 0);
  return Arr.sort(keys, Str.Order);
});

const getGcsObject = Effect.fnUntraced(function* (
  storage: GcsStorage,
  key: string,
  operation: "getText" | "getStream",
) {
  if (validateKeySegments(key) === undefined) return yield* MobileStorageNotFound.make({ key });
  const objectUrl = `${storage.listUrl}/${encodeURIComponent(key)}`;
  const request = HttpClientRequest.get(objectUrl).pipe(
    HttpClientRequest.setUrlParams(UrlParams.fromInput([["alt", "media"]])),
  );
  const response = yield* storage.execute(request);
  if (response.status === 404) {
    yield* Effect.ignore(response.arrayBuffer);
    return yield* MobileStorageNotFound.make({ key });
  }
  yield* checkGcsStatus(response, operation);
  return response;
});

const getGcsText = Effect.fn("MobileStorageGcs.getText")(function* (
  storage: GcsStorage,
  key: string,
) {
  const response = yield* getGcsObject(storage, key, "getText");
  return yield* response.text.pipe(Effect.timeout(storage.timeout), Effect.mapError(unavailable));
});

const getGcsStream = Effect.fn("MobileStorageGcs.getStream")(function* (
  storage: GcsStorage,
  key: string,
) {
  const response = yield* getGcsObject(storage, key, "getStream");
  return {
    stream: response.stream.pipe(Stream.mapError(unavailable)),
    size: parseContentLength(response.headers["content-length"]),
    contentType: response.headers["content-type"],
  } satisfies MobileStorageStream;
});

const DEFAULT_SIGNED_URL_TTL_SECONDS = 900;
const METADATA_EMAIL_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email";
const IAM_SIGN_BLOB_BASE = "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts";

const IamSignBlobResponse = Schema.Struct({
  signedBlob: Schema.String,
});

const ensureGcsObjectExists = Effect.fnUntraced(function* (storage: GcsStorage, key: string) {
  if (validateKeySegments(key) === undefined) return yield* MobileStorageNotFound.make({ key });
  const objectUrl = `${storage.listUrl}/${encodeURIComponent(key)}`;
  const request = HttpClientRequest.get(objectUrl).pipe(
    HttpClientRequest.setUrlParams(UrlParams.fromInput([["fields", "name"]])),
  );
  const response = yield* storage.execute(request);
  if (response.status === 404) {
    yield* Effect.ignore(response.arrayBuffer);
    return yield* MobileStorageNotFound.make({ key });
  }
  yield* checkGcsStatus(response, "getDownloadUrl");
  yield* Effect.ignore(response.arrayBuffer);
});

const getGcsDownloadUrl = Effect.fn("MobileStorageGcs.getDownloadUrl")(function* (
  storage: GcsStorage,
  bucket: string,
  signer: GcsDownloadUrlSigner,
  ttlSeconds: number,
  key: string,
  options: MobileStorageDownloadOptions,
) {
  yield* ensureGcsObjectExists(storage, key);
  const clientEmail = yield* signer.clientEmail;
  const now = yield* DateTime.now;
  return yield* signGcsV4UrlWithSigner(
    {
      bucket,
      key,
      clientEmail,
      expiresInSeconds: ttlSeconds,
      method: "GET",
      queryParameters: {
        "response-content-disposition": `attachment; filename="${options.filename}"`,
        "response-content-type": options.contentType,
      },
    },
    DateTime.toDateUtc(now),
    (stringToSign) => signer.signHex(clientEmail, stringToSign),
  ).pipe(
    Effect.mapError((error) =>
      error._tag === "MobileStorageUnavailable" ? error : unavailable(error),
    ),
  );
});

const makeMetadataGcsSigner = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  tokens: GcsAccessToken["Service"],
  timeout: Duration.Input,
) {
  const emailRef = yield* Ref.make<string | undefined>(undefined);

  const clientEmail = Effect.gen(function* () {
    const cached = yield* Ref.get(emailRef);
    if (cached !== undefined) return cached;
    const request = HttpClientRequest.get(METADATA_EMAIL_URL).pipe(
      HttpClientRequest.setHeader("Metadata-Flavor", "Google"),
    );
    const response = yield* client
      .execute(request)
      .pipe(Effect.timeout(timeout), Effect.mapError(unavailable));
    yield* checkGcsStatus(response, "getDownloadUrl");
    const rawEmail = yield* response.text.pipe(
      Effect.timeout(timeout),
      Effect.mapError(unavailable),
    );
    const email = Str.trim(rawEmail);
    if (email.length === 0) return yield* unavailable("Metadata server returned empty SA email");
    yield* Ref.set(emailRef, email);
    return email;
  });

  const signHex = Effect.fn("MobileStorageGcs.signBlob")(function* (
    email: string,
    stringToSign: string,
  ) {
    const payload = Buffer.from(stringToSign, "utf8").toString("base64");
    const request = HttpClientRequest.post(
      `${IAM_SIGN_BLOB_BASE}/${encodeURIComponent(email)}:signBlob`,
    ).pipe(HttpClientRequest.bodyJsonUnsafe({ payload }));
    const response = yield* executeGcsRequest(client, tokens, timeout, request);
    yield* checkGcsStatus(response, "signBlob");
    const json = yield* response.json.pipe(Effect.timeout(timeout), Effect.mapError(unavailable));
    const decoded = yield* Schema.decodeUnknownEffect(IamSignBlobResponse)(json).pipe(
      Effect.mapError(unavailable),
    );
    return Buffer.from(decoded.signedBlob, "base64").toString("hex");
  });

  return { clientEmail, signHex } satisfies GcsDownloadUrlSigner;
});

function makeGcsMobileStorage(
  options: MobileStorageGcsOptions,
  client: HttpClient.HttpClient,
  tokens: GcsAccessToken["Service"],
): MobileStorageShape {
  const endpoint = Str.replace(
    trailingSlashes,
    "",
  )(options.endpoint ?? "https://storage.googleapis.com");
  const bucket = encodeURIComponent(options.bucket);
  const timeout = options.timeout ?? Duration.seconds(30);
  const storage: GcsStorage = {
    listUrl: `${endpoint}/storage/v1/b/${bucket}/o`,
    timeout,
    execute: (request) => executeGcsRequest(client, tokens, timeout, request),
  };
  const signer = options.signer;
  const ttlSeconds = options.signedUrlTtlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
  return {
    list: (prefix) => listGcsObjects(storage, prefix),
    getText: (key) => getGcsText(storage, key),
    getStream: (key) => getGcsStream(storage, key),
    getDownloadUrl:
      signer === undefined
        ? undefined
        : (key, downloadOptions) =>
            getGcsDownloadUrl(storage, options.bucket, signer, ttlSeconds, key, downloadOptions),
  };
}

/** GCS-backed `MobileStorage` layer using `HttpClient` and `GcsAccessToken`. */
export const MobileStorageGcs = (
  options: MobileStorageGcsOptions,
): Layer.Layer<MobileStorage, never, HttpClient.HttpClient | GcsAccessToken> =>
  Layer.effect(
    MobileStorage,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const tokens = yield* GcsAccessToken;
      return makeGcsMobileStorage(options, client, tokens);
    }),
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
    const { bucket, endpoint } = config.storage;
    const gcsLayer = Layer.effect(
      MobileStorage,
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        const tokens = yield* GcsAccessToken;
        const signer =
          endpoint === undefined
            ? yield* makeMetadataGcsSigner(client, tokens, Duration.seconds(30))
            : undefined;
        return makeGcsMobileStorage({ bucket, endpoint, signer }, client, tokens);
      }),
    ).pipe(Layer.provide(GcsAccessTokens.metadataServer), Layer.provide(FetchHttpClient.layer));
    return gcsLayer;
  }),
);
