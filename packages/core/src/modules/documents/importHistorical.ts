/**
 * Historical document import (`Documents.importHistorical`, L-09).
 *
 * Guarded by `"import.run"` (owner/admin + workspace:write). Composes the document through the
 * same tax/FX/party pipeline as `issue`, reserves the source system's document number via
 * `NumberingSeries.override` (preserving uniqueness without advancing any active numbering
 * series counter), optionally stores an already-cancelled historical document directly, and
 * records an audit entry.
 */

import type {
  Caller,
  DocumentInput,
  HistoricalDocumentInput as HistoricalDocumentInputType,
  RequestOptions,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { DocumentId as DocumentIdSchema, HistoricalDocumentInput } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as EffectString from "effect/String";
import { daysBetween } from "../../engines/calendar";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { withIdempotency } from "../../shared/idempotency";
import { newId } from "../../shared/ids";
import { NumberingSeries } from "../numbering";
import type { Composed } from "./compose";
import { compose, specFromInput } from "./compose";
import { digitsOf } from "./credit";
import type { DocumentRecord, GivenFields } from "./record";
import { insertIssued, newDraftRecord, now, viewOf } from "./support";
import { DocumentViewCodec } from "./view";

const pinHistoricalDefaults = (c: Composed): GivenFields => ({
  ...c.given,
  currency: c.currency,
  issuedOn: c.issuedOn,
  due: c.given.due ?? { inDays: daysBetween(c.issuedOn, c.dueOn) },
  language: c.language,
  note: c.note,
  paymentMethod: c.paymentMethod,
  ...(c.taxableSupplyOn !== null && { taxableSupplyOn: c.taxableSupplyOn }),
});

const toDocumentInput = (input: HistoricalDocumentInputType): DocumentInput => {
  const {
    number: _number,
    cancelled: _cancelled,
    cancellationReason: _reason,
    ...docInput
  } = input;
  return docInput;
};

const cancellationReasonOf = (raw: string | undefined): string => {
  const trimmed = raw === undefined ? "" : EffectString.trim(raw);
  return trimmed === "" ? "Imported as cancelled" : trimmed;
};

const buildHistoricalRecord = (params: {
  readonly draft: DocumentRecord;
  readonly composed: Composed;
  readonly number: string;
  readonly cancelled: boolean;
  readonly cancellationReason: string | undefined;
  readonly at: string;
}): DocumentRecord => {
  const given = pinHistoricalDefaults(params.composed);
  const base: DocumentRecord = {
    ...params.draft,
    ...params.composed,
    given,
    seriesId: null,
    number: params.number,
    variableSymbol: given.variableSymbol ?? digitsOf(params.number),
    status: "issued",
    issuedAt: params.at,
  };
  if (!params.cancelled) return base;
  return {
    ...base,
    status: "cancelled",
    locked: true,
    lockedAt: params.at,
    cancelledOn: params.composed.issuedOn,
    reason: cancellationReasonOf(params.cancellationReason),
  };
};

const insertHistorical = Effect.fn("insertHistorical")(function* (
  caller: Caller,
  workspaceId: WorkspaceId,
  input: HistoricalDocumentInputType,
) {
  const { today, at } = yield* now;
  const id = yield* newId(DocumentIdSchema.make);
  const spec = yield* specFromInput(workspaceId, toDocumentInput(input));
  const composed = yield* compose(caller, workspaceId, spec, { today });
  const draft = newDraftRecord(id, workspaceId, composed, at);
  // Reserve the historical number directly (seriesId: null) so active series counters never advance.
  const number = yield* (yield* NumberingSeries).override({
    workspaceId,
    kind: composed.kind,
    documentId: id,
    number: input.number,
  });
  const record = buildHistoricalRecord({
    draft,
    composed,
    number,
    cancelled: input.cancelled === true,
    cancellationReason: input.cancellationReason,
    at,
  });
  return yield* insertIssued(record);
});

export const importHistorical = Effect.fn("importHistorical")(
  function* (caller: Caller, input: HistoricalDocumentInputType, opts?: RequestOptions) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "import.run",
    );
    return yield* withIdempotency(
      {
        scope: { _tag: "Workspace", workspaceId },
        key: opts?.requestKey,
        onClaim: opts?.onClaim,
        method: "Documents.importHistorical",
        payload: {
          schema: HistoricalDocumentInput,
          value: input,
        },
        result: DocumentViewCodec,
      },
      Effect.gen(function* () {
        const row = yield* insertHistorical(workspaceCaller, workspaceId, input);
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: { entity: "Document", id: row.id },
          action: "document.import",
          revision: row.revision,
          changes: [
            { path: "number", before: null, after: row.number },
            { path: "status", before: null, after: row.status },
          ],
          ...(row.reason !== null && { reason: row.reason }),
        });
        return yield* viewOf(row);
      }),
    );
  },
  (_) => orUnavailable(_),
);
