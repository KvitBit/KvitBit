/**
 * Legacy and HTTP-derived MCP tools (http-mcp-contracts sections 6.5, 6.6, 6.8, 6.9):
 * - Exact tool names, input/output JSON Schemas, and annotations from `@kvitbit/api-contract`.
 * - Read-only filtering on `tools/list` via `can(caller, action)`.
 * - Durable approvals for two-step tools, replayed through the core request log.
 */

import {
  type ConfirmationDocumentSummary,
  type ConfirmationRequired,
  type ConfirmationSendSummary,
  type ConfirmationToken,
  CreateCreditNoteArgs,
  CreateDraftArgs,
  CreateFinalInvoiceArgs,
  CreateFromTemplateArgs,
  confirmStep,
  DocumentIdArgs,
  documentPdfUri,
  EditDocumentArgs,
  GetDocumentPdfArgs,
  GetExpenseArgs,
  GetFxRateArgs,
  GetReportArgs,
  IssueDocumentArgs,
  ListContactsArgs,
  ListDocumentsArgs,
  ListExpensesArgs,
  ListNotificationsArgs,
  ListPaymentsArgs,
  ListPriceListItemsArgs,
  LockDocumentArgs,
  LookupAresArgs,
  MarkNotificationReadArgs,
  MCP_EMBEDDED_PDF_MAX_BYTES,
  MCP_TOOLS,
  type McpToolName,
  mcpRequestKey,
  NoArgs,
  RecordExpenseArgs,
  RecordPaymentArgs,
  reportKindFromMcp,
  requiredActions,
  SendDocumentArgs,
  SendReminderArgs,
  SettleProformaArgs,
  toolJsonSchema,
  UpdateDraftArgs,
  UpsertContactArgs,
} from "@kvitbit/api-contract";
import { type CoreStore, can, Inbox, makeRequestOutcome } from "@kvitbit/core";
import {
  Conflict,
  Contacts,
  type CoreError,
  type DocumentPatch,
  Documents,
  type DocumentView,
  Expenses,
  Forbidden,
  type MemberCaller,
  Payments,
  PriceList,
  Reports,
  type RequestOptions,
  TemplateInput,
  Templates,
  type TemplateView,
  Unavailable,
  Workspaces,
} from "@kvitbit/domain/contract";
import { RequestOutcome } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as Stream from "effect/Stream";
import type { CoreOperations } from "../operations";
import type { AuthenticatedMcpCaller } from "./caller";
import { McpConfig } from "./config";
import {
  type ConfirmationSubject,
  confirmationRequiredError,
  McpConfirmations,
} from "./confirmation";
import { coreErrorToolResult, type McpToolCallResult } from "./errors";
import { callHttpTool } from "./httpDispatch";
import { policyAdmits } from "./httpOperations";
import { generatedHttpTools } from "./httpToolsCatalog";
import { mintPdfDownloadLink } from "./pdfDownload";
import { encodeToolOutput, jsonizeOpenValue, prepareDocumentView } from "./wire";

class ToolInvalidParams extends Schema.TaggedError<
  ToolInvalidParams,
  { readonly brand: unique symbol }
>()("ToolInvalidParams", {
  message: Schema.String,
  issues: Schema.Unknown.pipe(Schema.Array, Schema.optional),
}) {}

export interface McpToolListEntry {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly outputSchema: object;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
}

const TWO_STEP_NOTE =
  " Two-step tool: first call without confirm/confirmationToken to get a preview and confirmationToken; " +
  "show summary.text to the user, then call again with identical arguments plus confirm: true and confirmationToken.";

const TOOL_DESCRIPTIONS: Readonly<Record<McpToolName, string>> = {
  get_workspace:
    "Return the active Workspace (Issuing Entity, Tax Regime, bank accounts, defaults) and its numbering series.",
  list_documents: "List documents in the active Workspace with optional filters and cursor paging.",
  get_document: "Fetch a single document by documentId, including lines, totals, and revision.",
  get_document_history: "Return the audit trail for a document.",
  get_document_pdf:
    "Render a document as PDF. Returns a short-lived HTTPS downloadUrl (no extra auth headers needed), a resource_link, and embeds the PDF base64 blob when under 1 MB.",
  list_payments: "List all payments recorded against a document or an expense.",
  list_invoice_templates: "List all Invoice Templates and their Recurring Schedules.",
  list_expenses:
    "List expenses in the active Workspace with optional incomplete filter and paging.",
  get_expense: "Fetch a single expense by expenseId.",
  list_contacts: "Search or list contacts in the active Workspace.",
  lookup_ares: "Look up a Czech company by IČO in the ARES registry without saving it.",
  list_price_list_items: "List Price List Items in the active Workspace.",
  get_share_link: "Return the active public share link information for a document.",
  get_report:
    "Run a financial report (revenue, expenses, receivables, vat / vat_summary, cashflow) for a date range.",
  get_fx_rate: "Fetch the CNB FX rate for a foreign currency on a given date.",
  create_draft: "Create a new unnumbered draft document. Pass idempotencyKey to make retries safe.",
  update_draft:
    "Update an existing draft document at the given revision. Refuses issued documents with Conflict{illegal_transition}.",
  edit_document:
    "Edit a draft or unlocked issued document at the given revision (same path as PATCH /documents/:id). Refuses locked or cancelled documents.",
  upsert_contact:
    "Create a contact from ARES ({ ico, role? }), create from fields ({ contact }), or update an existing contact ({ contactId, revision, contact }).",
  record_expense: "Record a new expense in the active Workspace.",
  record_payment:
    "Record a payment against a document or expense. Automatically issues a Payment Tax Document when a VAT payer receives payment on a Proforma.",
  settle_proforma:
    "Record a payment on a Proforma (defaults to full outstanding amount and today). Auto-issues a Payment Tax Document for VAT payers.",
  lock_document: "Lock an issued document so it can no longer be edited or cancelled.",
  create_from_template:
    'Create a draft or issued document from an Invoice Template. Draft mode is single-call; as: "issued" requires two-step confirmation.' +
    TWO_STEP_NOTE,
  issue_document:
    "Assign a gapless document number and issue a document from an existing draft or directly from input, with optional email send." +
    TWO_STEP_NOTE,
  send_document: `Queue an email delivery of an issued document.${TWO_STEP_NOTE}`,
  send_reminder: `Queue a manual payment reminder email for an issued document.${TWO_STEP_NOTE}`,
  create_final_invoice:
    "Issue the Final Invoice for a paid Proforma, deducting paid advances under §37a." +
    TWO_STEP_NOTE,
  create_credit_note:
    "Issue a Credit Note (full or partial correction) against an issued Invoice or Payment Tax Document." +
    TWO_STEP_NOTE,
  list_notifications:
    "List the authenticated member's Member Alerts strictly within the granted Workspace.",
  mark_notification_read:
    "Mark one Member Alert read for the authenticated member within the granted Workspace.",
  mark_all_notifications_read:
    "Mark all unread Member Alerts read for the authenticated member within the granted Workspace.",
};

