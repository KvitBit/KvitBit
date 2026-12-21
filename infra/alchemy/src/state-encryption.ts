/**
 * Native Alchemy 2.0 state encryption (`alchemy/State/PassphraseEncryption` +
 * `alchemy/State/StateEncryption`) with a transitional `StateCodec` that opens legacy
 * `kvitbit:sealed:1:` objects and marks them `stale() = true` so unpatched `makeBucketState`
 * rewrites them in-place to Alchemy's native `alchemy:sealed:1:passphrase:...` format.
 *
 * Retires the fake `"running"` Action envelope (`Kvitbit.EncryptedState`) and the
 * `patches/alchemy@2.0.0-beta.88.patch` `rewrite` hook.
 */

// @effect-diagnostics-next-line nodeBuiltinImport:off -- Legacy kvitbit:sealed:1: decoder requires AES-256-GCM + scrypt.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import * as GcpCredentials from "@alchemy.run/gcp/Credentials";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import {
  type BucketObjects,
  makeBucketState,
  type WriteCondition,
} from "alchemy/State/BucketState";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { State, StateStoreError } from "alchemy/State/State";
import { encodeState, reviveState } from "alchemy/State/StateEncoding";
import { type SealingScope, type StateCodec, stateCodec } from "alchemy/State/StateEncryption";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Str from "effect/String";

const LEGACY_PREFIX = "kvitbit:sealed:1:";
const LEGACY_RECORD_TYPE = "Kvitbit.EncryptedState";
const GCS_API = "https://storage.googleapis.com";

interface LegacyAddress {
  readonly stack: string;
  readonly stage: string;
  readonly fqn?: string | undefined;
}

const LegacyActionEnvelopeSchema = Schema.Struct({
  kind: Schema.Literal("action"),
  actionType: Schema.Literal(LEGACY_RECORD_TYPE),
  fqn: Schema.String,
  input: Schema.String,
});

/**
 * Wraps Alchemy's native `StateCodec` (backed by `passphraseEncryption` or `plainCodec`) so
 * pre-existing `kvitbit:sealed:1:` objects decode cleanly and report `stale() = true`, causing
 * `makeBucketState` to rewrite them in-place to native `alchemy:sealed:1:` format on read.
 */
export const makeTransitionalStateCodec = ({
  base,
  legacyPassphrase,
}: {
  readonly base: StateCodec;
  readonly legacyPassphrase?: Redacted.Redacted<string> | undefined;
}): StateCodec => {
  const opener = legacyPassphrase === undefined ? undefined : makeLegacyOpener(legacyPassphrase);

  return {
    encode: base.encode,
    encodeJson: base.encodeJson,
    decode: <T>(scope: SealingScope, text: string, what: string) => {
      const legacy = parseLegacyText(text);
      return legacy === undefined
        ? base.decode<T>(scope, text, what)
        : decodeLegacyEntry<T>(opener, scope, legacy);
    },
    decodeJson: <T>(
      scope: SealingScope,
      json: Parameters<StateCodec["decodeJson"]>[1],
      what: string,
    ) => {
      const legacy = parseLegacyJsonValue(json);
      return legacy === undefined
        ? base.decodeJson<T>(scope, json, what)
        : decodeLegacyEntry<T>(opener, scope, legacy);
    },
    open: (scope, text) => {
      const legacy = parseLegacyText(text);
      return legacy === undefined
        ? base.open(scope, text)
        : openLegacyValue(opener, scope, legacy).pipe(Effect.map(formatLegacyOpenJson));
    },
    stale: (text) => isLegacySealedText(text) || base.stale(text),
    staleJson: (json) => parseLegacyJsonValue(json) !== undefined || base.staleJson(json),
  };
};

export function isLegacySealedText(text: string): boolean {
  return parseLegacyText(text) !== undefined;
}

