/**
 * Shared HTTP conventions (http-mcp-contracts section 3.2): entity tags, retry keys, paging
 * query fields, status helpers and the binary body schemas of section 3.4.
 */

import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Fn from "effect/Function";
import * as Multipart from "effect/http/Multipart";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/** Strong entity tag holding a revision: `"7"`. Weak tags (W/) and `*` are rejected. */
export const RevisionNumber = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 0, maximum: 9_999_999_999 })),
);
export const EntityTag = Schema.String.pipe(Schema.check(Schema.isPattern(/^"(0|[1-9]\d{0,9})"$/)));
export type EntityTag = typeof EntityTag.Type;
export const parseEntityTag = (tag: EntityTag): number => Number(Str.slice(1, -1)(tag));
export const entityTag = (revision: number): EntityTag => `"${revision}"`;

/**
 * Conditional GET (http-mcp-contracts section 3.2). `If-None-Match` on a list or the change
 * feed: when it matches the current tag the server answers 304 with no body, typed as the
 * `NotModified` failure so existing success types stay unchanged. Collection tags are opaque
 * strong tags (`"42"`, `"42.20261208"`); compare them only for equality.
 */
export const IfNoneMatchHeaders = Schema.Struct({
  "if-none-match": Schema.optional(Schema.String),
});

declare const notModifiedBrand: unique symbol;
interface NotModifiedBrand {
  readonly [notModifiedBrand]: true;
}

/** 304 Not Modified: the client's cached response (its `If-None-Match` tag) is current. */
export class NotModified extends Schema.TaggedError<NotModified, NotModifiedBrand>()(
  "NotModified",
  {},
) {
  static readonly schema = this.pipe(
    HttpApiSchema.status(304),
    HttpApiSchema.asNoContent({ decode: () => NotModified.make() }),
  );
}

/** A strong entity tag header value for an opaque tag value (`42` → `"42"`). */
export const strongTag = (value: string): string => `"${value}"`;

/**
 * Whether an `If-None-Match` header matches `tag` (RFC 9110 13.1.2: weak comparison, `*`
 * matches any current representation, comma-separated lists).
 */
export const ifNoneMatchHits: {
  (tag: string): (header: string | undefined) => boolean;
  (header: string | undefined, tag: string): boolean;
} = Fn.dual(2, (header: string | undefined, tag: string): boolean => {
  if (header === undefined) return false;
  return Arr.some(Str.split(",")(header), (raw) => {
    const candidate = Str.trim(raw);
    if (candidate === "*") return true;
    const opaque = Str.startsWith("W/")(candidate) ? Str.slice(2)(candidate) : candidate;
    return opaque === tag;
  });
});

/** Client-chosen retry key. UUIDv7 recommended. Maps to RequestOptions.requestKey. */
export const IdempotencyKey = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Za-z0-9_-]{8,128}$/)),
);
export type IdempotencyKey = typeof IdempotencyKey.Type;

export const IfMatchHeaders = Schema.Struct({ "if-match": Schema.optional(EntityTag) });
export const IdempotencyHeaders = Schema.Struct({
  "idempotency-key": Schema.optional(IdempotencyKey),
});
export const WriteHeaders = Schema.Struct({
  ...IfMatchHeaders.fields,
  ...IdempotencyHeaders.fields,
});

/** Paging defaults and bounds (AG-UI-1). */
export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 100;

/**
 * Query fields every paged list accepts, merged with the list's own filter fields. HttpApi
 * wraps query schemas in a string-tree codec, so `limit` is declared as an integer and travels
 * as its decimal string.
 */
export const PageQueryFields = {
  cursor: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(512)))),
  limit: Schema.optional(
    Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: PAGE_LIMIT_MAX }))),
  ),
};

/** Endpoint annotation: the success value has a `revision`, so the server sets `ETag` from it. */
export const Revisioned = Context.Reference<boolean>("kvitbit/http/Revisioned", {
  defaultValue: () => false,
});

/** Per-user endpoint rate-limit policy kinds beyond the default credential limit (section 2.5). */
export type EndpointRateLimitKind = "registry" | "themeResolve" | "previewPdf";

/** Endpoint annotation: extra per-user rate limit enforced by EdgeGuard. */
export const EndpointRateLimit = Context.Reference<EndpointRateLimitKind | undefined>(
  "kvitbit/http/EndpointRateLimit",
  { defaultValue: () => undefined },
);

/** JSON request body size limit tiers enforced by EdgeGuard (section 1). */
export type EndpointBodyLimitKind = "default" | "theme" | "taxExport";

/** Endpoint annotation: JSON body size limit tier enforced by EdgeGuard. */
export const EndpointBodyLimit = Context.Reference<EndpointBodyLimitKind>(
  "kvitbit/http/EndpointBodyLimit",
  { defaultValue: () => "default" },
);

export const Created = <S extends Schema.Top>(schema: S): S["Rebuild"] =>
  schema.pipe(HttpApiSchema.status(201));
export const Accepted = <S extends Schema.Top>(schema: S): S["Rebuild"] =>
  schema.pipe(HttpApiSchema.status(202));
export const NoContent = HttpApiSchema.NoContent; // 204
export const AcceptedEmpty = HttpApiSchema.Empty(202);

/** `?disposition=inline` for in-app viewers; downloads default to `attachment`. */
export const Disposition = Schema.Literals(["attachment", "inline"]);
export type Disposition = typeof Disposition.Type;

/** Upload limits and accepted types (section 3.4), also reported by `GET /api/v1/config`. */
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
] as const;
export const BRANDING_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const BRANDING_IMAGE_TYPES = ["image/png", "image/jpeg"] as const;
export const THEME_JSON_MAX_BYTES = 64 * 1024;

/**
 * Streamed binary success bodies: PDFs, attachments, exports (never buffered whole).
 *
 * These schemas declare the content types for OpenAPI and typed clients. A handler whose MIME
 * type varies per response (an attachment, a branding image, a CSV-or-PDF export) or that sets
 * download headers (`Content-Disposition`, `Content-Length`) returns a raw
 * `HttpServerResponse` from `effect/http` instead of a bare stream.
 */
export const PdfBytes = HttpApiSchema.StreamUint8Array({ contentType: "application/pdf" });
export const ImageBytes = HttpApiSchema.StreamUint8Array({
  contentType: [...BRANDING_IMAGE_TYPES],
});
export const AttachmentBytes = HttpApiSchema.StreamUint8Array({
  contentType: [...ATTACHMENT_TYPES],
});
export const ReportExportBytes = HttpApiSchema.StreamUint8Array({
  contentType: ["text/csv; charset=utf-8", "application/pdf"],
});
/** EPO XML for MOJE daně "Načíst ze souboru". */
export const TaxExportXmlBytes = HttpApiSchema.StreamUint8Array({
  contentType: "application/xml; charset=utf-8",
});
export const ZipBytes = HttpApiSchema.StreamUint8Array({ contentType: "application/zip" });

/** One multipart part named `file` (filename and content type), streamed to core. */
/** @public Single-file payload used by the multipart upload contract. */
export const UploadedFile = Multipart.SingleFileSchema;
export const AttachPayload = Schema.Struct({ file: UploadedFile }).pipe(
  HttpApiSchema.asMultipartStream({ maxParts: 1, maxFileSize: ATTACHMENT_MAX_BYTES }),
);
export const BrandingImagePayload = Schema.Struct({ file: UploadedFile }).pipe(
  HttpApiSchema.asMultipartStream({ maxParts: 1, maxFileSize: BRANDING_IMAGE_MAX_BYTES }),
);
