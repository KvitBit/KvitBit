/**
 * BlobStorage on Google Cloud Storage for the hosted deployment (ADR 0003), over the JSON API
 * with no SDK.
 *
 * `put` holds one buffer per upload, reused per chunk: 256 KiB at first, grown once to
 * `chunkSize` (default 8 MiB), so a small body never pays for a full chunk. Adapter-owned payload
 * peaks at `chunkSize` + 256 KiB, during that one growth copy. A body that ends
 * within one chunk goes up as a single media upload; a longer one opens a resumable session and
 * sends each full chunk as it fills, so memory per upload is bounded whatever `maxBytes` is.
 * Both paths can resend what they hold: the media upload is retried whole, a resumable chunk
 * is resumed from the offset GCS reports as persisted. `maxBytes` and the sha256 are checked
 * chunk by chunk while reading; a body over the limit cancels its session, so no object is
 * created. `get` streams the download, `delete` treats 404 as done.
 */

import { type BlobKey, BlobMissing, BlobStorage, BlobUnavailable } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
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
  type RawObjectKey,
  rawKeySegments,
  rawPrefixSegments,
} from "./common";
import { GcsAccessToken } from "./gcs-access-token";

interface GcsBucketReaderOptions {
  readonly bucket: string;
  /** Defaults to `https://storage.googleapis.com`; set for an emulator. */
  readonly endpoint?: string | undefined;
  /** Retries after a transient failure (408, 429, 5xx, transport, timeout). Default 2. */
  readonly retries?: number | undefined;
  /** First retry delay, doubled per retry. Default 200 ms. */
  readonly retryBackoff?: Duration.Input | undefined;
  /** Deadline for response headers, per attempt, and for reading a small response body. */
  readonly timeout?: Duration.Input | undefined;
}

export interface GcsBlobStorageOptions extends GcsBucketReaderOptions {
  /** Longest wait for the next chunk of a download. Default 60 s. */
  readonly idleTimeout?: Duration.Input | undefined;
  /**
   * Size of each resumable chunk and of the upload buffer once grown (peak `chunkSize` + 256 KiB
   * during the single growth copy); a positive multiple of 256 KiB, as GCS requires. Default 8 MiB.
   */
  readonly chunkSize?: number | undefined;
}

const trailingSlashes = /\/+$/;
const persistedRange = /^bytes=0-(\d+)$/;
const chunkGranularity = 256 * 1024;

/** Why an attempt failed when another may succeed. */
class Transient extends Schema.TaggedError<Transient, { readonly brand: unique symbol }>()(
  "Transient",
  { cause: Schema.Defect() },
) {}

const isTransientStatus = (status: number) => status === 408 || status === 429 || status >= 500;

/** `bytes=0-N` from a 308: the persisted byte count, N + 1; none persisted without a header. */
const persistedBytes = (response: HttpClientResponse.HttpClientResponse) => {
  const match = persistedRange.exec(response.headers["range"] ?? "");
  return match?.[1] === undefined ? 0 : Number(match[1]) + 1;
};

type ChunkAnswer =
  | { readonly _tag: "Persisted"; readonly bytes: number }
  | { readonly _tag: "Done" };

type Operation = "put" | "get" | "delete" | "session" | "list" | "stat" | "read";

