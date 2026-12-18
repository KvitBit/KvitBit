/**
 * Short-lived HMAC-signed capability URLs for programmatic PDF downloads from MCP `get_document_pdf`.
 * Allows MCP hosts and bots that drop binary `resource.blob` blocks to fetch the PDF over plain HTTPS.
 */

import {
  MCP_PDF_DOWNLOAD_PATH,
  MCP_PDF_DOWNLOAD_TTL_SECONDS,
  normalizeScopes,
} from "@kvitbit/api-contract";
import {
  Caller,
  DocumentId,
  Documents,
  Locale,
  type MemberCaller,
  PdfTemplate,
  Scope,
  Unavailable,
  UserId,
  WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import { CryptoHasher } from "bun";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { compact, downloadResponse } from "../http/conventions";
import type { AuthenticatedMcpCaller } from "./caller";
import type { McpConfigValues } from "./config";

const PdfDownloadPayload = Schema.Struct({
  w: WorkspaceId,
  u: UserId,
  g: Schema.NonEmptyString,
  a: Locale,
  d: DocumentId,
  t: Schema.optional(PdfTemplate),
  l: Schema.optional(Locale),
  e: Schema.Finite,
});

type PdfDownloadPayload = typeof PdfDownloadPayload.Type;

const encodePayload = Schema.encodeEffect(Schema.fromJsonString(PdfDownloadPayload));
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(PdfDownloadPayload));

export const signEncodedPayload: {
  (encodedPayload: string): (key: Uint8Array) => string;
  (key: Uint8Array, encodedPayload: string): string;
} = Fn.dual(2, (key: Uint8Array, encodedPayload: string): string =>
  new CryptoHasher("sha256", key).update(encodedPayload).digest("base64url"),
);

export const signaturesMatch: {
  (actual: string): (expected: string) => boolean;
  (expected: string, actual: string): boolean;
} = Fn.dual(2, (expected: string, actual: string): boolean => {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.byteLength !== actualBuf.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < expectedBuf.byteLength; i++) {
    diff |= (expectedBuf[i] ?? 0) ^ (actualBuf[i] ?? 0);
  }
  return diff === 0;
});

export interface MintedPdfDownload {
  readonly url: string;
  readonly expiresAt: string;
}

/** Mints a short-lived signed HTTPS download URL for an already-authorized `get_document_pdf` call. */
export const mintPdfDownloadLink = Effect.fn("mintPdfDownloadLink")(function* (
  config: McpConfigValues,
  caller: MemberCaller,
  grant: AuthenticatedMcpCaller["grant"],
  input: {
    readonly documentId: DocumentId;
    readonly template?: PdfTemplate | undefined;
    readonly language?: Locale | undefined;
  },
): Effect.fn.Return<MintedPdfDownload> {
  const nowMs = yield* Clock.currentTimeMillis;
  const expiresAtMs = nowMs + MCP_PDF_DOWNLOAD_TTL_SECONDS * 1000;
  const payload: PdfDownloadPayload = {
    w: caller.workspaceId,
    u: caller.userId,
    g: grant.grantId,
    a: caller.locale,
    d: input.documentId,
    e: expiresAtMs,
    ...(input.template !== undefined ? { t: input.template } : undefined),
    ...(input.language !== undefined ? { l: input.language } : undefined),
  };
  const json = yield* encodePayload(payload).pipe(Effect.orDie);
  const encodedPayload = Buffer.from(json, "utf8").toString("base64url");
  const signature = signEncodedPayload(config.pdfDownloadKey, encodedPayload);
  return {
    url: `${config.appOrigin}${MCP_PDF_DOWNLOAD_PATH}?token=${encodedPayload}.${signature}`,
    expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMs)),
  };
});

