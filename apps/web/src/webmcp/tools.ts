import {
  DEVELOPER_DOCS,
  DOC_PAGES,
  MCP_PATH,
  MCP_RESOURCES,
  mcpToolDiscovery,
  reportKindFromMcp,
  toolJsonSchema,
  WEBMCP_TOOLS as tools,
  WEBMCP_SITE_PAGES,
  type WebMcpTool,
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

/** Public pages `kvitbit_navigate` opens: the site pages plus every developer doc page. */
const navigationPaths = [
  ...Arr.map(WEBMCP_SITE_PAGES, (page) => page.path),
  ...Arr.map(DEVELOPER_DOCS, (page) => page.path),
];
const NavigateInput = Schema.Struct({ path: Schema.Literals(navigationPaths) });
const described = (tool: WebMcpTool) => ({
  name: tool.name,
  title: tool.title,
  description: tool.description,
  annotations: { readOnlyHint: tool.readOnly },
});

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
    descriptor: WebMcpTool & { readonly input: Schema.Codec<Input, unknown, never, never> },
    output: Schema.Codec<Value, unknown, never, never>,
    request: (client: Client, args: Input) => Effect.Effect<Value, Failure>,
    inputSchema?: ReturnType<typeof toolJsonSchema>,
  ) =>
    tool({
      ...described(descriptor),
      input: descriptor.input,
      inputSchema,
      annotations: { readOnlyHint: descriptor.readOnly, untrustedContentHint: true },
      execute: (args) => call((client) => request(client, args)).pipe(wire(output)),
    });
  return [
    read(tools.kvitbit_list_workspaces, Schema.Array(WorkspaceSummary), (client) =>
      client.myWorkspaces.listMine(),
    ),
    read(tools.kvitbit_get_workspace, WorkspaceView, (client) =>
      client.workspace.current({ params }),
    ),
    read(tools.kvitbit_list_documents, Page(DocumentSummary), (client, query) =>
      client.documents.list({ params, query }),
    ),
    read(tools.kvitbit_get_document, DocumentView, (client, { documentId }) =>
      client.documents.get({ params: { ...params, documentId } }),
    ),
    read(tools.kvitbit_list_contacts, Page(ContactView), (client, query) =>
      client.contacts.search({ params, query }),
    ),
    read(tools.kvitbit_lookup_ares, RegistryResult, (client, { ico }) =>
      client.registry.lookupCompany({ params: { ico } }),
    ),
    read(
      tools.kvitbit_list_expenses,
      Page(ExpenseSummary),
      (client, query) => client.expenses.list({ params, query }),
      // The decoder checks unknown filters explicitly. Advertise the contract’s closed shape.
      toolJsonSchema(tools.kvitbit_list_expenses.input),
    ),
    read(tools.kvitbit_get_report, ReportView, (client, { report, ...query }) =>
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
    ...described(tools.kvitbit_create_invoice_draft),
    input: tools.kvitbit_create_invoice_draft.input,
    annotations: {
      readOnlyHint: tools.kvitbit_create_invoice_draft.readOnly,
      consequentialHint: true,
      untrustedContentHint: true,
    },
    execute: (args) => createInvoiceDraft({ args, workspaceId, ws, navigation }),
  });

const createInvoiceDraft = Effect.fn("WebMcp.createInvoiceDraft")(function* ({
  args: { idempotencyKey, ...input },
  workspaceId,
  ws,
  navigation,
}: {
  readonly args: typeof tools.kvitbit_create_invoice_draft.input.Type;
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
        ...described(tools.kvitbit_get_site_info),
        input: tools.kvitbit_get_site_info.input,
        execute: () =>
          Effect.succeed({
            name: "Kvitbit",
            description:
              "Invoicing and expense management for Czech freelancers and small companies.",
            documentation: DOC_PAGES.developers.path,
            mcp: MCP_PATH,
            llms: "/llms.txt",
            openApi: "/api/v1/openapi.json",
          }),
      }),
      tool({
        ...described(tools.kvitbit_get_page_context),
        input: tools.kvitbit_get_page_context.input,
        execute: () => Effect.succeed({ route: page.route, locale: page.locale }),
      }),
      tool({
        ...described(tools.kvitbit_navigate),
        input: NavigateInput,
        annotations: { readOnlyHint: tools.kvitbit_navigate.readOnly, consequentialHint: false },
        execute: ({ path }) =>
          Effect.sync(() => {
            navigation.open(path, navigation.sequence());
            return { path };
          }),
      }),
      tool({
        ...described(tools.kvitbit_list_mcp_capabilities),
        input: tools.kvitbit_list_mcp_capabilities.input,
        execute: () =>
          Effect.succeed({
            tools: mcpToolDiscovery,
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