const makeResponses = (timeout: Duration.Input) => {
  /** Reads a small body under the deadline; "" when it cannot. */
  const bodyText = (response: HttpClientResponse.HttpClientResponse) =>
    response.text.pipe(
      Effect.timeout(timeout),
      Effect.orElseSucceed(() => ""),
    );
  const drain = (response: HttpClientResponse.HttpClientResponse) =>
    response.arrayBuffer.pipe(Effect.timeout(timeout), Effect.ignore);
  /**
   * What GCS answered, for `BlobUnavailable.cause`: never a token, and for a resumable
   * session no body at all, since GCS may echo the session URI (an upload credential) in any
   * form.
   */
  const statusCause = (
    operation: Operation,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.Effect<{ operation: Operation; status: number; body?: string }> =>
    operation === "session"
      ? response.pipe(drain, Effect.as({ operation, status: response.status }))
      : response.pipe(
          bodyText,
          Effect.map((body) => ({
            operation,
            status: response.status,
            body: Str.slice(0, 500)(body),
          })),
        );
  const refused = (operation: Operation, response: HttpClientResponse.HttpClientResponse) =>
    Effect.flatMap(statusCause(operation, response), (cause) =>
      Effect.fail(BlobUnavailable.make({ cause })),
    );
  return { drain, statusCause, refused };
};

const execute = Effect.fn("GcsBlob.execute")(function* (
  client: HttpClient.HttpClient,
  timeout: Duration.Input,
  operation: Operation,
  request: HttpClientRequest.HttpClientRequest,
  token: string,
) {
  // A resumable session URI is an upload credential. Keep the id and Location out of telemetry.
  const urlNames = yield* UrlParams.CurrentRedactedNames;
  const headerNames = yield* Headers.CurrentRedactedNames;
  return yield* client.execute(HttpClientRequest.bearerToken(request, token)).pipe(
    Effect.provideService(UrlParams.CurrentRedactedNames, [...urlNames, "upload_id"]),
    Effect.provideService(Headers.CurrentRedactedNames, [...headerNames, "location"]),
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.fail({ operation, reason: "timeout" }),
    }),
    Effect.mapError((cause) => Transient.make({ cause })),
  );
});

const makeAttempt = (
  client: HttpClient.HttpClient,
  tokens: GcsAccessToken["Service"],
  timeout: Duration.Input,
  { drain, statusCause, refused }: ReturnType<typeof makeResponses>,
) => {
  const getToken = tokens.get.pipe(Effect.mapError((cause) => BlobUnavailable.make({ cause })));
  /**
   * One request. A 401 drops the token and resends once, at once, if a refresh yields a
   * different one. A transient status or a lost connection fails with `Transient`; a token
   * failure is final (the token layer retries on its own).
   */
  return Effect.fn("attempt")(function* (
    operation: Operation,
    request: HttpClientRequest.HttpClientRequest,
  ) {
    const token = yield* getToken;
    let response = yield* execute(client, timeout, operation, request, token);
    if (response.status === 401) {
      yield* tokens.invalidate(token);
      const fresh = yield* getToken;
      if (fresh === token) return yield* refused(operation, response);
      yield* drain(response);
      response = yield* execute(client, timeout, operation, request, fresh);
      if (response.status === 401) return yield* refused(operation, response);
    }
    if (isTransientStatus(response.status)) {
      return yield* Transient.make({ cause: yield* statusCause(operation, response) });
    }
    return response;
  });
};

const makeTransport = (
  client: HttpClient.HttpClient,
  tokens: GcsAccessToken["Service"],
  timeout: Duration.Input,
  retries: number,
  backoff: number,
) => {
  const responses = makeResponses(timeout);
  const attempt = makeAttempt(client, tokens, timeout, responses);
  /** `attempt`, retried with backoff; for requests that can be resent as they are. */
  const send = (operation: Operation, request: HttpClientRequest.HttpClientRequest) =>
    attempt(operation, request).pipe(
      Effect.retry({
        schedule: Schedule.exponential(Duration.millis(backoff)),
        times: retries,
        while: (error) => error._tag === "Transient",
      }),
      Effect.catchTag("Transient", ({ cause }) => Effect.fail(BlobUnavailable.make({ cause }))),
    );
  return { drain: responses.drain, refused: responses.refused, attempt, send, retries, backoff };
};

type Transport = ReturnType<typeof makeTransport>;