const isLegacyActionEnvelope = Schema.is(LegacyActionEnvelopeSchema);
const decodeLegacyString = Schema.decodeUnknownOption(Schema.String);
const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function deriveLegacyKey(passphrase: Redacted.Redacted<string>, salt: Uint8Array) {
  return scryptSync(Redacted.value(passphrase), salt, 32, {
    N: 2 ** 15,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
}

function legacyAssociatedData({ stack, stage, fqn }: LegacyAddress) {
  // @effect-diagnostics-next-line globalJson:off -- Legacy AAD tuple is a string array with optional undefined slot.
  return Buffer.from(JSON.stringify([stack, stage, fqn]));
}

function missingPassphraseError() {
  return new StateStoreError({
    message: "ALCHEMY_STATE_PASSPHRASE is required to read encrypted state",
  });
}

function makeLegacyOpener(passphrase: Redacted.Redacted<string>) {
  const readKeys = new Map<string, Buffer>();
  return Effect.fn("StateEncryption.openLegacy")(function* (
    address: LegacyAddress,
    sealed: string,
  ) {
    if (!Str.startsWith(LEGACY_PREFIX)(sealed)) {
      return yield* new StateStoreError({ message: "Missing legacy encrypted state envelope" });
    }
    const bytes = Buffer.from(Str.slice(LEGACY_PREFIX.length)(sealed), "base64");
    if (bytes.length < 44) {
      return yield* new StateStoreError({ message: "Truncated legacy encrypted state" });
    }
    return yield* Effect.try({
      try: (): unknown => {
        const salt = bytes.subarray(0, 16);
        const saltId = salt.toString("base64");
        const key = readKeys.get(saltId) ?? deriveLegacyKey(passphrase, salt);
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(16, 28))
          .setAAD(legacyAssociatedData(address))
          .setAuthTag(bytes.subarray(-16));
        const plaintext = Buffer.concat([
          decipher.update(bytes.subarray(28, -16)),
          decipher.final(),
        ]);
        readKeys.set(saltId, key);
        // @effect-diagnostics-next-line globalJsonInEffect:off -- Alchemy state decoding requires its reviver.
        return JSON.parse(plaintext.toString("utf8"), reviveState).value;
      },
      catch: () =>
        new StateStoreError({ message: "Could not open legacy encrypted Alchemy state" }),
    });
  });
}

/** Helper for tests verifying migration of legacy `kvitbit:sealed:1:` state objects. */
export const sealLegacyObjectForTest = (params: {
  readonly passphrase: Redacted.Redacted<string>;
  readonly stack: string;
  readonly stage: string;
  readonly fqn?: string | undefined;
  readonly value: unknown;
}): string => {
  const salt = randomBytes(16);
  const key = deriveLegacyKey(params.passphrase, salt);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(legacyAssociatedData(params));
  // @effect-diagnostics-next-line globalJson:off -- Matches the legacy kvitbit:sealed:1: wire format.
  const payload = JSON.stringify({ value: encodeState(params.value) });
  const sealed =
    LEGACY_PREFIX +
    Buffer.concat([salt, iv, cipher.update(payload), cipher.final(), cipher.getAuthTag()]).toString(
      "base64",
    );
  if (params.fqn === undefined) {
    // @effect-diagnostics-next-line globalJson:off -- Matches legacy serialized output envelope.
    return JSON.stringify(sealed);
  }
  // @effect-diagnostics-next-line globalJson:off -- Matches legacy Kvitbit.EncryptedState action envelope.
  return JSON.stringify({
    kind: "action",
    actionType: LEGACY_RECORD_TYPE,
    fqn: params.fqn,
    logicalId: params.fqn,
    status: "running",
    downstream: [],
    inputHash: "",
    input: sealed,
  });
};

type LegacyParsed =
  | { readonly kind: "record"; readonly fqn: string; readonly sealed: string }
  | { readonly kind: "output"; readonly sealed: string }
  | undefined;

function parseLegacyJsonValue<V>(parsed: V): LegacyParsed {
  if (isLegacyActionEnvelope(parsed) && Str.startsWith(LEGACY_PREFIX)(parsed.input)) {
    return { kind: "record", fqn: parsed.fqn, sealed: parsed.input };
  }
  const text = decodeLegacyString(parsed);
  if (text._tag === "Some" && Str.startsWith(LEGACY_PREFIX)(text.value)) {
    return { kind: "output", sealed: text.value };
  }
  return undefined;
}

function parseLegacyText(text: string): LegacyParsed {
  if (!Str.includes(LEGACY_PREFIX)(text)) return undefined;
  const parsed = decodeUnknownJson(text);
  return parsed._tag === "Some" ? parseLegacyJsonValue(parsed.value) : undefined;
}

type LegacyOpener = ReturnType<typeof makeLegacyOpener>;

function openLegacyValue(
  opener: LegacyOpener | undefined,
  scope: SealingScope,
  legacy: NonNullable<LegacyParsed>,
) {
  if (opener === undefined) return Effect.fail(missingPassphraseError());
  const target =
    legacy.kind === "record"
      ? { stack: scope.stack, stage: scope.stage, fqn: legacy.fqn }
      : { stack: scope.stack, stage: scope.stage };
  return opener(target, legacy.sealed);
}

function formatLegacyOpenJson<V>(value: V): string {
  // @effect-diagnostics-next-line globalJson:off -- Matches Alchemy StateCodec.open JSON contract.
  return JSON.stringify(encodeState(value), null, 2);
}

function decodeLegacyEntry<T>(
  opener: LegacyOpener | undefined,
  scope: SealingScope,
  legacy: NonNullable<LegacyParsed>,
) {
  return openLegacyValue(opener, scope, legacy).pipe(
    Effect.map(
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: Legacy authenticated payload was T before serialization.
      (value) => value as T,
    ),
  );
}

const ListObjectsPageSchema = Schema.Struct({
  items: Schema.Struct({ name: Schema.String }).pipe(Schema.Array, Schema.optionalKey),
  prefixes: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  nextPageToken: Schema.optionalKey(Schema.String),
});

const UploadedObjectSchema = Schema.Struct({
  generation: Schema.optionalKey(Schema.String),
});

const gcsError = (message: string, cause?: Error | object) =>
  new StateStoreError({
    message,
    ...(cause instanceof Error && { cause }),
  });

const isOkStatus = (status: number): boolean => status >= 200 && status < 300;

interface GcsStateTransport {
  readonly encodedBucket: string;
  readonly execute: (
    req: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<Effect.Success<ReturnType<HttpClient.HttpClient["execute"]>>, StateStoreError>;
}

const listGcsPage = Effect.fn("GcsState.listPage")(function* (
  transport: GcsStateTransport,
  prefix: string,
  delimiter: string | undefined,
  pageToken: string | undefined,
) {
  const params = UrlParams.fromInput({
    prefix,
    delimiter,
    pageToken,
    fields: "items(name),prefixes,nextPageToken",
  });
  const req = HttpClientRequest.get(`${GCS_API}/storage/v1/b/${transport.encodedBucket}/o`).pipe(
    HttpClientRequest.setUrlParams(params),
  );
  const res = yield* transport.execute(req);
  if (!isOkStatus(res.status)) {
    return yield* gcsError(`GCS state list returned HTTP ${res.status}`);
  }
  return yield* res.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ListObjectsPageSchema)),
    Effect.mapError((cause) => gcsError("Invalid GCS state list response", cause)),
  );
});

