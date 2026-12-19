import {
  AllocateBankMovementPayload,
  CancelInput,
  CorrectionInput,
  FinalInvoiceInput,
  IgnoreBankMovementPayload,
  PageQueryFields,
  SendInput,
  UnlockInput,
} from "@kvitbit/api-contract";
import {
  BankAccountId,
  BankMovementDirection,
  BankMovementId,
  BankMovementStatus,
  type BankMovements,
  DocumentId,
  DocumentInput,
  type Documents,
  type PublicShareLinks,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { compact } from "../http/conventions";
import { jsonizeDocumentView } from "../http/groups/documents/jsonize";
import type { Analytics } from "../runtime/analytics";
import {
  decodeParams,
  decodePayload,
  decodeQuery,
  type JsonOpEntry,
  jsonOp,
  WorkspaceParams,
  withRevisionValue,
} from "./runtime";

const DocumentParams = Schema.Struct({ ...WorkspaceParams, documentId: DocumentId });
const MovementParams = Schema.Struct({ ...WorkspaceParams, movementId: BankMovementId });
const PageQuerySchema = Schema.Struct(PageQueryFields);
const BankMovementListQuery = Schema.Struct({
  status: Schema.optional(BankMovementStatus),
  direction: Schema.optional(BankMovementDirection),
  bankAccountId: Schema.optional(BankAccountId),
  search: Schema.optional(Schema.String),
  ...PageQueryFields,
});

export interface DocumentsOpsDeps {
  readonly documents: Documents["Service"];
  readonly shareLinks: PublicShareLinks["Service"];
  readonly bankMovements: BankMovements["Service"];
  readonly analytics: Analytics["Service"];
}

export const buildDocumentsJsonOps = (deps: DocumentsOpsDeps): ReadonlyArray<JsonOpEntry> => [
  ...documentOps(deps.documents),
  ...shareLinkOps(deps),
  ...bankMovementOps(deps.bankMovements),
];

function documentOps(documents: Documents["Service"]): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "documents.preview",
      run: Effect.fnUntraced(function* ({ caller, payload }) {
        const decoded = yield* decodePayload({ schema: DocumentInput, payload });
        return yield* Effect.map(documents.preview(caller, decoded), jsonizeDocumentView);
      }),
    }),
    jsonOp({
      id: "documents.discardDraft",
      run: Effect.fnUntraced(function* ({ caller, params, expectedRevision }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          documents.discardDraft(caller, documentId, rev),
        );
      }),
    }),
    jsonOp({
      id: "documents.unlock",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        const decoded = yield* decodePayload({ schema: UnlockInput, payload });
        return yield* Effect.map(
          documents.unlock(caller, documentId, decoded.reason),
          jsonizeDocumentView,
        );
      }),
    }),
    jsonOp({
      id: "documents.cancel",
      run: Effect.fnUntraced(function* ({ caller, params, payload, requestOptions }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        const decoded = yield* decodePayload({ schema: CancelInput, payload });
        return yield* Effect.map(
          documents.cancel(caller, documentId, decoded, requestOptions),
          (result) => ({
            document: jsonizeDocumentView(result.document),
            creditNote: result.creditNote === null ? null : jsonizeDocumentView(result.creditNote),
          }),
        );
      }),
    }),
    jsonOp({
      id: "documents.previewSend",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        const decoded = yield* decodePayload({ schema: SendInput, payload });
        return yield* documents.previewSend(caller, documentId, decoded);
      }),
    }),
    jsonOp({
      id: "documents.previewFinalInvoice",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        const decoded = yield* decodePayload({ schema: FinalInvoiceInput, payload });
        return yield* Effect.map(
          documents.previewFinalInvoice(caller, documentId, decoded),
          jsonizeDocumentView,
        );
      }),
    }),
    jsonOp({
      id: "documents.previewCorrection",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        const decoded = yield* decodePayload({ schema: CorrectionInput, payload });
        return yield* Effect.map(
          documents.previewCorrection(caller, documentId, decoded),
          jsonizeDocumentView,
        );
      }),
    }),
  ];
}

function shareLinkOps({
  shareLinks,
  analytics,
}: Pick<DocumentsOpsDeps, "shareLinks" | "analytics">): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "shareLinks.create",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        const link = yield* shareLinks.create(caller, documentId);
        yield* analytics.capture({
          event: "share_link_created",
          userId: caller.userId,
          workspaceId: caller.workspaceId,
        });
        return link;
      }),
    }),
    jsonOp({
      id: "shareLinks.revoke",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        return yield* shareLinks.revoke(caller, documentId);
      }),
    }),
    jsonOp({
      id: "shareLinks.views",
      run: Effect.fnUntraced(function* ({ caller, params, query }) {
        const { documentId } = yield* decodeParams({ schema: DocumentParams, params });
        const decodedQuery = yield* decodeQuery({ schema: PageQuerySchema, query });
        return yield* shareLinks.views(caller, documentId, compact(decodedQuery));
      }),
    }),
  ];
}

function bankMovementOps(bankMovements: BankMovements["Service"]): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "bankMovements.list",
      run: Effect.fnUntraced(function* ({ caller, query }) {
        const decodedQuery = yield* decodeQuery({ schema: BankMovementListQuery, query });
        return yield* bankMovements.list(caller, decodedQuery);
      }),
    }),
    jsonOp({
      id: "bankMovements.get",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { movementId } = yield* decodeParams({ schema: MovementParams, params });
        return yield* bankMovements.get(caller, movementId);
      }),
    }),
    jsonOp({
      id: "bankMovements.allocate",
      run: Effect.fnUntraced(function* ({
        caller,
        params,
        payload,
        expectedRevision,
        requestOptions,
      }) {
        const { movementId } = yield* decodeParams({ schema: MovementParams, params });
        const decoded = yield* decodePayload({ schema: AllocateBankMovementPayload, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          bankMovements.allocate(
            caller,
            movementId,
            { allocations: decoded.allocations, expectedRevision: rev },
            requestOptions,
          ),
        );
      }),
    }),
    jsonOp({
      id: "bankMovements.ignore",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { movementId } = yield* decodeParams({ schema: MovementParams, params });
        const decoded = yield* decodePayload({ schema: IgnoreBankMovementPayload, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          bankMovements.ignore(
            caller,
            movementId,
            decoded.reason === undefined
              ? { expectedRevision: rev }
              : { reason: decoded.reason, expectedRevision: rev },
          ),
        );
      }),
    }),
    jsonOp({
      id: "bankMovements.ignoreRemainder",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { movementId } = yield* decodeParams({ schema: MovementParams, params });
        const decoded = yield* decodePayload({ schema: IgnoreBankMovementPayload, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          bankMovements.ignoreRemainder(
            caller,
            movementId,
            decoded.reason === undefined
              ? { expectedRevision: rev }
              : { reason: decoded.reason, expectedRevision: rev },
          ),
        );
      }),
    }),
    jsonOp({
      id: "bankMovements.reopen",
      run: Effect.fnUntraced(function* ({ caller, params, expectedRevision }) {
        const { movementId } = yield* decodeParams({ schema: MovementParams, params });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          bankMovements.reopen(caller, movementId, { expectedRevision: rev }),
        );
      }),
    }),
  ];
}
