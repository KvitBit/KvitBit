import {
  CreateDraftArgs,
  DocumentIdArgs,
  GetReportArgs,
  ListContactsArgs,
  ListDocumentsArgs,
  ListExpensesArgs,
  LookupAresArgs,
  MCP_RESOURCES,
  MCP_TOOLS,
  NoArgs,
  reportKindFromMcp,
  toolJsonSchema,
} from "@kvitbit/api-contract";
import {
  ContactView,
  DocumentSummary,
  DocumentView,
  ExpenseSummary,
  Page,
  RegistryResult,
  ReportView,
  type WorkspaceId,
  type WorkspaceSlug,
  WorkspaceSummary,
  WorkspaceView,
} from "@kvitbit/domain";
import { Api } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Client } from "../app/api";
import { href } from "../app/routing";
import type { ModelContext, RunTool, ToolNavigation } from "./context";
import { registerTool } from "./register";

const PublicPath = Schema.Literals([
  "/",
  "/docs/mcp",
  "/android",
  "/legal/privacy",
  "/legal/terms",
]);
const NavigateInput = Schema.Struct({ path: PublicPath });
const DraftInput = CreateDraftArgs.mapFields(({ kind: _kind, ...fields }) => fields);
const readOnly = { readOnlyHint: true };
const content = { readOnlyHint: true, untrustedContentHint: true };

interface ToolPage {
  readonly route: string;
  readonly locale: string;
  readonly workspaceId: WorkspaceId | null;
  readonly workspaceSlug: WorkspaceSlug | null;
  readonly canDraft: boolean;
}

const workspaceTools = (
  tool: ReturnType<typeof registrar>,
  workspaceId: WorkspaceId,
  ws: WorkspaceSlug,
  canDraft: boolean,
  navigation: ToolNavigation,
) => {
  const params = { workspaceId };
  const read = <Input, Value, Failure>(
    name: string,
    description: string,
    input: Schema.Codec<Input, unknown, never, never>,
    output: Schema.Codec<Value, unknown, never, never>,
    request: (client: Client, args: Input) => Effect.Effect<Value, Failure>,
    inputSchema?: ReturnType<typeof toolJsonSchema>,
  ) =>
    tool({
      name,
      description,
      input,
      inputSchema,
      annotations: content,
      execute: (args) => call((client) => request(client, args)).pipe(wire(output)),
    });
  return [
    read(
      "kvitbit_list_workspaces",
      "List workspaces available to the signed-in user.",
      NoArgs,
      Schema.Array(WorkspaceSummary),
      (client) => client.myWorkspaces.listMine(),
    ),
    read("kvitbit_get_workspace", "Get the active workspace.", NoArgs, WorkspaceView, (client) =>
      client.workspace.current({ params }),
    ),
    read(
      "kvitbit_list_documents",
      "List documents in the active workspace.",
      ListDocumentsArgs,
      Page(DocumentSummary),
      (client, query) => client.documents.list({ params, query }),
    ),
    read(
      "kvitbit_get_document",
      "Get a document in the active workspace.",
      DocumentIdArgs,
      DocumentView,
      (client, { documentId }) => client.documents.get({ params: { ...params, documentId } }),
    ),
    read(
      "kvitbit_list_contacts",
      "Search contacts in the active workspace.",
      ListContactsArgs,
      Page(ContactView),
      (client, query) => client.contacts.search({ params, query }),
    ),
    read(
      "kvitbit_lookup_ares",
      "Look up a Czech business by its IČO.",
      LookupAresArgs,
      RegistryResult,
      (client, { ico }) => client.registry.lookupCompany({ params: { ico } }),
    ),
    read(
      "kvitbit_list_expenses",
      "List expenses in the active workspace.",
      ListExpensesArgs,
      Page(ExpenseSummary),
      (client, query) => client.expenses.list({ params, query }),
      // The decoder checks unknown filters explicitly. Advertise the contract’s closed shape.
      toolJsonSchema(ListExpensesArgs),
    ),
    read(
      "kvitbit_get_report",
      "Run a report for a date range in the active workspace.",
      GetReportArgs,
      ReportView,
      (client, { report, ...query }) =>
        client.reports.run({ params: { ...params, report: reportKindFromMcp(report) }, query }),
    ),
    ...(canDraft ? [invoiceDraftTool(tool, workspaceId, ws, navigation)] : []),
  ];
};