const listGcsPages = Effect.fn("GcsState.listPages")(function* (
  transport: GcsStateTransport,
  prefix: string,
  delimiter?: string,
) {
  const items: Array<string> = [];
  const prefixes: Array<string> = [];
  let pageToken: string | undefined;
  do {
    const page = yield* listGcsPage(transport, prefix, delimiter, pageToken);
    for (const item of page.items ?? []) items.push(item.name);
    for (const entry of page.prefixes ?? []) prefixes.push(entry);
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined && pageToken !== "");
  return { items, prefixes };
});

const readGcsObject = Effect.fn("GcsState.read")(function* (
  transport: GcsStateTransport,
  key: string,
) {
  const req = HttpClientRequest.get(
    `${GCS_API}/storage/v1/b/${transport.encodedBucket}/o/${encodeURIComponent(key)}`,
  ).pipe(HttpClientRequest.setUrlParams(UrlParams.fromInput({ alt: "media" })));
  const res = yield* transport.execute(req);
  if (res.status === 404) return;
  if (!isOkStatus(res.status)) {
    return yield* gcsError(`GCS state read returned HTTP ${res.status}`);
  }
  const text = yield* res.text.pipe(
    Effect.mapError((cause) => gcsError("Could not read GCS state body", cause)),
  );
  return { text, version: res.headers["x-goog-generation"] ?? "" };
});

const writeConditionHeader = (condition?: WriteCondition): string | undefined => {
  if (condition === undefined) return undefined;
  return "ifAbsent" in condition ? "0" : condition.ifVersion;
};

const writeGcsObject = Effect.fn("GcsState.write")(function* (
  transport: GcsStateTransport,
  key: string,
  body: string,
  condition?: WriteCondition,
) {
  const req = HttpClientRequest.post(
    `${GCS_API}/upload/storage/v1/b/${transport.encodedBucket}/o`,
  ).pipe(
    HttpClientRequest.setUrlParams(
      UrlParams.fromInput({
        uploadType: "media",
        name: key,
        ifGenerationMatch: writeConditionHeader(condition),
      }),
    ),
    HttpClientRequest.setBody(HttpBody.text(body, "application/json")),
  );
  const res = yield* transport.execute(req);
  if (res.status === 412) return;
  if (!isOkStatus(res.status)) {
    return yield* gcsError(`GCS state write returned HTTP ${res.status}`);
  }
  const uploaded = yield* res.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(UploadedObjectSchema)),
    Effect.mapError((cause) => gcsError("Invalid GCS state write response", cause)),
  );
  return uploaded.generation ?? "";
});