/** Pre-computed JSON Schemas for every tool in `MCP_TOOLS`. */
const TOOL_SCHEMAS = new Map<
  McpToolName,
  {
    readonly inputSchema: object;
    readonly outputSchema: object;
  }
>(
  Arr.map(MCP_TOOLS, (def) => [
    def.name,
    {
      inputSchema: toolJsonSchema(def.input),
      outputSchema: toolJsonSchema(def.output),
    },
  ]),
);

const TOOL_BY_NAME = new Map<string, (typeof MCP_TOOLS)[number]>(
  Arr.map(MCP_TOOLS, (def) => [def.name, def]),
);

/**
 * `tools/list` (section 6.9 step 3): offers only tools where `can(caller, action)` holds for
 * every action the tool can need.
 */
export const listTools = (caller: MemberCaller): ReadonlyArray<McpToolListEntry> => [
  ...Arr.map(
    Arr.filter(MCP_TOOLS, (def) => Arr.every(def.actions, (action) => can(caller, action))),
    (def) => {
      const schemas = TOOL_SCHEMAS.get(def.name) ?? { inputSchema: {}, outputSchema: {} };
      return {
        name: def.name,
        description: TOOL_DESCRIPTIONS[def.name],
        inputSchema: schemas.inputSchema,
        outputSchema: schemas.outputSchema,
        annotations: { ...def.annotations },
      };
    },
  ),
  ...Arr.flatMap(Arr.fromIterable(generatedHttpTools.values()), ({ policy, listing }) =>
    policyAdmits({ caller, policy }) ? [listing] : [],
  ),
];

const formatSchemaIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const decodeArgs = <S extends Schema.Top>(
  schema: S,
  raw: Schema.JsonObject,
  options?: { readonly onExcessProperty: "error" },
) =>
  Schema.decodeEffect(
    Schema.toCodecJson(schema),
    options,
  )(raw).pipe(
    Effect.mapError((err) => {
      const formatted = formatSchemaIssues(err.issue);
      const summary = Arr.join(
        Arr.map(formatted.issues, (i) => {
          const path = Arr.join(
            Arr.map(i.path ?? [], (p) =>
              Predicate.isObject(p) && "key" in p ? String(p.key) : String(p),
            ),
            ".",
          );
          return path.length > 0 ? `${path}: ${i.message}` : i.message;
        }),
        "; ",
      );
      return ToolInvalidParams.make({
        message: summary || "Invalid tool arguments",
        issues: formatted.issues,
      });
    }),
  );

const okResult = Effect.fn("mcpToolResult")(function* <A>(
  tool: McpToolName,
  text: string,
  structured: A,
  extraContent: McpToolCallResult["content"] = [],
) {
  const structuredContent = yield* encodeToolOutput(tool, structured);
  return {
    isError: false,
    content: [{ type: "text", text }, ...extraContent],
    structuredContent,
  } satisfies McpToolCallResult;
});

const formatDecimal = (value: BigDecimal.BigDecimal): string =>
  Fn.pipe(value, BigDecimal.normalize, BigDecimal.format);

const confirmedDocument = (tool: McpToolName, text: string, document: DocumentView) =>
  okResult(tool, text, {
    _tag: "Confirmed",
    result: { document: prepareDocumentView(document) },
  });

type ConfirmationSendSummaryType = typeof ConfirmationSendSummary.Type;

const contactName = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }));
const missingBankAccount = Schema.is(Schema.Struct({ bankAccount: Schema.Null }));

const documentSummaryOf = (
  doc: DocumentView,
  estimated?: boolean,
): ConfirmationDocumentSummary => ({
  kind: doc.kind,
  contact: Option.match(contactName(doc.contact), { onNone: () => "", onSome: ({ name }) => name }),
  currency: doc.totals.gross.currency,
  total: formatDecimal(doc.totals.gross.amount),
  vat: Arr.map(doc.totals.buckets, (b) => ({
    rate: formatDecimal(b.ratePercent),
    base: formatDecimal(b.base),
    vat: formatDecimal(b.vat),
  })),
  ...(doc.dates.dueOn !== null ? { dueOn: doc.dates.dueOn } : undefined),
  ...(doc.number !== null ? { number: doc.number } : undefined),
  ...(estimated === true ? { estimated: true } : undefined),
});

const documentWarnings = (doc: DocumentView): ReadonlyArray<string> => {
  const { issuer } = doc;
  return doc.paymentMethod === "bank_transfer" && missingBankAccount(issuer)
    ? ["document.no_bank_account_for_currency"]
    : [];
};