/** Verifies signature, schema, and expiry of a signed PDF download token. */
export const verifyPdfDownloadToken = Effect.fn("verifyPdfDownloadToken")(function* (
  config: McpConfigValues,
  token: string,
): Effect.fn.Return<Option.Option<PdfDownloadPayload>> {
  const parts = Str.split(token, ".");
  if (parts.length !== 2) return Option.none();
  const [encodedPayload, signature] = parts;
  if (
    encodedPayload === undefined ||
    signature === undefined ||
    encodedPayload.length === 0 ||
    signature.length === 0
  ) {
    return Option.none();
  }
  const expected = signEncodedPayload(config.pdfDownloadKey, encodedPayload);
  if (!signaturesMatch(expected, signature)) return Option.none();
  const decodedJson = Buffer.from(encodedPayload, "base64url").toString("utf8");
  const payload = yield* decodePayload(decodedJson).pipe(Effect.option);
  if (Option.isNone(payload)) return Option.none();
  const nowMs = yield* Clock.currentTimeMillis;
  if (nowMs > payload.value.e) return Option.none();
  return payload;
});

const invalidDownloadResponse = HttpServerResponse.jsonUnsafe(
  { error: "Invalid or expired download link" },
  {
    status: 404,
    headers: {
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  },
);

const errorResponse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe(
    { error },
    {
      status,
      headers: {
        "cache-control": "private, no-store",
        "referrer-policy": "no-referrer",
      },
    },
  );

const decodeGrantScopes = Schema.decodeUnknownOption(Schema.Array(Scope));

/** Reloads a live grant: the consent row, its user and an enabled client. */
export const loadGrant = Effect.fnUntraced(function* (payload: {
  readonly g: string;
  readonly w: WorkspaceId;
  readonly u: UserId;
}) {
  const sql = yield* SqlClient.SqlClient;
  const [grant] = yield* sql<{
    readonly email: string;
    readonly client_id: string;
    readonly client_name: string | null;
    readonly granted_scopes: unknown;
  }>`
    select u.email, client.client_id, client.name as client_name, consent.granted_scopes
      from auth.oauth_consent consent
      join auth."user" u on u.id = consent.user_id and u.deleted_at is null
      join auth.oauth_client client on client.client_id = consent.client_id
     where consent.id = ${payload.g}
       and consent.workspace_id = ${payload.w}
       and consent.user_id = ${payload.u}
       and client.disabled is not true
  `.pipe(Effect.mapError(() => Unavailable.make({ dependency: "database" })));
  if (grant === undefined) return Option.none();
  const scopes = decodeGrantScopes(grant.granted_scopes);
  if (Option.isNone(scopes)) return Option.none();
  return Option.some({
    email: grant.email,
    scopes: normalizeScopes(scopes.value),
    clientId: grant.client_id,
    clientName: grant.client_name ?? grant.client_id,
  });
});

/** Serves `GET /mcp/downloads/pdf/:token` by verifying the signed token and streaming the PDF. */
export const handlePdfDownload = Effect.fn("handlePdfDownload")(function* (
  config: McpConfigValues,
  rawToken: string,
) {
  const verified = yield* verifyPdfDownloadToken(config, rawToken);
  if (Option.isNone(verified)) return invalidDownloadResponse;

  const payload = verified.value;
  const lookup = yield* loadGrant(payload).pipe(Effect.result);
  if (lookup._tag === "Failure") return errorResponse(503, "Document PDF temporarily unavailable");
  if (Option.isNone(lookup.success)) return invalidDownloadResponse;
  const grant = lookup.success.value;
  const workspaces = yield* Workspaces;
  const documents = yield* Documents;
  const account = Caller.account({
    userId: payload.u,
    email: grant.email,
    locale: payload.a,
    channel: "mcp",
  });
  return yield* workspaces
    .enter(account, payload.w, {
      scopes: grant.scopes,
      channel: "mcp",
      client: { kind: "mcp", id: payload.g, name: grant.clientName },
    })
    .pipe(
      Effect.flatMap((caller) =>
        documents.pdf(caller, payload.d, compact({ template: payload.t, language: payload.l })),
      ),
      Effect.map((file) =>
        HttpServerResponse.setHeader(
          downloadResponse({ disposition: "attachment" })(file),
          "referrer-policy",
          "no-referrer",
        ),
      ),
      Effect.catch((err) => {
        if (err._tag === "NotFound") return Effect.succeed(invalidDownloadResponse);
        if (err._tag === "Forbidden") return Effect.succeed(errorResponse(403, "Forbidden"));
        return Effect.succeed(errorResponse(503, "Document PDF temporarily unavailable"));
      }),
    );
});
