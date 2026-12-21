/**
 * Pure helpers behind the Transfer port (ui-port-contracts 5.3): URLs, auth headers and the
 * mapping of a raw HTTP response (multipart upload, file download) to the same UiError the typed
 * client produces, so screens and the capture queue handle both paths alike.
 */

import {
  InvalidBotProof,
  OriginRejected,
  PayloadTooLarge,
  PreconditionFailed,
  PreconditionRequired,
  RateLimited,
  Unauthorized,
} from "@kvitbit/api-contract";
import { Conflict, Forbidden, Invalid, NotFound, Unavailable } from "@kvitbit/domain/contract";
import { dispositionFileName } from "@kvitbit/ui-port";
import { UiError } from "@kvitbit/ui-port/api";
import type { Credentials } from "@kvitbit/ui-port/api/transport";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as EffectString from "effect/String";

export const FileUriRef = Schema.TaggedStruct("FileUri", {
  uri: Schema.String,
});
export type FileUriRef = typeof FileUriRef.Type;

export const ObjectUrlRef = Schema.TaggedStruct("ObjectUrl", {
  url: Schema.String,
});
export type ObjectUrlRef = typeof ObjectUrlRef.Type;

export const IndexedDbBlobRef = Schema.TaggedStruct("IndexedDbBlob", {
  userId: Schema.String,
  key: Schema.String,
});
export type IndexedDbBlobRef = typeof IndexedDbBlobRef.Type;

export const UnavailableReceiptRef = Schema.TaggedStruct("UnavailableReceipt", {
  key: Schema.String,
});
export type UnavailableReceiptRef = typeof UnavailableReceiptRef.Type;

/** Explicit location of a locally held file; replaces prefix-sniffed string refs (L-24). */
export const SavedFileRef = Schema.Union([
  FileUriRef,
  ObjectUrlRef,
  IndexedDbBlobRef,
  UnavailableReceiptRef,
]);
export type SavedFileRef = typeof SavedFileRef.Type;

export const fileUriRef = (uri: string): FileUriRef => ({ _tag: "FileUri", uri });
export const objectUrlRef = (url: string): ObjectUrlRef => ({ _tag: "ObjectUrl", url });
export const indexedDbBlobRef = ({
  userId,
  key,
}: {
  readonly userId: string;
  readonly key: string;
}): IndexedDbBlobRef => ({
  _tag: "IndexedDbBlob",
  userId,
  key,
});
export const unavailableReceiptRef = (key: string): UnavailableReceiptRef => ({
  _tag: "UnavailableReceipt",
  key,
});

/** IndexedDB object-store key for a persisted web capture blob. */
export const idbBlobStoreKey = (ref: IndexedDbBlobRef): string => `${ref.userId}:${ref.key}`;

/** Displayable URI for `<Image source={{ uri }} />` or null when the ref is not directly renderable. */
export const savedFileDisplayUri = (ref: SavedFileRef): string | null => {
  switch (ref._tag) {
    case "FileUri":
      return ref.uri;
    case "ObjectUrl":
      return ref.url;
    case "IndexedDbBlob":
    case "UnavailableReceipt":
      return null;
  }
};

/** Backwards-compatible boundary decoder for legacy persisted string refs in capture journals. */
const decodeLegacySavedFileRef = (raw: string): SavedFileRef => {
  if (EffectString.startsWith("missing-receipt:")(raw)) {
    return unavailableReceiptRef(EffectString.slice(16)(raw));
  }
  if (EffectString.startsWith("idb:")(raw)) {
    const rest = EffectString.slice(4)(raw);
    return Option.match(EffectString.indexOf(":")(rest), {
      onNone: () => indexedDbBlobRef({ userId: "anon", key: rest }),
      onSome: (sep) =>
        indexedDbBlobRef({
          userId: EffectString.slice(0, sep)(rest),
          key: EffectString.slice(sep + 1)(rest),
        }),
    });
  }
  if (EffectString.startsWith("blob:")(raw) || EffectString.startsWith("data:")(raw)) {
    return objectUrlRef(raw);
  }
  return fileUriRef(raw);
};

/** Decodes canonical `SavedFileRef` structs or legacy persisted string refs; always encodes canonically. */
export const PersistedSavedFileRef = Schema.Union([SavedFileRef, Schema.String]).pipe(
  Schema.decodeTo(
    SavedFileRef,
    SchemaTransformation.transform<SavedFileRef, SavedFileRef | string>({
      decode: (input) => (Predicate.isString(input) ? decodeLegacySavedFileRef(input) : input),
      encode: (ref) => ref,
    }),
  ),
);