const startSession = Effect.fn("startSession")(function* (
  { send, refused, drain }: Transport,
  uploadUrl: string,
  key: BlobKey,
  contentType: string,
) {
  const response = yield* send(
    "put",
    HttpClientRequest.post(uploadUrl).pipe(
      HttpClientRequest.setUrlParams({ uploadType: "resumable", name: key }),
      HttpClientRequest.setHeader("X-Upload-Content-Type", contentType),
    ),
  );
  const location = response.headers["location"];
  if (response.status !== 200 || location === undefined) {
    return yield* refused("put", response);
  }
  yield* drain(response);
  return location;
});

/** Frees an unfinished session; nothing was committed, so failures are ignored. */
const cancelSession = (transport: Transport, session: string) =>
  Effect.ignore(transport.attempt("session", HttpClientRequest.delete(session)));

const answerOf = (
  { drain, refused }: Transport,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<ChunkAnswer, BlobUnavailable> => {
  if (response.status === 308) {
    return Effect.as(drain(response), { _tag: "Persisted", bytes: persistedBytes(response) });
  }
  if (response.status === 200 || response.status === 201) {
    return Effect.as(drain(response), { _tag: "Done" });
  }
  return refused("session", response);
};

/** The next byte offset to send, or undefined when this chunk is complete. */
const nextChunkOffset = (
  answer: ChunkAnswer,
  start: number,
  end: number,
  final: boolean,
): Effect.Effect<number | undefined, BlobUnavailable> => {
  if (answer._tag === "Done") {
    return final
      ? Effect.undefined
      : Effect.fail(BlobUnavailable.make({ cause: "GCS finalized the upload early" }));
  }
  if (answer.bytes === end && !final) return Effect.undefined;
  if (answer.bytes < start || answer.bytes > end) {
    return Effect.fail(
      BlobUnavailable.make({ cause: { reason: "persisted offset out of range", answer } }),
    );
  }
  return Effect.succeed(answer.bytes);
};

const sendChunkRequest = (
  { attempt, send, retries, backoff }: Transport,
  request: HttpClientRequest.HttpClientRequest,
  statusRequest: HttpClientRequest.HttpClientRequest,
  failures: number,
) =>
  attempt("session", request).pipe(
    Effect.map((response) => ({ response, probed: false })),
    Effect.catchTag("Transient", (error) =>
      failures + 1 > retries
        ? Effect.fail(BlobUnavailable.make({ cause: error.cause }))
        : Effect.sleep(Duration.millis(backoff * 2 ** failures)).pipe(
            Effect.andThen(send("session", statusRequest)),
            Effect.map((response) => ({ response, probed: true })),
          ),
    ),
  );

/** Builds the next payload request. An empty tail still needs a status check. */
const chunkRequest = (
  sessionRequest: HttpClientRequest.HttpClientRequest,
  rest: Uint8Array,
  from: number,
  end: number,
  size: string,
) => {
  const range = rest.byteLength === 0 ? `bytes */${size}` : `bytes ${from}-${end - 1}/${size}`;
  return sessionRequest.pipe(
    HttpClientRequest.setHeader("Content-Range", range),
    HttpClientRequest.bodyUint8Array(rest),
  );
};

/**
 * Sends `data`, the bytes at `start`, to the session; `total` is set for the last chunk.
 * After a transient failure, asks GCS what it persisted and resends only the rest.
 */
const sendChunk = (
  transport: Transport,
  session: string,
  data: Uint8Array,
  start: number,
  total: number | undefined,
): Effect.Effect<void, BlobUnavailable> =>
  Effect.gen(function* () {
    const end = start + data.byteLength;
    const size = total === undefined ? "*" : String(total);
    const sessionRequest = HttpClientRequest.put(session);
    const statusRequest = sessionRequest.pipe(
      HttpClientRequest.setHeader("Content-Range", `bytes */${size}`),
    );
    let from = start;
    let failures = 0;
    while (!(failures > transport.retries)) {
      const request = chunkRequest(sessionRequest, data.subarray(from - start), from, end, size);
      const { response, probed } = yield* sendChunkRequest(
        transport,
        request,
        statusRequest,
        failures,
      );
      const answer = yield* answerOf(transport, response);
      const next = yield* nextChunkOffset(answer, start, end, total !== undefined);
      if (next === undefined) return;
      // A probe follows a transient failure; a direct 308 spends a retry only if it made no progress.
      if (probed || next <= from) failures += 1;
      from = next;
    }
    return yield* BlobUnavailable.make({ cause: "resumable upload made no progress" });
  });

const mediaUpload = Effect.fn("mediaUpload")(function* (
  { send, refused, drain }: Transport,
  uploadUrl: string,
  key: BlobKey,
  data: Uint8Array,
  contentType: string,
) {
  const response = yield* send(
    "put",
    HttpClientRequest.post(uploadUrl).pipe(
      HttpClientRequest.setUrlParams({ uploadType: "media", name: key }),
      HttpClientRequest.bodyUint8Array(data, contentType),
    ),
  );
  if (response.status !== 200) return yield* refused("put", response);
  yield* drain(response);
});

interface UploadBuffer {
  buffer: Uint8Array;
  filled: number;
}

// A full chunk is sent only once more bytes arrive, so a body of at most one chunk
// always takes the single-request path.
const appendChunk = Effect.fn("onChunk")(function* (
  state: UploadBuffer,
  chunkSize: number,
  flush: Effect.Effect<void, BlobUnavailable>,
  chunk: Uint8Array,
) {
  let rest = chunk;
  while (rest.byteLength > 0) {
    if (state.filled === chunkSize) yield* flush;
    if (state.filled === state.buffer.byteLength) {
      const grown = new Uint8Array(chunkSize);
      grown.set(state.buffer.subarray(0, state.filled));
      state.buffer = grown;
    }
    const take = Math.min(state.buffer.byteLength - state.filled, rest.byteLength);
    // Copies, so a producer reusing its buffer cannot change what is sent.
    state.buffer.set(rest.subarray(0, take), state.filled);
    state.filled += take;
    rest = rest.subarray(take);
  }
});

const put = Effect.fn("BlobStorage.put")(function* <E = never>(
  transport: Transport,
  uploadUrl: string,
  chunkSize: number,
  key: BlobKey,
  body: Stream.Stream<Uint8Array, E>,
  meta: Parameters<BlobStorage["Service"]["put"]>[2],
) {
  yield* checkKey(key);
  // One buffer per upload, reused for every chunk: it starts small so short bodies
  // stay cheap and grows once, to `chunkSize`.
  const state = {
    buffer: new Uint8Array(Math.min(chunkSize, chunkGranularity)),
    filled: 0,
    sent: 0,
    session: Option.none<string>(),
  };
  /** Sends the full buffer, opening the session first if needed, then reuses it. */
  const flush = Effect.gen(function* () {
    const session = Option.isSome(state.session)
      ? state.session.value
      : yield* startSession(transport, uploadUrl, key, meta.contentType);
    state.session = Option.some(session);
    yield* sendChunk(
      transport,
      session,
      state.buffer.subarray(0, state.filled),
      state.sent,
      undefined,
    );
    state.sent += state.filled;
    state.filled = 0;
  });
  const upload = Effect.gen(function* () {
    const consumed = yield* consumeBounded(
      body,
      meta.maxBytes,
      appendChunk.bind(undefined, state, chunkSize, flush),
    );
    const last = state.buffer.subarray(0, state.filled);
    if (Option.isNone(state.session)) {
      yield* mediaUpload(transport, uploadUrl, key, last, meta.contentType);
    } else {
      yield* sendChunk(transport, state.session.value, last, state.sent, consumed.bytes);
    }
    return consumed;
  });
  const { bytes, sha256 } = yield* upload.pipe(
    Effect.onError((cause) => {
      const logged = Effect.logDebug("GCS upload failed; cancelling its session", cause);
      if (Option.isSome(state.session)) {
        return Effect.andThen(logged, cancelSession(transport, state.session.value));
      }
      return logged;
    }),
  );
  return { key, bytes, sha256 };
});

const get = Effect.fn("BlobStorage.get")(function* (
  { send, refused, drain }: Transport,
  objectUrl: (key: BlobKey) => string,
  idleTimeout: Duration.Input,
  key: BlobKey,
) {
  yield* checkKey(key);
  const response = yield* send(
    "get",
    HttpClientRequest.get(objectUrl(key)).pipe(HttpClientRequest.setUrlParams({ alt: "media" })),
  );
  if (response.status === 404) {
    yield* drain(response);
    return yield* BlobMissing.make({ key });
  }
  if (response.status !== 200) return yield* refused("get", response);
  // An empty object may come with no body at all, which `response.stream` rejects.
  if (response.headers["content-length"] === "0") {
    yield* drain(response);
    return Stream.empty;
  }
  return response.stream.pipe(
    Stream.mapError((cause) => BlobUnavailable.make({ cause })),
    Stream.timeoutOrElse({
      duration: idleTimeout,
      orElse: () =>
        Stream.fail(BlobUnavailable.make({ cause: { operation: "get", reason: "idle timeout" } })),
    }),
  );
});

const remove = Effect.fn("BlobStorage.delete")(function* (
  { send, refused, drain }: Transport,
  objectUrl: (key: BlobKey) => string,
  key: BlobKey,
) {
  yield* checkKey(key);
  const response = yield* send("delete", HttpClientRequest.delete(objectUrl(key)));
  if (response.status !== 200 && response.status !== 204 && response.status !== 404) {
    return yield* refused("delete", response);
  }
  yield* drain(response);
});

const make = (
  options: GcsBlobStorageOptions,
): Effect.Effect<BlobStorage["Service"], never, HttpClient.HttpClient | GcsAccessToken> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const tokens = yield* GcsAccessToken;
    const endpoint = Str.replace(
      trailingSlashes,
      "",
    )(options.endpoint ?? "https://storage.googleapis.com");
    const bucket = encodeURIComponent(options.bucket);
    const objectUrl = (key: BlobKey) =>
      `${endpoint}/storage/v1/b/${bucket}/o/${encodeURIComponent(key)}`;
    const uploadUrl = `${endpoint}/upload/storage/v1/b/${bucket}/o`;
    const timeout = options.timeout ?? Duration.seconds(30);
    const idleTimeout = options.idleTimeout ?? Duration.seconds(60);
    const retries = options.retries ?? 2;
    const backoff = Duration.toMillis(
      Duration.fromInputUnsafe(options.retryBackoff ?? "200 millis"),
    );
    const chunkSize = options.chunkSize ?? 32 * chunkGranularity;
    if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize % chunkGranularity !== 0) {
      return yield* Effect.die(
        new RangeError(`chunkSize must be a positive multiple of 256 KiB: ${chunkSize}`),
      );
    }

    const transport = makeTransport(client, tokens, timeout, retries, backoff);
    return BlobStorage.of({
      put: Effect.fnUntraced(function* <E = never>(
        key: BlobKey,
        body: Stream.Stream<Uint8Array, E>,
        meta: Parameters<BlobStorage["Service"]["put"]>[2],
      ) {
        return yield* put(transport, uploadUrl, chunkSize, key, body, meta);
      }),
      get: get.bind(undefined, transport, objectUrl, idleTimeout),
      delete: remove.bind(undefined, transport, objectUrl),
    });
  });

