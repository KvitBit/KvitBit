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
import {
  type CachedCollection,
  type GettableCollection,
  type ListQuery,
  LocalStore,
  type OnlineClient,
  type ReadSource,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { href } from "../app/routing";
import type { ModelContext, RunTool, ToolNavigation } from "./context";
import { makeToolLockRegistry, registerTool, type ToolLockRegistry } from "./register";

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
    request: (args: Input) => Effect.Effect<Served<Value>, Failure, LocalStore>,
    inputSchema?: ReturnType<typeof toolJsonSchema>,
  ) =>
    tool({
      ...described(descriptor),
      input: descriptor.input,
      inputSchema,
      annotations: { readOnlyHint: descriptor.readOnly, untrustedContentHint: true },
      execute: (args) => request(args).pipe(Effect.flatMap(answer(output))),
    });
  return [
    read(tools.kvitbit_list_workspaces, Schema.Array(WorkspaceSummary), () =>
      online((client) => client.myWorkspaces.listMine()),
    ),
    read(tools.kvitbit_get_workspace, WorkspaceView, () =>
      Effect.flatMap(LocalStore, (store) =>
        store
          .lookup({ kind: "workspace", workspaceId, policy: "serverOnly" })
          .pipe(Effect.map((value): Served<WorkspaceView> => ({ value, source: "server" }))),
      ),
    ),
    read(tools.kvitbit_list_documents, Page(DocumentSummary), (query) =>
      cachedList(workspaceId, "documents", query),
    ),
    read(tools.kvitbit_get_document, DocumentView, ({ documentId }) =>
      cachedGet(workspaceId, "documents", documentId),
    ),
    read(tools.kvitbit_list_contacts, Page(ContactView), (query) =>
      cachedList(workspaceId, "contacts", query),
    ),
    read(tools.kvitbit_lookup_ares, RegistryResult, ({ ico }) =>
      online((client) => client.registry.lookupCompany({ params: { ico } })),
    ),
    read(
      tools.kvitbit_list_expenses,
      Page(ExpenseSummary),
      (query) => cachedList(workspaceId, "expenses", query),
      // The decoder checks unknown filters explicitly. Advertise the contract’s closed shape.
      toolJsonSchema(tools.kvitbit_list_expenses.input),
    ),
    read(tools.kvitbit_get_report, ReportView, ({ report, ...query }) =>
      online((client) =>
        client.reports.run({ params: { ...params, report: reportKindFromMcp(report) }, query }),
      ),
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

/**
 * Saves the draft through the outbox, keyed by the agent's `idempotencyKey` when it sends one.
 * Online the result is the saved draft and its editor opens; offline the draft is queued (no
 * number, ADR-0014) and the result names the queued intent. A refusal fails the call and, as on
 * a form, leaves no intent behind: the refused intent is discarded.
 */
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
  const base = { workspaceId, payload: { ...input, kind: "invoice" as const } };
  const store = yield* LocalStore;
  const written = yield* store.write(
    "documents.createDraft",
    idempotencyKey === undefined ? base : { ...base, requestKey: idempotencyKey },
  );
  if (written._tag === "Queued") {
    return { queued: true, intentId: written.intent.id, kind: "invoice", editorOpened: false };
  }
  if (written._tag !== "Confirmed") {
    if (written.intent !== null) {
      yield* Effect.ignore(store.discard({ _tag: "Workspace", workspaceId }, written.intent.id));
    }
    return yield* Effect.fail(written.error);
  }
  const draft = written.value;
  const result = yield* Schema.encodeEffect(Schema.toCodecJson(DocumentView))(draft);
  yield* Effect.sync(() =>
    navigation.open(href({ _tag: "DocumentEdit", ws, id: draft.id }), expectedSequence),
  );
  return result;
});

export const mountTools = ({
  context,
  run,
  locks = makeToolLockRegistry(),
  page,
  navigation,
}: {
  readonly context: ModelContext;
  readonly run: RunTool;
  readonly locks?: ToolLockRegistry | undefined;
  readonly page: ToolPage;
  readonly navigation: ToolNavigation;
}) => {
  const tool = registrar(context, run, locks);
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

/** A read's value and where it came from: a cache answer is flagged so an agent can tell. */
interface Served<Value> {
  readonly value: Value;
  readonly source: ReadSource;
}

const answer =
  <Value>(schema: Schema.Codec<Value, unknown, never, never>) =>
  ({ value, source }: Served<Value>) =>
    Schema.encodeEffect(Schema.toCodecJson(schema))(value).pipe(
      Effect.map((data) => (source === "cache" ? { servedFrom: "offline-cache", data } : data)),
    );

const online = <Result, Failure>(
  request: (client: OnlineClient) => Effect.Effect<Result, Failure>,
) =>
  Effect.flatMap(LocalStore, (store) => store.online(request)).pipe(
    Effect.map((value): Served<Result> => ({ value, source: "server" })),
  );

/** Ask the server first so a cache result can be labeled as an offline fallback. */
const cachedList = <C extends CachedCollection>(
  workspaceId: WorkspaceId,
  collection: C,
  query: ListQuery<C>,
) =>
  Effect.flatMap(LocalStore, (store) =>
    store.list({ collection, workspaceId, query, policy: "networkFirst" }),
  ).pipe(Effect.map(({ value, source }) => ({ value, source })));

const cachedGet = <C extends GettableCollection>(
  workspaceId: WorkspaceId,
  collection: C,
  id: string,
) =>
  Effect.flatMap(LocalStore, (store) =>
    store.get({ collection, workspaceId, id, policy: "networkFirst" }),
  ).pipe(Effect.map(({ value, source }) => ({ value, source })));

const registrar =
  (context: ModelContext, run: RunTool, locks: ToolLockRegistry) =>
  <Input, Failure>(definition: Parameters<typeof registerTool<Input, Failure>>[0]["definition"]) =>
    registerTool({ context, run, locks, definition });