const invoiceDraftTool = (
  tool: ReturnType<typeof registrar>,
  workspaceId: WorkspaceId,
  ws: WorkspaceSlug,
  navigation: ToolNavigation,
) =>
  tool({
    name: "kvitbit_create_invoice_draft",
    description: "Save an unissued invoice draft and open its editor for review.",
    input: DraftInput,
    annotations: { readOnlyHint: false, consequentialHint: true, untrustedContentHint: true },
    execute: (args) => createInvoiceDraft({ args, workspaceId, ws, navigation }),
  });

const createInvoiceDraft = Effect.fn("WebMcp.createInvoiceDraft")(function* ({
  args: { idempotencyKey, ...input },
  workspaceId,
  ws,
  navigation,
}: {
  readonly args: typeof DraftInput.Type;
  readonly workspaceId: WorkspaceId;
  readonly ws: WorkspaceSlug;
  readonly navigation: ToolNavigation;
}) {
  const expectedSequence = yield* Effect.sync(navigation.sequence);
  const client = yield* Api.KvitbitApi;
  const draft = yield* client.documents.createDraft({
    params: { workspaceId },
    headers: idempotencyKey === undefined ? {} : Api.idempotencyHeaders(idempotencyKey),
    payload: { ...input, kind: "invoice" },
  });
  const result = yield* Schema.encodeEffect(Schema.toCodecJson(DocumentView))(draft);
  yield* Effect.sync(() =>
    navigation.open(href({ _tag: "DocumentEdit", ws, id: draft.id }), expectedSequence),
  );
  return result;
});

export const mountTools = ({
  context,
  run,
  page,
  navigation,
}: {
  readonly context: ModelContext;
  readonly run: RunTool;
  readonly page: ToolPage;
  readonly navigation: ToolNavigation;
}) => {
  const tool = registrar(context, run);
  return Effect.all(
    [
      tool({
        name: "kvitbit_get_site_info",
        description: "Get Kvitbit's product overview and integration links.",
        input: NoArgs,
        annotations: readOnly,
        execute: () =>
          Effect.succeed({
            name: "Kvitbit",
            description:
              "Invoicing and expense management for Czech freelancers and small companies.",
            documentation: "/docs/mcp",
            mcp: "/mcp",
            llms: "/llms.txt",
            openApi: "/api/v1/openapi.json",
          }),
      }),
      tool({
        name: "kvitbit_get_page_context",
        description: "Get the current page type and language.",
        input: NoArgs,
        annotations: readOnly,
        execute: () => Effect.succeed({ route: page.route, locale: page.locale }),
      }),
      tool({
        name: "kvitbit_navigate",
        description: "Open a public Kvitbit page.",
        input: NavigateInput,
        annotations: { readOnlyHint: false, consequentialHint: false },
        execute: ({ path }) =>
          Effect.sync(() => {
            navigation.open(path, navigation.sequence());
            return { path };
          }),
      }),
      tool({
        name: "kvitbit_list_mcp_capabilities",
        description: "List remote MCP tools and resources.",
        input: NoArgs,
        annotations: readOnly,
        execute: () =>
          Effect.succeed({
            tools: Arr.map(MCP_TOOLS, ({ name, scope, mode }) => ({ name, scope, mode })),
            resources: MCP_RESOURCES,
          }),
      }),
      ...(page.workspaceId === null || page.workspaceSlug === null
        ? []
        : workspaceTools(tool, page.workspaceId, page.workspaceSlug, page.canDraft, navigation)),
    ],
    { concurrency: "unbounded", discard: true },
  );
};

const call = <Result, Failure>(request: (client: Client) => Effect.Effect<Result, Failure>) =>
  Effect.flatMap(Api.KvitbitApi, request);

const registrar =
  (context: ModelContext, run: RunTool) =>
  <Input, Failure>(definition: Parameters<typeof registerTool<Input, Failure>>[0]["definition"]) =>
    registerTool({ context, run, definition });

const wire = <Value>(schema: Schema.Codec<Value, unknown, never, never>) =>
  Effect.flatMap(Schema.encodeEffect(Schema.toCodecJson(schema)));
