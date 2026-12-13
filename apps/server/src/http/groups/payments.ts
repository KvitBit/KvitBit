/** `payments` group handlers (http-mcp-contracts 3.5.4): one Payments method per endpoint. */
import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { Payments, type PaymentView, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Predicate from "effect/Predicate";
import { requestOptions, setLocation, withEntityTag } from "../conventions";
import { jsonizeDocumentView } from "./documents/jsonize";
import { jsonizePayment } from "./records/json";

const paymentLocation = (workspaceId: WorkspaceId, payment: PaymentView) => {
  if (!(Predicate.hasProperty(payment, "id") && Predicate.isString(payment.id))) return Effect.void;
  return setLocation(`${API_PREFIX}/workspaces/${workspaceId}/payments/${payment.id}`);
};

export const PaymentsGroupLive = HttpApiBuilder.group(
  Api,
  "payments",
  Effect.fnUntraced(function* (handlers) {
    const payments = yield* Payments;
    return handlers
      .handle("record", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) => {
          const opts = requestOptions(headers);
          const tag = headers["if-match"];
          const record =
            tag === undefined
              ? payments.record(caller, payload, opts)
              : withEntityTag(tag, (expectedRevision) =>
                  payments.record(caller, payload, { ...opts, expectedRevision }),
                );
          return record.pipe(
            Effect.map((result) => ({
              ...result,
              payment: jsonizePayment(result.payment),
              issued: Arr.map(result.issued, jsonizeDocumentView),
            })),
            Effect.tap(({ payment }) => paymentLocation(params.workspaceId, payment)),
          );
        }),
      )
      .handle("remove", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          payments.remove(caller, params.paymentId, payload.reason),
        ),
      )
      .handle("listForDocument", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(
            payments.listFor(caller, { document: params.documentId }),
            Arr.map(jsonizePayment),
          ),
        ),
      )
      .handle("listForExpense", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(
            payments.listFor(caller, { expense: params.expenseId }),
            Arr.map(jsonizePayment),
          ),
        ),
      );
  }),
);