const templatePreviewInput = Effect.fn("templatePreviewInput")(function* (
  template: TemplateView,
  patch: DocumentPatch | undefined,
) {
  const { number, refreshParties, fx, emailTexts, ...fields } = patch ?? {};
  if (template["archived"] === true || number !== undefined || refreshParties !== undefined) {
    return yield* Conflict.make({ reason: "illegal_transition" });
  }
  const {
    name: _name,
    fx: templateFx,
    emailTexts: templateEmailTexts,
    ...defaults
  } = yield* Schema.decodeUnknownEffect(Schema.toType(TemplateInput))(template["input"]).pipe(
    Effect.orDie,
  );
  const resolvedFx = fx === undefined ? templateFx : fx;
  const resolvedEmailTexts = emailTexts === undefined ? templateEmailTexts : emailTexts;
  const emailTextsField =
    resolvedEmailTexts !== null && resolvedEmailTexts !== undefined
      ? { emailTexts: resolvedEmailTexts }
      : undefined;
  return {
    ...defaults,
    ...fields,
    ...emailTextsField,
    contact: fields.contact ?? defaults.contact,
    lines: fields.lines ?? defaults.lines,
    ...(resolvedFx !== null && resolvedFx !== undefined ? { fx: resolvedFx } : undefined),
  };
});

const confirmationPreview = (params: {
  readonly action: McpToolName;
  readonly token: ConfirmationToken;
  readonly expiresAt: string;
  readonly text: string;
  readonly document?: ConfirmationDocumentSummary;
  readonly send?: ConfirmationSendSummaryType;
  readonly warnings?: ReadonlyArray<string>;
}) => {
  const preview: ConfirmationRequired = {
    _tag: "ConfirmationRequired",
    confirmationToken: params.token,
    expiresAt: params.expiresAt,
    action: params.action,
    summary: {
      text: params.text,
      ...(params.document !== undefined ? { document: params.document } : undefined),
      ...(params.send !== undefined ? { send: params.send } : undefined),
    },
    warnings: params.warnings !== undefined ? [...params.warnings] : [],
    next: `Show this summary to the user. Only after they approve, call ${params.action} again with the same arguments plus confirm: true and this confirmationToken.`,
  };
  return okResult(params.action, params.text, preview);
};

const requireActions = (
  caller: MemberCaller,
  actions: ReadonlyArray<Parameters<typeof can>[1]>,
): Effect.Effect<void, Forbidden> =>
  Effect.gen(function* () {
    for (const action of actions) {
      if (!can(caller, action)) {
        return yield* Forbidden.make({ action });
      }
    }
  });

const collectAllBytes = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<Uint8Array, E> =>
  stream.pipe(
    Stream.runCollect,
    Effect.map((chunks) => {
      let total = 0;
      for (const c of chunks) total += c.byteLength;
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return merged;
    }),
  );

export type McpToolServices =
  | McpConfig
  | Workspaces
  | Documents
  | Payments
  | Expenses
  | Contacts
  | PriceList
  | Templates
  | Reports
  | Inbox
  | McpConfirmations
  | CoreStore
  | CoreOperations;

const toolConfirmations = (
  auth: AuthenticatedMcpCaller,
  tool: McpToolName,
  normalizedInput: Schema.JsonObject,
  confirmations: McpConfirmations["Service"],
) => {
  const context = {
    workspaceId: auth.grant.workspaceId,
    grantId: auth.grant.grantId,
    userId: auth.principal.userId,
    tool,
  };
  return {
    mint: (revision: number | null) => confirmations.mint(context, normalizedInput, revision),
    confirm: <A, R>(
      token: ConfirmationToken | undefined,
      subject: ConfirmationSubject | undefined,
      execute: (options: RequestOptions) => Effect.Effect<A, CoreError, R>,
    ) =>
      token === undefined
        ? Effect.fail(confirmationRequiredError())
        : confirmations.confirm(context, normalizedInput, token, subject, execute),
  };
};

type ToolRequest = {
  readonly caller: MemberCaller;
  readonly normalizedInput: Schema.JsonObject;
  readonly grant: AuthenticatedMcpCaller["grant"];
} & ReturnType<typeof toolConfirmations>;

const getWorkspace = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  yield* decodeArgs(NoArgs, normalizedInput);
  const ws = yield* Workspaces;
  const workspace = yield* ws.current(caller);
  const series = yield* ws.listSeries(caller);
  return yield* okResult(
    "get_workspace",
    `Workspace ${workspace["name"]} (${series.length} numbering series).`,
    {
      workspace: jsonizeOpenValue(workspace),
      series: jsonizeOpenValue(series),
    },
  );
});

const listDocuments = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(ListDocumentsArgs, normalizedInput);
  const documents = yield* Documents;
  const page = yield* documents.list(caller, args);
  return yield* okResult("list_documents", `Listed ${page.items.length} document(s).`, {
    ...page,
    items: Arr.map(page.items, jsonizeOpenValue),
  });
});

const getDocument = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(DocumentIdArgs, normalizedInput);
  const documents = yield* Documents;
  const document = yield* documents.get(caller, args.documentId);
  return yield* okResult(
    "get_document",
    `Document ${document.number ?? document.id} (${document.kind}, ${document.status}).`,
    { document: prepareDocumentView(document) },
  );
});

const getDocumentHistory = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(DocumentIdArgs, normalizedInput);
  const documents = yield* Documents;
  const items = yield* documents.history(caller, args.documentId);
  return yield* okResult("get_document_history", `Document history (${items.length} entries).`, {
    items: Arr.map(items, (entry) =>
      entry.changes === undefined ? entry : { ...entry, changes: jsonizeOpenValue(entry.changes) },
    ),
  });
});