const GcsListPage = Schema.Struct({
  items: Schema.optional(
    Schema.Struct({
      name: Schema.String,
      timeCreated: Schema.optional(Schema.String),
    }).pipe(Schema.Array),
  ),
  nextPageToken: Schema.optional(Schema.String),
});

const GcsObjectMeta = Schema.Struct({
  name: Schema.String,
  size: Schema.optional(Schema.String),
  contentType: Schema.optional(Schema.String),
  timeCreated: Schema.optional(Schema.String),
  updated: Schema.optional(Schema.String),
});

const parseNonNegativeInt = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

interface GcsListState {
  readonly pageToken: string | undefined;
  readonly seen: ReadonlySet<string>;
}

const buildListParams = (options: BucketListOptions | undefined, pageToken: string | undefined) => {
  const params: Array<readonly [string, string]> = [
    ["fields", "items(name,timeCreated),nextPageToken"],
  ];
  if (options?.prefix !== undefined && options.prefix !== "") {
    params.push(["prefix", options.prefix]);
  }
  if (options?.matchGlob !== undefined && options.matchGlob !== "") {
    params.push(["matchGlob", options.matchGlob]);
  }
  if (pageToken !== undefined && pageToken !== "") {
    params.push(["pageToken", pageToken]);
  }
  return UrlParams.fromInput(params);
};