/** A file the app holds locally: a native file URI, a web object URL, an IDB blob, or a tombstone. */
export interface SavedFile {
  readonly ref: SavedFileRef;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}

/** A captured file: `sha256` drives dedupe and attach idempotency (core rule C6). */
export interface LocalFile extends SavedFile {
  readonly sha256: string;
}

export type TransferResult<A> =
  | { readonly _tag: "Ok"; readonly value: A }
  | { readonly _tag: "Err"; readonly error: UiError };

export const done = <A>(value: A): TransferResult<A> => ({ _tag: "Ok", value });
export const failed = <A = never>(error: UiError): TransferResult<A> => ({ _tag: "Err", error });

/** Where and as whom raw transfers go: the same origin and credentials as the typed client. */
export interface TransferTarget {
  readonly origin: string;
  readonly credentials: Credentials;
}

/** `origin + /api/v1 + path`, with the query's defined values appended. */
const trailingSlashes = /\/+$/;
const isTokenText = Schema.is(Schema.String);

type Query = Readonly<Record<string, string | undefined>>;

export const apiUrl: {
  (path: string, query?: Query): (origin: string) => string;
  (origin: string, path: string, query?: Query): string;
} = Fn.dual(
  (args) => Predicate.isString(args[1]),
  (origin: string, path: string, query: Query = {}): string => {
    const base = `${EffectString.replace(trailingSlashes, "")(origin)}/api/v1${EffectString.startsWith("/")(path) ? path : `/${path}`}`;
    const pairs = EffectArray.filter(
      EffectRecord.toEntries(query),
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    if (pairs.length === 0) return base;
    return `${base}?${EffectArray.join(
      EffectArray.map(pairs, ([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`),
      "&",
    )}`;
  },
);

/** Bearer on Android; nothing on the web, where the session cookie rides along. */
export const authHeaders = (credentials: Credentials): Record<string, string> =>
  credentials._tag === "Bearer"
    ? {
        authorization: `Bearer ${isTokenText(credentials.token) ? credentials.token : Redacted.value(credentials.token)}`,
      }
    : {};

const WireErrorBody = Schema.Union([
  NotFound,
  Forbidden,
  Invalid,
  Conflict,
  Unavailable,
  Unauthorized,
  PreconditionFailed,
  PreconditionRequired,
  RateLimited,
  PayloadTooLarge,
  InvalidBotProof,
  OriginRejected,
]);
const decodeWire = Schema.decodeUnknownOption(WireErrorBody);

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

export const parseJson = (text: string): unknown =>
  EffectString.trim(text) === "" ? null : Option.getOrElse(decodeJson(text), () => text);

/**
 * A non-2xx response to UiError: the declared error body when it decodes, else by status
 * (413 without a body still reads as too large; anything else is Unexpected with the request id).
 */
export const errorFromResponse = ({
  status,
  body,
  requestId = null,
}: {
  readonly status: number;
  readonly body: unknown;
  readonly requestId?: string | null;
}): UiError => {
  const decoded = decodeWire(body);
  if (Option.isSome(decoded)) return decoded.value;
  if (status === 0) return UiError.offline;
  if (status === 413) return PayloadTooLarge.make({ limitBytes: 0 });
  return UiError.unexpected(status, requestId);
};

export const isSuccess = (status: number): boolean => status >= 200 && status < 300;

/** A file name safe to use as a path segment (download targets). */
export const safeFileName = (name: string): string => {
  const cleaned = EffectString.replace(
    /^-+|-+$/g,
    "",
  )(EffectString.replace(/[^A-Za-z0-9._-]+/g, "-")(name));
  return cleaned === "" ? "file" : cleaned;
};

/** Encodes a POST download's JSON body; a value JSON cannot hold fails instead of throwing. */
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
export const jsonBody = (value: Schema.Json) => encodeJson(value);

/** The saved download: the server's name and media type win over the request's fallbacks. */
export const downloadedFile = (input: {
  readonly ref: SavedFileRef;
  readonly size: number;
  readonly request: { readonly filename: string; readonly contentType?: string | undefined };
  readonly disposition: string | null;
  readonly contentType: string | null;
}): SavedFile => {
  const contentType =
    input.contentType === null || input.contentType === ""
      ? input.request.contentType
      : input.contentType;
  return {
    ref: input.ref,
    name: dispositionFileName({ header: input.disposition, fallback: input.request.filename }),
    contentType:
      contentType === undefined || contentType === "" ? "application/octet-stream" : contentType,
    size: input.size,
  };
};