const getDocumentPdf = Effect.fnUntraced(function* ({
  caller,
  grant,
  normalizedInput,
}: ToolRequest) {
  const args = yield* decodeArgs(GetDocumentPdfArgs, normalizedInput);
  const documents = yield* Documents;
  const config = yield* McpConfig;
  const download = yield* documents.pdf(caller, args.documentId, {
    ...(args.template !== undefined ? { template: args.template } : undefined),
    ...(args.language !== undefined ? { language: args.language } : undefined),
  });
  const bytes = yield* collectAllBytes(download.bytes).pipe(
    Effect.catchTag("BlobUnavailable", () => Unavailable.make({ dependency: "blob_storage" })),
  );
  const uri = documentPdfUri(args.documentId);
  const signedLink = yield* mintPdfDownloadLink(config, caller, grant, {
    documentId: args.documentId,
    template: args.template,
    language: args.language,
  });
  const embedded = bytes.byteLength <= MCP_EMBEDDED_PDF_MAX_BYTES;
  const extra: Array<McpToolCallResult["content"][number]> = [
    {
      type: "resource_link",
      uri: signedLink.url,
      name: download.filename,
      mimeType: "application/pdf",
      description: `Direct PDF download (expires at ${signedLink.expiresAt}).`,
    },
  ];
  if (embedded) {
    extra.push({
      type: "resource",
      resource: {
        uri,
        mimeType: "application/pdf",
        blob: Buffer.from(bytes).toString("base64"),
      },
    });
  }
  return yield* okResult(
    "get_document_pdf",
    `PDF ${download.filename} (${bytes.byteLength} bytes, ${embedded ? "embedded" : "link only"}). Download: ${signedLink.url} (expires at ${signedLink.expiresAt}).`,
    {
      uri,
      downloadUrl: signedLink.url,
      expiresAt: signedLink.expiresAt,
      mimeType: "application/pdf",
      filename: download.filename,
      embedded,
    },
    extra,
  );
});

const listPayments = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(ListPaymentsArgs, normalizedInput);
  const payments = yield* Payments;
  const items = yield* payments.listFor(caller, args.target);
  return yield* okResult("list_payments", `Listed ${items.length} payment(s).`, {
    items: Arr.map(items, jsonizeOpenValue),
  });
});

const listInvoiceTemplates = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
}: ToolRequest) {
  yield* decodeArgs(NoArgs, normalizedInput);
  const templates = yield* Templates;
  const items = yield* templates.list(caller);
  return yield* okResult("list_invoice_templates", `Listed ${items.length} invoice template(s).`, {
    items: Arr.map(items, jsonizeOpenValue),
  });
});

const listExpenses = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(ListExpensesArgs, normalizedInput);
  const expenses = yield* Expenses;
  const page = yield* expenses.list(caller, args);
  return yield* okResult("list_expenses", `Listed ${page.items.length} expense(s).`, {
    ...page,
    items: Arr.map(page.items, jsonizeOpenValue),
  });
});

const getExpense = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(GetExpenseArgs, normalizedInput);
  const expenses = yield* Expenses;
  const expense = yield* expenses.get(caller, args.expenseId);
  return yield* okResult("get_expense", `Expense ${args.expenseId} (${expense.status}).`, {
    expense: jsonizeOpenValue(expense),
  });
});

const listContacts = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(ListContactsArgs, normalizedInput);
  const contacts = yield* Contacts;
  const page = yield* contacts.search(caller, {
    ...(args.cursor === undefined ? undefined : { cursor: args.cursor }),
    ...(args.limit === undefined ? undefined : { limit: args.limit }),
    ...(args.text === undefined ? undefined : { text: args.text }),
    ...(args.role === undefined ? undefined : { role: args.role }),
  });
  return yield* okResult("list_contacts", `Listed ${page.items.length} contact(s).`, {
    ...page,
    items: Arr.map(page.items, jsonizeOpenValue),
  });
});

const lookupAres = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(LookupAresArgs, normalizedInput);
  yield* requireActions(caller, ["contact.read"]);
  const ws = yield* Workspaces;
  const result = yield* ws.lookupCompany(caller, args.ico);
  return yield* okResult(
    "lookup_ares",
    `ARES lookup for IČO ${args.ico} completed.`,
    jsonizeOpenValue(result),
  );
});

const listPriceListItems = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(ListPriceListItemsArgs, normalizedInput);
  const priceList = yield* PriceList;
  const items = yield* priceList.list(caller, {
    ...(args.text === undefined ? undefined : { text: args.text }),
    ...(args.includeArchived === undefined ? undefined : { includeArchived: args.includeArchived }),
  });
  return yield* okResult("list_price_list_items", `Listed ${items.length} price list item(s).`, {
    items: Arr.map(items, jsonizeOpenValue),
  });
});

const getShareLink = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(DocumentIdArgs, normalizedInput);
  yield* requireActions(caller, ["share.read"]);
  const documents = yield* Documents;
  const doc = yield* documents.get(caller, args.documentId);
  return yield* okResult(
    "get_share_link",
    doc.share !== null
      ? `Active share link: ${doc.share.url}`
      : "Document has no active share link.",
    { documentId: args.documentId, share: doc.share },
  );
});

const getReport = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(GetReportArgs, normalizedInput);
  const reports = yield* Reports;
  const report = reportKindFromMcp(args.report);
  const data = yield* reports.run(caller, {
    report,
    period: { from: args.from, to: args.to },
    ...(args.groupBy !== undefined ? { groupBy: args.groupBy } : undefined),
  });
  return yield* okResult("get_report", `Report ${report} (${args.from} to ${args.to}).`, {
    report,
    from: args.from,
    to: args.to,
    data: jsonizeOpenValue(data),
  });
});

