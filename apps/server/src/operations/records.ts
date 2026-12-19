import {
  ATTACHMENT_MAX_BYTES,
  PageQueryFields,
  PreviewUseTemplateInput,
  RemovePaymentInput,
  ScheduleInput,
} from "@kvitbit/api-contract";
import {
  AttachmentId,
  ContactId,
  type Contacts,
  ExpenseId,
  ExpensePatch,
  type Expenses,
  PaymentId,
  type Payments,
  type PriceList,
  PriceListItemId,
  PriceListItemInput,
  TemplateCreateInput,
  TemplateId,
  TemplateInput,
  type Templates,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { compact } from "../http/conventions";
import { jsonizePriceListItem, jsonizeTemplate } from "../http/groups/records/json";
import { streamSingleFile } from "../http/groups/records/multipart";
import type { Analytics } from "../runtime/analytics";
import {
  decodeParams,
  decodePayload,
  decodeQuery,
  type JsonOpEntry,
  jsonOp,
  type UploadOpEntry,
  uploadOp,
  WorkspaceParams,
  withRevisionValue,
} from "./runtime";

const ContactParams = Schema.Struct({ ...WorkspaceParams, contactId: ContactId });
const PriceListItemParams = Schema.Struct({ ...WorkspaceParams, itemId: PriceListItemId });
const PaymentParams = Schema.Struct({ ...WorkspaceParams, paymentId: PaymentId });
const ExpenseParams = Schema.Struct({ ...WorkspaceParams, expenseId: ExpenseId });
const AttachmentParams = Schema.Struct({
  ...WorkspaceParams,
  expenseId: ExpenseId,
  attachmentId: AttachmentId,
});
const TemplateParams = Schema.Struct({ ...WorkspaceParams, templateId: TemplateId });
const PageQuerySchema = Schema.Struct(PageQueryFields);

export interface RecordsOpsDeps {
  readonly contacts: Contacts["Service"];
  readonly priceList: PriceList["Service"];
  readonly payments: Payments["Service"];
  readonly expenses: Expenses["Service"];
  readonly templates: Templates["Service"];
  readonly analytics: Analytics["Service"];
}

export const buildRecordsJsonOps = (deps: RecordsOpsDeps): ReadonlyArray<JsonOpEntry> => [
  ...contactAndPriceListOps(deps),
  ...paymentAndExpenseOps(deps),
  ...templateOps(deps.templates),
];

function contactAndPriceListOps({
  contacts,
  priceList,
}: Pick<RecordsOpsDeps, "contacts" | "priceList">): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "contacts.get",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { contactId } = yield* decodeParams({ schema: ContactParams, params });
        return yield* contacts.get(caller, contactId);
      }),
    }),
    jsonOp({
      id: "contacts.archive",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { contactId } = yield* decodeParams({ schema: ContactParams, params });
        return yield* contacts.archive(caller, contactId);
      }),
    }),
    jsonOp({
      id: "priceList.create",
      run: Effect.fnUntraced(function* ({ caller, payload, requestOptions }) {
        const decoded = yield* decodePayload({ schema: PriceListItemInput, payload });
        return yield* Effect.map(
          priceList.save(caller, decoded, { ...requestOptions, create: true }),
          jsonizePriceListItem,
        );
      }),
    }),
    jsonOp({
      id: "priceList.update",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { itemId } = yield* decodeParams({ schema: PriceListItemParams, params });
        const decoded = yield* decodePayload({ schema: PriceListItemInput, payload });
        return yield* withRevisionValue(expectedRevision, (rev) => {
          const fields = Predicate.isObject(decoded) ? decoded : {};
          return Effect.map(
            priceList.save(caller, {
              ...PriceListItemInput.make(fields),
              id: itemId,
              expectedRevision: rev,
            }),
            jsonizePriceListItem,
          );
        });
      }),
    }),
    jsonOp({
      id: "priceList.archive",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { itemId } = yield* decodeParams({ schema: PriceListItemParams, params });
        return yield* priceList.archive(caller, itemId);
      }),
    }),
  ];
}