const readGcsListPage = Effect.fn("GcsBucketReader.listPage")(function* (
  transport: Transport,
  listUrl: string,
  options: BucketListOptions | undefined,
  state: GcsListState,
) {
  const request = HttpClientRequest.get(listUrl).pipe(
    HttpClientRequest.setUrlParams(buildListParams(options, state.pageToken)),
  );
  const response = yield* transport.send("list", request);
  if (response.status < 200 || response.status >= 300) {
    return yield* transport.refused("list", response);
  }
  const page = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(GcsListPage)),
    Effect.mapError((cause) => BlobUnavailable.make({ cause })),
  );
  const entries: ReadonlyArray<BucketObjectEntry> = Arr.map(
    page.items ?? [],
    ({ name, timeCreated }) => ({
      key: name,
      timestampMs: timeCreated === undefined ? undefined : Date.parse(timeCreated),
    }),
  );
  const next = page.nextPageToken;
  if (next === undefined || next === "") {
    return [entries, Option.none<GcsListState>()] as const;
  }
  if (state.seen.has(next)) {
    return yield* BlobUnavailable.make({ cause: "GCS list returned duplicate nextPageToken" });
  }
  const seen = new Set(state.seen);
  seen.add(next);
  return [entries, Option.some<GcsListState>({ pageToken: next, seen })] as const;
});