const getFxRate = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(GetFxRateArgs, normalizedInput);
  const reports = yield* Reports;
  const fx = yield* reports.fxRate(caller, { currency: args.currency, on: args.on });
  return yield* okResult("get_fx_rate", `FX rate for ${args.currency} on ${args.on}.`, fx);
});

const createDraft = Effect.fnUntraced(function* ({ caller, normalizedInput, grant }: ToolRequest) {
  const args = yield* decodeArgs(CreateDraftArgs, normalizedInput);
  const { idempotencyKey, ...input } = args;
  const documents = yield* Documents;
  const document = yield* documents.createDraft(
    caller,
    input,
    idempotencyKey !== undefined
      ? { requestKey: mcpRequestKey(grant.grantId, idempotencyKey) }
      : undefined,
  );
  return yield* okResult(
    "create_draft",
    `Created draft ${document.id} (rev ${document.revision}).`,
    { document: prepareDocumentView(document) },
  );
});

const updateDraft = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(UpdateDraftArgs, normalizedInput);
  yield* requireActions(caller, ["document.edit"]);
  const documents = yield* Documents;
  const existing = yield* documents.get(caller, args.documentId);
  if (existing.status !== "draft") {
    return yield* Conflict.make({ reason: "illegal_transition" });
  }
  const document = yield* documents.edit(caller, args.documentId, args.patch, args.revision);
  return yield* okResult(
    "update_draft",
    `Updated draft ${document.id} (rev ${document.revision}).`,
    { document: prepareDocumentView(document) },
  );
});

const editDocument = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(EditDocumentArgs, normalizedInput);
  yield* requireActions(caller, ["document.edit"]);
  const documents = yield* Documents;
  const document = yield* documents.edit(caller, args.documentId, args.patch, args.revision);
  return yield* okResult(
    "edit_document",
    `Updated document ${document.id} (rev ${document.revision}).`,
    { document: prepareDocumentView(document) },
  );
});

const contactSaveOptions = (
  grantId: ToolRequest["grant"]["grantId"],
  idempotencyKey: string | undefined,
  isCreate: boolean,
) => {
  const requestKey =
    idempotencyKey !== undefined ? mcpRequestKey(grantId, idempotencyKey) : undefined;
  if (isCreate) {
    return requestKey !== undefined ? { requestKey, create: true } : { create: true };
  }
  return requestKey !== undefined ? { requestKey } : undefined;
};

const upsertContact = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
  grant,
}: ToolRequest) {
  const args = yield* decodeArgs(UpsertContactArgs, normalizedInput);
  const contacts = yield* Contacts;
  if (args.ico === undefined && args.contact === undefined) {
    return yield* ToolInvalidParams.make({ message: "Missing contact fields" });
  }
  const contact =
    args.ico !== undefined
      ? yield* contacts.fromIco(
          caller,
          args.ico,
          args.role !== undefined ? { role: args.role } : undefined,
        )
      : yield* contacts.save(
          caller,
          {
            ...args.contact,
            ...(args.contactId !== undefined && args.revision !== undefined
              ? { id: args.contactId, expectedRevision: args.revision }
              : undefined),
          },
          contactSaveOptions(grant.grantId, args.idempotencyKey, args.contactId === undefined),
        );
  return yield* okResult("upsert_contact", `Saved contact (rev ${contact.revision}).`, {
    contact: jsonizeOpenValue(contact),
  });
});

const recordExpense = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
  grant,
}: ToolRequest) {
  const args = yield* decodeArgs(RecordExpenseArgs, normalizedInput, { onExcessProperty: "error" });
  const expenses = yield* Expenses;
  const expense = yield* expenses.record(
    caller,
    args.expense,
    args.idempotencyKey !== undefined
      ? { requestKey: mcpRequestKey(grant.grantId, args.idempotencyKey) }
      : undefined,
  );
  return yield* okResult(
    "record_expense",
    `Recorded expense (${expense.status}, rev ${expense.revision}).`,
    { expense: jsonizeOpenValue(expense) },
  );
});

const recordPayment = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
  grant,
}: ToolRequest) {
  const args = yield* decodeArgs(RecordPaymentArgs, normalizedInput);
  const { idempotencyKey, ...input } = args;
  const payments = yield* Payments;
  const result = yield* payments.record(
    caller,
    input,
    idempotencyKey !== undefined
      ? { requestKey: mcpRequestKey(grant.grantId, idempotencyKey) }
      : undefined,
  );
  return yield* okResult("record_payment", `Recorded payment (settlement: ${result.settlement}).`, {
    ...result,
    payment: jsonizeOpenValue(result.payment),
    issued: Arr.map(result.issued, prepareDocumentView),
  });
});

const settleProforma = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
  grant,
}: ToolRequest) {
  const args = yield* decodeArgs(SettleProformaArgs, normalizedInput);
  yield* requireActions(caller, ["payment.write"]);
  const documents = yield* Documents;
  const proforma = yield* documents.get(caller, args.proformaId);
  if (proforma.kind !== "proforma") {
    return yield* Conflict.make({ reason: "illegal_transition" });
  }
  const payments = yield* Payments;
  const result = yield* payments.record(
    caller,
    {
      target: { document: args.proformaId },
      ...(args.amount !== undefined ? { amount: args.amount } : undefined),
      ...(args.paidOn !== undefined ? { paidOn: args.paidOn } : undefined),
      ...(args.method !== undefined ? { method: args.method } : undefined),
    },
    args.idempotencyKey !== undefined
      ? { requestKey: mcpRequestKey(grant.grantId, args.idempotencyKey) }
      : undefined,
  );
  return yield* okResult(
    "settle_proforma",
    `Settled proforma ${proforma.number ?? proforma.id} (settlement: ${result.settlement}).`,
    {
      ...result,
      payment: jsonizeOpenValue(result.payment),
      issued: Arr.map(result.issued, prepareDocumentView),
    },
  );
});