function paymentAndExpenseOps({
  payments,
  expenses,
}: Pick<RecordsOpsDeps, "payments" | "expenses">): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "payments.remove",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { paymentId } = yield* decodeParams({ schema: PaymentParams, params });
        const decoded = yield* decodePayload({ schema: RemovePaymentInput, payload });
        return yield* payments.remove(caller, paymentId, decoded.reason);
      }),
    }),
    jsonOp({
      id: "expenses.edit",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { expenseId } = yield* decodeParams({ schema: ExpenseParams, params });
        const decoded = yield* decodePayload({ schema: ExpensePatch, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          expenses.edit(caller, expenseId, decoded, rev),
        );
      }),
    }),
    jsonOp({
      id: "expenses.remove",
      run: Effect.fnUntraced(function* ({ caller, params, expectedRevision }) {
        const { expenseId } = yield* decodeParams({ schema: ExpenseParams, params });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          expenses.remove(caller, expenseId, rev),
        );
      }),
    }),
    jsonOp({
      id: "expenses.detach",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { expenseId, attachmentId } = yield* decodeParams({
          schema: AttachmentParams,
          params,
        });
        return yield* expenses.detach(caller, expenseId, attachmentId);
      }),
    }),
  ];
}

function templateOps(templates: Templates["Service"]): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "templates.get",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        return yield* Effect.map(templates.get(caller, templateId), jsonizeTemplate);
      }),
    }),
    jsonOp({
      id: "templates.create",
      run: Effect.fnUntraced(function* ({ caller, payload, requestOptions }) {
        const decoded = yield* decodePayload({ schema: TemplateCreateInput, payload });
        return yield* Effect.map(
          templates.save(caller, decoded, { ...requestOptions, create: true }),
          jsonizeTemplate,
        );
      }),
    }),
    jsonOp({
      id: "templates.update",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        const decoded = yield* decodePayload({ schema: TemplateInput, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          Effect.map(
            templates.save(caller, { ...decoded, id: templateId, expectedRevision: rev }),
            jsonizeTemplate,
          ),
        );
      }),
    }),
    jsonOp({
      id: "templates.archive",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        return yield* templates.archive(caller, templateId);
      }),
    }),
    jsonOp({
      id: "templates.setSchedule",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        const decoded = yield* decodePayload({ schema: ScheduleInput, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          Effect.map(templates.schedule(caller, templateId, decoded, rev), jsonizeTemplate),
        );
      }),
    }),
    jsonOp({
      id: "templates.removeSchedule",
      run: Effect.fnUntraced(function* ({ caller, params, expectedRevision }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          Effect.map(templates.schedule(caller, templateId, null, rev), jsonizeTemplate),
        );
      }),
    }),
    jsonOp({
      id: "templates.resume",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        return yield* Effect.map(templates.resume(caller, templateId), jsonizeTemplate);
      }),
    }),
    jsonOp({
      id: "templates.runs",
      run: Effect.fnUntraced(function* ({ caller, params, query }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        const decodedQuery = yield* decodeQuery({ schema: PageQuerySchema, query });
        return yield* templates.runs(caller, templateId, compact(decodedQuery));
      }),
    }),
    jsonOp({
      id: "templates.previewUse",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { templateId } = yield* decodeParams({ schema: TemplateParams, params });
        const decoded = yield* decodePayload({
          schema: PreviewUseTemplateInput,
          payload: payload ?? {},
        });
        return yield* templates.previewUse(caller, templateId, decoded);
      }),
    }),
  ];
}

export const buildRecordsUploadOps = ({
  expenses,
  analytics,
}: Pick<RecordsOpsDeps, "expenses" | "analytics">): ReadonlyArray<UploadOpEntry> => [
  uploadOp({
    id: "expenses.attach",
    status: 201,
    run: Effect.fnUntraced(function* ({ caller, params, parts }) {
      const { workspaceId, expenseId } = yield* decodeParams({ schema: ExpenseParams, params });
      const view = yield* streamSingleFile(parts, ATTACHMENT_MAX_BYTES, (file) =>
        expenses.attach(caller, expenseId, file),
      );
      yield* analytics.capture({
        event: "expense_receipt_uploaded",
        userId: caller.userId,
        workspaceId,
      });
      return view;
    }),
  }),
];
