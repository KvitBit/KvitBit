/** `documents` group handlers (http-mcp-contracts 3.4 & 3.5.4): one Documents method per endpoint. */

import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import {
  type DeliveryPurpose,
  type DocumentKind,
  Documents,
  Sync,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { Analytics } from "../../runtime/analytics";
import {
  compact,
  conditionalList,
  downloadResponse,
  requestOptions,
  requestWasReplayed,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";
import { jsonizeAuditEntries, jsonizeDocumentPage, jsonizeDocumentView } from "./documents/jsonize";

export const DocumentsGroupLive = HttpApiBuilder.group(
  Api,
  "documents",
  Effect.fnUntraced(function* (handlers) {
    const documents = yield* Documents;
    const analytics = yield* Analytics;
    const sync = yield* Sync;
    const captureDocument = makeCaptureDocument(analytics);
    const captureSave = makeCaptureSave(analytics);
    return handlers
      .handle(
        "list",
        Effect.fnUntraced(function* ({ query }) {
          const caller = yield* RequestCaller;
          yield* conditionalList(sync, caller, "documents");
          return yield* Effect.map(documents.list(caller, compact(query)), jsonizeDocumentPage);
        }),
      )
      .handle(
        "preview",
        Effect.fnUntraced(function* ({ payload }) {
          const caller = yield* RequestCaller;
          return yield* Effect.map(documents.preview(caller, payload), jsonizeDocumentView);
        }),
      )
      .handle("createDraft", createDraftHandler(documents, captureDocument, captureSave))
      .handle("issueFromInput", issueFromInputHandler(documents, captureDocument))
      .handle(
        "get",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* RequestCaller;
          return yield* documents
            .get(caller, params.documentId)
            .pipe(Effect.map(jsonizeDocumentView), Effect.flatMap(withRevisionTag));
        }),
      )
      .handle("edit", editHandler(documents, captureSave))
      .handle("discardDraft", ({ params, headers }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            documents.discardDraft(caller, params.documentId, expectedRevision),
          ),
        ),
      )
      .handle("issueDraft", issueDraftHandler(documents, captureDocument))
      .handle(
        "lock",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* RequestCaller;
          return yield* documents
            .lock(caller, params.documentId)
            .pipe(Effect.map(jsonizeDocumentView), Effect.flatMap(withRevisionTag));
        }),
      )
      .handle(
        "unlock",
        Effect.fnUntraced(function* ({ params, payload }) {
          const caller = yield* RequestCaller;
          return yield* documents
            .unlock(caller, params.documentId, payload.reason)
            .pipe(Effect.map(jsonizeDocumentView), Effect.flatMap(withRevisionTag));
        }),
      )
      .handle("cancel", cancelHandler(documents))
      .handle("correct", correctHandler(documents))
      .handle("issueFinalInvoice", issueFinalInvoiceHandler(documents))
      .handle("previewSend", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          documents.previewSend(caller, params.documentId, payload),
        ),
      )
      .handle("previewFinalInvoice", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(
            documents.previewFinalInvoice(caller, params.documentId, payload),
            jsonizeDocumentView,
          ),
        ),
      )
      .handle("previewCorrection", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(
            documents.previewCorrection(caller, params.documentId, payload),
            jsonizeDocumentView,
          ),
        ),
      )
      .handle(
        "send",
        Effect.fnUntraced(function* ({ params, headers, payload }) {
          const caller = yield* RequestCaller;
          const queued = yield* documents.send(
            caller,
            params.documentId,
            payload,
            requestOptions(headers),
          );
          yield* captureDelivery(analytics, payload);
          return queued;
        }),
      )
      .handle(
        "pdf",
        Effect.fnUntraced(function* ({ params, query }) {
          const caller = yield* RequestCaller;
          return yield* Effect.map(
            documents.pdf(
              caller,
              params.documentId,
              compact({ template: query.template, language: query.language }),
            ),
            downloadResponse({ disposition: query.disposition }),
          );
        }),
      )
      .handle(
        "history",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* RequestCaller;
          return yield* Effect.map(
            documents.history(caller, params.documentId),
            jsonizeAuditEntries,
          );
        }),
      );
  }),
);

const documentLocation = (workspaceId: string, documentId: string) =>
  `${API_PREFIX}/workspaces/${workspaceId}/documents/${documentId}`;

const captureDelivery = Effect.fn("Analytics.delivery")(function* (
  analytics: Analytics["Service"],
  send: { readonly purpose?: DeliveryPurpose },
) {
  const caller = yield* RequestCaller;
  if (caller._tag !== "Member" || (yield* requestWasReplayed)) return;
  yield* analytics.capture({
    event: "product_action",
    action: send.purpose === "reminder" ? "reminder_send_requested" : "document_send_requested",
    userId: caller.userId,
    workspaceId: caller.workspaceId,
    channel: caller.channel,
  });
});