const listRaw = (
  transport: Transport,
  listUrl: string,
  options?: BucketListOptions,
): Stream.Stream<BucketObjectEntry, BlobUnavailable> => {
  if (options?.prefix !== undefined && rawPrefixSegments(options.prefix) === undefined) {
    return Stream.empty;
  }
  const initial: GcsListState = { pageToken: undefined, seen: new Set() };
  return Stream.paginate(initial, (state) => readGcsListPage(transport, listUrl, options, state));
};

const statRaw = Effect.fn("GcsBucketReader.stat")(function* (
  transport: Transport,
  rawObjectUrl: (key: RawObjectKey) => string,
  key: RawObjectKey,
) {
  if (rawKeySegments(key) === undefined) return yield* BucketObjectNotFound.make({ key });
  const request = HttpClientRequest.get(rawObjectUrl(key)).pipe(
    HttpClientRequest.setUrlParams({ fields: "name,size,contentType,timeCreated,updated" }),
  );
  const response = yield* transport.send("stat", request);
  if (response.status === 404) {
    yield* transport.drain(response);
    return yield* BucketObjectNotFound.make({ key });
  }
  if (response.status < 200 || response.status >= 300) {
    return yield* transport.refused("stat", response);
  }
  const meta = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(GcsObjectMeta)),
    Effect.mapError((cause) => BlobUnavailable.make({ cause })),
  );
  const rawTimestamp = meta.updated ?? meta.timeCreated;
  return {
    key: meta.name,
    size: parseNonNegativeInt(meta.size),
    contentType: meta.contentType,
    timestampMs: rawTimestamp === undefined ? undefined : Date.parse(rawTimestamp),
  } satisfies BucketObjectStat;
});