const deleteGcsObject = Effect.fn("GcsState.deleteOne")(function* (
  transport: GcsStateTransport,
  key: string,
  ifVersion?: string,
) {
  const req = HttpClientRequest.delete(
    `${GCS_API}/storage/v1/b/${transport.encodedBucket}/o/${encodeURIComponent(key)}`,
  ).pipe(
    HttpClientRequest.setUrlParams(
      UrlParams.fromInput(ifVersion === undefined ? {} : { ifGenerationMatch: ifVersion }),
    ),
  );
  const res = yield* transport.execute(req);
  if (res.status === 404 || res.status === 412 || isOkStatus(res.status)) return;
  return yield* gcsError(`GCS state delete returned HTTP ${res.status}`);
});

const makeGcsBucketObjects = (
  bucket: string,
  http: HttpClient.HttpClient,
  accessToken: Effect.Effect<string, StateStoreError>,
): BucketObjects => {
  const transport: GcsStateTransport = {
    encodedBucket: encodeURIComponent(bucket),
    execute: Effect.fn("GcsState.execute")(function* (req) {
      const token = yield* accessToken;
      return yield* http
        .execute(HttpClientRequest.bearerToken(req, token))
        .pipe(Effect.mapError((cause) => gcsError("GCS state store request failed", cause)));
    }),
  };

  return {
    listKeys: (prefix) => Effect.map(listGcsPages(transport, prefix), (page) => page.items),
    listChildren: (prefix) =>
      Effect.map(listGcsPages(transport, prefix, "/"), (page) =>
        Arr.map(page.prefixes, (entry) => Str.slice(prefix.length, -1)(entry)),
      ),
    read: (key) => readGcsObject(transport, key),
    write: (key, body, condition) => writeGcsObject(transport, key, body, condition),
    delete: (key, ifVersion) => deleteGcsObject(transport, key, ifVersion),
    deleteMany: (keys) =>
      Effect.forEach(keys, (key) => deleteGcsObject(transport, key), {
        concurrency: 16,
        discard: true,
      }),
  };
};

const defaultGcpCredentialsLayer = GcpCredentials.fromChain().pipe(
  Layer.provide(BunFileSystem.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.orDie,
);

/**
 * Native Alchemy 2.0 GCS state layer backed by `passphraseEncryption` (`StateEncryption`) and
 * `makeBucketState` with the transitional `kvitbit:sealed:1:` migration codec.
 */
export const makeTransitionalGcsState = (options: {
  readonly bucketName: string;
  readonly passphrase?: Redacted.Redacted<string> | undefined;
  readonly prefix?: string | undefined;
  readonly httpClient?: Layer.Layer<HttpClient.HttpClient> | undefined;
  readonly credentials?: Layer.Layer<GcpCredentials.Credentials> | undefined;
}) => {
  const encryptionLayer =
    options.passphrase === undefined
      ? Layer.empty
      : passphraseEncryption({ passphrase: options.passphrase });

  return Layer.effect(
    State,
    Effect.gen(function* () {
      if (options.passphrase !== undefined && Redacted.value(options.passphrase).length === 0) {
        return yield* Effect.die("ALCHEMY_STATE_PASSPHRASE is empty");
      }
      const scope = yield* Effect.scope;
      const random = yield* SecureRandom.SecureRandom;
      const base = yield* stateCodec;
      const codec = makeTransitionalStateCodec({ base, legacyPassphrase: options.passphrase });
      const http = yield* HttpClient.HttpClient;
      const credentials = yield* GcpCredentials.Credentials;
      const accessToken = credentials.pipe(
        Effect.mapBoth({
          onSuccess: (cfg) => Redacted.value(cfg.accessToken),
          onFailure: (cause) => gcsError("Could not acquire GCP credentials for state", cause),
        }),
      );
      const make = makeBucketState({
        id: "gcs",
        label: "Cloud Storage",
        ...(options.prefix !== undefined && { prefix: options.prefix }),
        objects: Effect.succeed(makeGcsBucketObjects(options.bucketName, http, accessToken)),
        codec,
      }).pipe(
        Effect.provideService(SecureRandom.SecureRandom, random),
        Scope.provide(scope),
        Effect.orDie,
      );
      return yield* Effect.cached(make);
    }),
  ).pipe(
    Layer.provide(encryptionLayer),
    Layer.provide(SecureRandom.layerWebCrypto),
    Layer.provide(options.credentials ?? defaultGcpCredentialsLayer),
    Layer.provide(options.httpClient ?? FetchHttpClient.layer),
    Layer.orDie,
  );
};
