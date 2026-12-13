import type { DocumentId, DocumentView, WorkspaceId } from "@kvitbit/domain/contract";
import {
  describeError,
  idempotencyHeaders,
  ifMatchHeaders,
  type UiError,
} from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useState } from "react";
import type { I18n } from "../../i18n/i18n-context";
import { useApi } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { runFeatureEffect } from "../ui-effect";
import type { CreditNoteFormValues } from "./credit-form";
import { requestErrorText, type useRequestMutation } from "./request-mutation";
import type { ServerPreview } from "./server-preview";
import { isPreviewReady, useValuesPreview } from "./server-preview";

export interface ReviewedRevision {
  readonly revision: DocumentView["revision"];
  readonly refresh: () => void;
}

export function reviewFailure({
  error,
  review,
  i18n,
}: {
  error: UiError;
  review: ReviewedRevision;
  i18n: I18n;
}) {
  if (!describeError(error).staleRevision) return requestErrorText(error, i18n);
  review.refresh();
  return i18n.t("documents.settlement.staleDocument");
}

const correctionPayload = (values: CreditNoteFormValues) => {
  const correction = { reason: values.reason, lines: values.lines };
  return values.correctedOn === undefined
    ? correction
    : { ...correction, correctedOn: values.correctedOn };
};

export function useCreditReview({
  workspaceId,
  documentId,
  values,
}: {
  workspaceId: WorkspaceId;
  documentId: DocumentId | null;
  values: CreditNoteFormValues | null;
}) {
  const [attempt, setAttempt] = useState(0);
  const preview = useValuesPreview({
    active: documentId !== null,
    values: documentId === null || values === null ? null : { documentId, values },
    keyOf: (input) =>
      `${workspaceId}:${input.documentId}:${attempt}:${creditNoteKey(input.values)}`,
    call: (input) => (api) =>
      api.documents.previewCorrection({
        params: { workspaceId, documentId: input.documentId },
        payload: correctionPayload(input.values),
      }),
  });
  const review = isPreviewReady(preview)
    ? { revision: preview.value.revision, refresh: () => setAttempt((n) => n + 1) }
    : null;
  return { preview, review };
}

export const issueCredit = ({
  runMutation,
  params,
  values,
  revision,
}: {
  runMutation: ReturnType<typeof useRequestMutation>;
  params: { workspaceId: WorkspaceId; documentId: DocumentId };
  values: CreditNoteFormValues;
  revision: DocumentView["revision"];
}) => {
  const payload = correctionPayload(values);
  return runMutation(`documents.correct:${params.documentId}`, { payload, revision }, (api, key) =>
    api.documents.correct({
      params,
      headers: { ...ifMatchHeaders(revision), ...idempotencyHeaders(key) },
      payload,
    }),
  );
};
function creditNoteKey(values: CreditNoteFormValues) {
  return Arr.join(
    [
      values.reason,
      values.correctedOn ?? "",
      ...(values.lines === "full"
        ? ["full"]
        : Arr.map(values.lines, (l) =>
            l.quantity === undefined
              ? l.line
              : `${l.line}=${l.quantity.value}e-${l.quantity.scale}`,
          )),
    ],
    "\n",
  );
}

// Keep the opening snapshot during background cache updates and ambiguous retries.
export function useCancellationReview({
  workspaceId,
  doc: document,
}: {
  workspaceId: WorkspaceId;
  doc: DocumentView;
}) {
  const { store } = useApi();
  const [preview, setPreview] = useState<ServerPreview<DocumentView>>({
    _tag: "Ready",
    value: document,
  });
  const refresh: () => void = Effect.fn("refreshCancellation")(function* () {
    setPreview({ _tag: "Loading" });
    const result = yield* fromMobilePromise(() =>
      store((local) =>
        local.get({ collection: "documents", workspaceId, id: document.id, policy: "serverOnly" }),
      ),
    );
    setPreview(
      result._tag === "Ok"
        ? { _tag: "Ready", value: result.value.value }
        : { _tag: "Failed", error: result.error, retry: refresh },
    );
  }, runFeatureEffect);
  return { preview, refresh };
}