const openRaw = Effect.fn("GcsBucketReader.open")(function* (
  transport: Transport,
  rawObjectUrl: (key: RawObjectKey) => string,
  key: RawObjectKey,
) {
  if (rawKeySegments(key) === undefined) return yield* BucketObjectNotFound.make({ key });
  const request = HttpClientRequest.get(rawObjectUrl(key)).pipe(
    HttpClientRequest.setUrlParams({ alt: "media" }),
  );
  const response = yield* transport.send("read", request);
  if (response.status === 404) {
    yield* transport.drain(response);
    return yield* BucketObjectNotFound.make({ key });
  }
  if (response.status < 200 || response.status >= 300) {
    return yield* transport.refused("read", response);
  }
  return response;
});

const readRaw = Effect.fn("GcsBucketReader.read")(function* (
  transport: Transport,
  rawObjectUrl: (key: RawObjectKey) => string,
  key: RawObjectKey,
) {
  const response = yield* openRaw(transport, rawObjectUrl, key);
  return {
    stream: response.stream.pipe(Stream.mapError((cause) => BlobUnavailable.make({ cause }))),
    size: parseNonNegativeInt(response.headers["content-length"]),
    contentType: response.headers["content-type"],
  } satisfies BucketObjectRead;
});

const readRawText = Effect.fn("GcsBucketReader.readText")(function* (
  transport: Transport,
  rawObjectUrl: (key: RawObjectKey) => string,
  timeout: Duration.Input,
  key: RawObjectKey,
) {
  const response = yield* openRaw(transport, rawObjectUrl, key);
  return yield* response.text.pipe(
    Effect.timeout(timeout),
    Effect.mapError((cause) => BlobUnavailable.make({ cause })),
  );
});

const makeReader = (
  options: GcsBucketReaderOptions,
): Effect.Effect<BucketReader, never, HttpClient.HttpClient | GcsAccessToken> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const tokens = yield* GcsAccessToken;
    const endpoint = Str.replace(
      trailingSlashes,
      "",
    )(options.endpoint ?? "https://storage.googleapis.com");
    const bucket = encodeURIComponent(options.bucket);
    const listUrl = `${endpoint}/storage/v1/b/${bucket}/o`;
    const rawObjectUrl = (key: RawObjectKey) => `${listUrl}/${encodeURIComponent(key)}`;
    const timeout = options.timeout ?? Duration.seconds(30);
    const retries = options.retries ?? 2;
    const backoff = Duration.toMillis(
      Duration.fromInputUnsafe(options.retryBackoff ?? "200 millis"),
    );
    const transport = makeTransport(client, tokens, timeout, retries, backoff);
    return {
      list: (listOptions) => listRaw(transport, listUrl, listOptions),
      stat: (key) => statRaw(transport, rawObjectUrl, key),
      read: (key) => readRaw(transport, rawObjectUrl, key),
      readText: (key) => readRawText(transport, rawObjectUrl, timeout, key),
    } satisfies BucketReader;
  });

export const GcsBlobStorage = {
  make,
  makeReader,
  layer: (
    options: GcsBlobStorageOptions,
  ): Layer.Layer<BlobStorage, never, HttpClient.HttpClient | GcsAccessToken> =>
    Layer.effect(BlobStorage, make(options)),
  /** Reads the bucket from `BLOB_GCS_BUCKET`. */
  layerConfig: (
    bucket: Config.Config<string> = Config.NonEmptyString("BLOB_GCS_BUCKET"),
  ): Layer.Layer<BlobStorage, Config.ConfigError, HttpClient.HttpClient | GcsAccessToken> =>
    bucket.pipe(
      Effect.flatMap((name) => make({ bucket: name })),
      Layer.effect(BlobStorage),
    ),
} as const;