const lockDocument = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(LockDocumentArgs, normalizedInput);
  const documents = yield* Documents;
  const document = yield* documents.lock(caller, args.documentId);
  return yield* okResult("lock_document", `Locked document ${document.number ?? document.id}.`, {
    document: prepareDocumentView(document),
  });
});

const previewTemplateIssue = Effect.fnUntraced(function* (
  { caller, mint }: ToolRequest,
  templates: Templates["Service"],
  args: typeof CreateFromTemplateArgs.Type,
) {
  yield* requireActions(caller, requiredActions("create_from_template", { as: "issued" }));
  const template = yield* templates.get(caller, args.templateId);
  const input = yield* templatePreviewInput(template, args.patch);
  const documents = yield* Documents;
  const previewDoc = yield* documents.preview(caller, input);
  const summary = documentSummaryOf(previewDoc);
  const minted = yield* mint(template.revision);
  const templateName = template["name"];
  return yield* confirmationPreview({
    action: "create_from_template",
    token: minted.token,
    expiresAt: minted.expiresAt,
    text: `Issue ${summary.kind} for ${summary.contact}, ${summary.total} ${summary.currency}, due ${summary.dueOn}, from template "${templateName}". The number will be assigned on confirm.`,
    document: summary,
    warnings: documentWarnings(previewDoc),
  });
});

const createFromTemplate = Effect.fnUntraced(function* (request: ToolRequest) {
  const { caller, normalizedInput, grant, confirm } = request;
  const args = yield* decodeArgs(CreateFromTemplateArgs, normalizedInput);
  const templates = yield* Templates;
  if (args.as !== "issued") {
    if (args.confirm !== undefined || args.confirmationToken !== undefined) {
      return yield* confirmationRequiredError();
    }
    const document = yield* templates.use(
      caller,
      args.templateId,
      {
        as: "draft",
        ...(args.patch !== undefined ? { patch: args.patch } : undefined),
      },
      args.idempotencyKey !== undefined
        ? { requestKey: mcpRequestKey(grant.grantId, args.idempotencyKey) }
        : undefined,
    );
    return yield* okResult("create_from_template", `Created draft ${document.id} from template.`, {
      document: prepareDocumentView(document),
    });
  }

  const step = confirmStep(args);
  if (step === "malformed") return yield* confirmationRequiredError();

  if (step === "preview") return yield* previewTemplateIssue(request, templates, args);

  const document = yield* confirm(
    args.confirmationToken,
    { table: "templates", id: args.templateId },
    (requestOptions) =>
      templates.use(
        caller,
        args.templateId,
        {
          as: "issued",
          ...(args.patch !== undefined ? { patch: args.patch } : undefined),
        },
        requestOptions,
      ),
  );
  return yield* confirmedDocument(
    "create_from_template",
    `Issued document ${document.number ?? document.id} from template.`,
    document,
  );
});

const previewIssue = Effect.fnUntraced(function* (
  { caller, mint }: ToolRequest,
  documents: Documents["Service"],
  args: typeof IssueDocumentArgs.Type,
) {
  yield* requireActions(caller, requiredActions("issue_document", args));
  let previewDoc: DocumentView;
  let subjectRevision: number | null;
  if ("draft" in args.from) {
    const draft = yield* documents.get(caller, args.from.draft);
    if (draft.revision !== args.from.revision) {
      return yield* Conflict.make({
        reason: "revision_changed",
        currentRevision: draft.revision,
      });
    }
    previewDoc = draft;
    subjectRevision = draft.revision;
  } else {
    previewDoc = yield* documents.preview(caller, args.from.input);
    subjectRevision = null;
  }
  const minted = yield* mint(subjectRevision);
  const docSummary = documentSummaryOf(previewDoc);
  const sendSummary: ConfirmationSendSummaryType | undefined =
    args.send !== undefined
      ? {
          to: args.send.to !== undefined ? [...args.send.to] : [],
          language: args.send.language ?? caller.locale,
        }
      : undefined;
  const sendNote =
    sendSummary !== undefined
      ? ` Then email it (${sendSummary.language})${sendSummary.to.length > 0 ? ` to ${Arr.join(sendSummary.to, ", ")}` : ""}.`
      : "";
  return yield* confirmationPreview({
    action: "issue_document",
    token: minted.token,
    expiresAt: minted.expiresAt,
    text: `Issue ${docSummary.kind} for ${docSummary.contact}, ${docSummary.total} ${docSummary.currency}${docSummary.dueOn !== undefined ? `, due ${docSummary.dueOn}` : ""}.${sendNote}`,
    document: docSummary,
    warnings: documentWarnings(previewDoc),
    ...(sendSummary !== undefined ? { send: sendSummary } : undefined),
  });
});

const issueDocument = Effect.fnUntraced(function* (request: ToolRequest) {
  const { caller, normalizedInput, confirm } = request;
  const args = yield* decodeArgs(IssueDocumentArgs, normalizedInput);
  const step = confirmStep(args);
  if (step === "malformed") return yield* confirmationRequiredError();

  const documents = yield* Documents;
  if (step === "preview") return yield* previewIssue(request, documents, args);

  const document = yield* confirm(args.confirmationToken, undefined, (requestOptions) =>
    documents.issue(
      caller,
      "draft" in args.from
        ? { draft: args.from.draft, expectedRevision: args.from.revision }
        : { input: args.from.input },
      {
        ...requestOptions,
        ...(args.send !== undefined ? { send: args.send } : undefined),
      },
    ),
  );
  return yield* confirmedDocument(
    "issue_document",
    `Issued document ${document.number ?? document.id}.`,
    document,
  );
});