const makeCaptureDocument = (analytics: Analytics["Service"]) =>
  Effect.fn("captureDocument")(function* (
    event: "document_created" | "document_issued",
    workspaceId: WorkspaceId,
    kind: DocumentKind,
    source: "draft" | "direct",
    send?: { readonly purpose?: DeliveryPurpose },
  ) {
    const caller = yield* RequestCaller;
    if (caller._tag === "Member" && !(yield* requestWasReplayed)) {
      yield* analytics.capture({ event, userId: caller.userId, workspaceId, kind, source });
      if (send !== undefined) yield* captureDelivery(analytics, send);
    }
  });

const makeCaptureSave = (analytics: Analytics["Service"]) =>
  Effect.fn("captureSave")(function* (
    workspaceId: WorkspaceId,
    kind: DocumentKind,
    mode: "created" | "updated" | "issued",
  ) {
    const caller = yield* RequestCaller;
    if (caller._tag === "Member" && !(yield* requestWasReplayed)) {
      if (mode === "issued")
        return yield* analytics.capture({
          event: "product_action",
          action: "issued_document_updated",
          userId: caller.userId,
          workspaceId,
          channel: caller.channel,
        });
      yield* analytics.capture({
        event: "document_draft_saved",
        userId: caller.userId,
        workspaceId,
        kind,
        mode,
      });
    }
  });

const createDraftHandler = (
  documents: Documents["Service"],
  captureDocument: ReturnType<typeof makeCaptureDocument>,
  captureSave: ReturnType<typeof makeCaptureSave>,
) =>
  HttpApiBuilder.handler(Api, "documents", "createDraft", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      documents.createDraft(caller, payload, requestOptions(headers)).pipe(
        Effect.tap((view) => setLocation(documentLocation(params.workspaceId, view.id))),
        Effect.tap((view) =>
          Effect.andThen(
            captureDocument("document_created", params.workspaceId, view.kind, "draft"),
            captureSave(params.workspaceId, view.kind, "created"),
          ),
        ),
        Effect.map(jsonizeDocumentView),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );

const issueFromInputHandler = (
  documents: Documents["Service"],
  captureDocument: ReturnType<typeof makeCaptureDocument>,
) =>
  HttpApiBuilder.handler(Api, "documents", "issueFromInput", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      documents
        .issue(
          caller,
          { input: payload.input },
          {
            ...requestOptions(headers),
            ...compact({ send: payload.send }),
          },
        )
        .pipe(
          Effect.tap((view) => setLocation(documentLocation(params.workspaceId, view.id))),
          Effect.tap((view) =>
            captureDocument(
              "document_issued",
              params.workspaceId,
              view.kind,
              "direct",
              payload.send,
            ),
          ),
          Effect.map(jsonizeDocumentView),
          Effect.flatMap(withRevisionTag),
        ),
    ),
  );

const editHandler = (
  documents: Documents["Service"],
  captureSave: ReturnType<typeof makeCaptureSave>,
) =>
  HttpApiBuilder.handler(Api, "documents", "edit", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      withRevision(headers["if-match"], (expectedRevision) =>
        documents.edit(caller, params.documentId, payload, expectedRevision),
      ).pipe(
        Effect.tap((view) =>
          captureSave(
            params.workspaceId,
            view.kind,
            view.status === "draft" ? "updated" : "issued",
          ),
        ),
        Effect.map(jsonizeDocumentView),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );

const issueDraftHandler = (
  documents: Documents["Service"],
  captureDocument: ReturnType<typeof makeCaptureDocument>,
) =>
  HttpApiBuilder.handler(Api, "documents", "issueDraft", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      withRevision(headers["if-match"], (expectedRevision) =>
        documents.issue(
          caller,
          { draft: params.documentId, expectedRevision },
          {
            ...requestOptions(headers),
            ...compact({ send: payload.send }),
          },
        ),
      ).pipe(
        Effect.tap((view) =>
          captureDocument("document_issued", params.workspaceId, view.kind, "draft", payload.send),
        ),
        Effect.map(jsonizeDocumentView),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );

const cancelHandler = (documents: Documents["Service"]) =>
  HttpApiBuilder.handler(Api, "documents", "cancel", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      Effect.map(
        documents.cancel(caller, params.documentId, payload, requestOptions(headers)),
        (result) => ({
          document: jsonizeDocumentView(result.document),
          creditNote: result.creditNote === null ? null : jsonizeDocumentView(result.creditNote),
        }),
      ),
    ),
  );

const correctHandler = (documents: Documents["Service"]) =>
  HttpApiBuilder.handler(Api, "documents", "correct", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      documents.correct(caller, params.documentId, payload, requestOptions(headers)).pipe(
        Effect.tap((view) => setLocation(documentLocation(params.workspaceId, view.id))),
        Effect.map(jsonizeDocumentView),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );

const issueFinalInvoiceHandler = (documents: Documents["Service"]) =>
  HttpApiBuilder.handler(Api, "documents", "issueFinalInvoice", ({ params, headers, payload }) =>
    Effect.flatMap(RequestCaller, (caller) =>
      documents.issueFinalInvoice(caller, params.documentId, payload, requestOptions(headers)).pipe(
        Effect.tap((view) => setLocation(documentLocation(params.workspaceId, view.id))),
        Effect.map(jsonizeDocumentView),
        Effect.flatMap(withRevisionTag),
      ),
    ),
  );