const previewEmail = Effect.fnUntraced(function* (
  { caller, mint }: ToolRequest,
  documents: Documents["Service"],
  tool: "send_document" | "send_reminder",
  documentId: DocumentView["id"],
  sendOptions: Parameters<Documents["Service"]["previewSend"]>[2],
) {
  yield* requireActions(caller, requiredActions(tool, {}));
  const doc = yield* documents.get(caller, documentId);
  const sendPreview = yield* documents.previewSend(caller, documentId, sendOptions);
  const minted = yield* mint(doc.revision);
  const lead = tool === "send_document" ? "Send" : "Send payment reminder for";
  return yield* confirmationPreview({
    action: tool,
    token: minted.token,
    expiresAt: minted.expiresAt,
    text: `${lead} ${doc.kind} ${doc.number ?? doc.id} to ${Arr.join(sendPreview.to, ", ")} in ${sendPreview.language} (subject: "${sendPreview.subject}").`,
    document: documentSummaryOf(doc),
    send: {
      to: [...sendPreview.to],
      language: sendPreview.language,
      subject: sendPreview.subject,
    },
  });
});

const sendDocument = Effect.fnUntraced(function* (request: ToolRequest) {
  const { caller, normalizedInput, confirm } = request;
  const args = yield* decodeArgs(SendDocumentArgs, normalizedInput);
  const step = confirmStep(args);
  if (step === "malformed") return yield* confirmationRequiredError();

  const documents = yield* Documents;
  const sendOptions = {
    ...(args.to !== undefined ? { to: args.to } : undefined),
    ...(args.language !== undefined ? { language: args.language } : undefined),
    ...(args.reminders !== undefined ? { reminders: args.reminders } : undefined),
    purpose: "document" as const,
  };

  if (step === "preview") {
    return yield* previewEmail(request, documents, "send_document", args.documentId, sendOptions);
  }

  const delivery = yield* confirm(
    args.confirmationToken,
    { table: "documents", id: args.documentId },
    (requestOptions) => documents.send(caller, args.documentId, sendOptions, requestOptions),
  );
  return yield* okResult("send_document", `Queued email delivery ${delivery.deliveryId}.`, {
    _tag: "Confirmed",
    result: delivery,
  });
});

const sendReminder = Effect.fnUntraced(function* (request: ToolRequest) {
  const { caller, normalizedInput, confirm } = request;
  const args = yield* decodeArgs(SendReminderArgs, normalizedInput);
  const step = confirmStep(args);
  if (step === "malformed") return yield* confirmationRequiredError();

  const documents = yield* Documents;
  const sendOptions = {
    ...(args.to !== undefined ? { to: args.to } : undefined),
    purpose: "reminder" as const,
  };

  if (step === "preview") {
    return yield* previewEmail(request, documents, "send_reminder", args.documentId, sendOptions);
  }

  const delivery = yield* confirm(
    args.confirmationToken,
    { table: "documents", id: args.documentId },
    (requestOptions) => documents.send(caller, args.documentId, sendOptions, requestOptions),
  );
  return yield* okResult("send_reminder", `Queued payment reminder ${delivery.deliveryId}.`, {
    _tag: "Confirmed",
    result: delivery,
  });
});

const createFinalInvoice = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
  mint,
  confirm,
}: ToolRequest) {
  const args = yield* decodeArgs(CreateFinalInvoiceArgs, normalizedInput);
  const step = confirmStep(args);
  if (step === "malformed") return yield* confirmationRequiredError();

  const documents = yield* Documents;
  const input = args.patch !== undefined ? { patch: args.patch } : undefined;

  if (step === "preview") {
    yield* requireActions(caller, requiredActions("create_final_invoice", {}));
    const proforma = yield* documents.get(caller, args.proformaId);
    const previewDoc = yield* documents.previewFinalInvoice(caller, args.proformaId, input);
    const minted = yield* mint(proforma.revision);
    const summary = documentSummaryOf(previewDoc);
    return yield* confirmationPreview({
      action: "create_final_invoice",
      token: minted.token,
      expiresAt: minted.expiresAt,
      text: `Issue Final Invoice for Proforma ${proforma.number ?? proforma.id} (${summary.contact}), amount due ${summary.total} ${summary.currency}.`,
      document: summary,
      warnings: documentWarnings(previewDoc),
    });
  }

  const document = yield* confirm(
    args.confirmationToken,
    { table: "documents", id: args.proformaId },
    (requestOptions) => documents.issueFinalInvoice(caller, args.proformaId, input, requestOptions),
  );
  return yield* confirmedDocument(
    "create_final_invoice",
    `Issued Final Invoice ${document.number ?? document.id}.`,
    document,
  );
});

const createCreditNote = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
  mint,
  confirm,
}: ToolRequest) {
  const args = yield* decodeArgs(CreateCreditNoteArgs, normalizedInput);
  const step = confirmStep(args);
  if (step === "malformed") return yield* confirmationRequiredError();

  const documents = yield* Documents;
  const correctionInput = {
    reason: args.reason,
    lines: args.lines,
    ...(args.correctedOn !== undefined ? { correctedOn: args.correctedOn } : undefined),
  };

  if (step === "preview") {
    yield* requireActions(caller, requiredActions("create_credit_note", {}));
    const source = yield* documents.get(caller, args.documentId);
    const previewDoc = yield* documents.previewCorrection(caller, args.documentId, correctionInput);
    const minted = yield* mint(source.revision);
    const summary = documentSummaryOf(previewDoc);
    return yield* confirmationPreview({
      action: "create_credit_note",
      token: minted.token,
      expiresAt: minted.expiresAt,
      text: `Issue Credit Note against ${source.number ?? source.id} (${summary.contact}), total ${summary.total} ${summary.currency}, reason: "${args.reason}".`,
      document: summary,
      warnings: documentWarnings(previewDoc),
    });
  }

  const document = yield* confirm(
    args.confirmationToken,
    { table: "documents", id: args.documentId },
    (requestOptions) => documents.correct(caller, args.documentId, correctionInput, requestOptions),
  );
  return yield* confirmedDocument(
    "create_credit_note",
    `Issued Credit Note ${document.number ?? document.id}.`,
    document,
  );
});

const listNotifications = Effect.fnUntraced(function* ({ caller, normalizedInput }: ToolRequest) {
  const args = yield* decodeArgs(ListNotificationsArgs, normalizedInput);
  const inbox = yield* Inbox;
  const page = yield* inbox.list(
    { userId: caller.userId },
    {
      unreadOnly: args.unreadOnly ?? false,
      limit: args.limit ?? 20,
      cursor: args.cursor ?? null,
      workspaceId: caller.workspaceId,
    },
  );
  const structured = {
    nextCursor: page.nextCursor,
    items: Arr.map(page.items, (row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      topic: row.topic,
      severity: row.severity,
      params: row.params,
      resource:
        row.resourceType === null || row.resourceId === null
          ? null
          : { type: row.resourceType, id: row.resourceId },
      readAt: row.readAt,
      createdAt: row.createdAt,
    })),
  };
  return yield* okResult(
    "list_notifications",
    `Returned ${structured.items.length} notification(s).`,
    structured,
  );
});

const markNotificationRead = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
}: ToolRequest) {
  const args = yield* decodeArgs(MarkNotificationReadArgs, normalizedInput);
  const inbox = yield* Inbox;
  yield* inbox.markRead({ userId: caller.userId }, args.notificationId, caller.workspaceId);
  return yield* okResult(
    "mark_notification_read",
    `Marked notification ${args.notificationId} as read.`,
    { notificationId: args.notificationId, read: true },
  );
});

const markAllNotificationsRead = Effect.fnUntraced(function* ({
  caller,
  normalizedInput,
}: ToolRequest) {
  yield* decodeArgs(NoArgs, normalizedInput);
  const inbox = yield* Inbox;
  const updated = yield* inbox.markAllRead({ userId: caller.userId }, caller.workspaceId);
  return yield* okResult(
    "mark_all_notifications_read",
    `Marked ${updated} notification(s) as read.`,
    { updated },
  );
});

type ToolHandler = (
  request: ToolRequest,
) => Effect.Effect<
  McpToolCallResult,
  ToolInvalidParams | CoreError,
  McpToolServices | RequestOutcome
>;

const TOOL_HANDLERS = {
  get_workspace: getWorkspace,
  list_documents: listDocuments,
  get_document: getDocument,
  get_document_history: getDocumentHistory,
  get_document_pdf: getDocumentPdf,
  list_payments: listPayments,
  list_invoice_templates: listInvoiceTemplates,
  list_expenses: listExpenses,
  get_expense: getExpense,
  list_contacts: listContacts,
  lookup_ares: lookupAres,
  list_price_list_items: listPriceListItems,
  get_share_link: getShareLink,
  get_report: getReport,
  get_fx_rate: getFxRate,
  create_draft: createDraft,
  update_draft: updateDraft,
  edit_document: editDocument,
  upsert_contact: upsertContact,
  record_expense: recordExpense,
  record_payment: recordPayment,
  settle_proforma: settleProforma,
  lock_document: lockDocument,
  create_from_template: createFromTemplate,
  issue_document: issueDocument,
  send_document: sendDocument,
  send_reminder: sendReminder,
  create_final_invoice: createFinalInvoice,
  create_credit_note: createCreditNote,
  list_notifications: listNotifications,
  mark_notification_read: markNotificationRead,
  mark_all_notifications_read: markAllNotificationsRead,
} satisfies Record<McpToolName, ToolHandler>;

export const callTool = Effect.fn("callTool")(function* (
  name: string,
  rawArgs: Schema.Json | undefined,
  auth: AuthenticatedMcpCaller,
) {
  const normalizedInput = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (!Schema.is(Schema.JsonObject)(normalizedInput)) {
    return yield* ToolInvalidParams.make({ message: "Tool arguments must be a JSON object" });
  }
  const httpTool = generatedHttpTools.get(name);
  if (httpTool !== undefined) {
    return yield* callHttpTool(httpTool, normalizedInput, auth).pipe(
      Effect.catchTag("HttpToolInvalidParams", ({ message }) =>
        Effect.fail(ToolInvalidParams.make({ message })),
      ),
      Effect.catchTags({
        Invalid: coreErrorToolResult(auth.caller),
        Conflict: coreErrorToolResult(auth.caller),
        Forbidden: coreErrorToolResult(auth.caller),
        NotFound: coreErrorToolResult(auth.caller),
        Unavailable: coreErrorToolResult(auth.caller),
      }),
    );
  }
  const def = TOOL_BY_NAME.get(name);
  if (def === undefined) {
    return yield* ToolInvalidParams.make({ message: `Unknown tool: ${name}` });
  }

  const { caller, grant } = auth;
  // Same gate as `tools/list`, before arguments are decoded: an out-of-scope call must not
  // reveal argument errors or reach the handler.
  const refusal = yield* requireActions(caller, def.actions).pipe(
    Effect.as(undefined),
    Effect.catchTag("Forbidden", coreErrorToolResult(caller)),
  );
  if (refusal !== undefined) return refusal;
  const confirmations = yield* McpConfirmations;
  const approval = toolConfirmations(auth, def.name, normalizedInput, confirmations);
  const singleOutcome = yield* makeRequestOutcome;
  const handle: ToolHandler = TOOL_HANDLERS[def.name];

  return yield* handle({ caller, grant, normalizedInput, ...approval }).pipe(
    Effect.provideService(RequestOutcome, singleOutcome),
    Effect.catchIf(
      (error): error is CoreError => error._tag !== "ToolInvalidParams",
      coreErrorToolResult(caller),
    ),
  );
});
