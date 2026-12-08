import {
  CreateDraftArgs,
  DocumentIdArgs,
  GetReportArgs,
  ListContactsArgs,
  ListDocumentsArgs,
  ListExpensesArgs,
  LookupAresArgs,
  MCP_RESOURCES,
  mcpToolDiscovery,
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
import {
  type CachedCollection,
  type GettableCollection,
  type ListQuery,
  LocalStore,
  type OnlineClient,
  type ReadSource,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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
    request: (args: Input) => Effect.Effect<Served<Value>, Failure, LocalStore>,
    inputSchema?: ReturnType<typeof toolJsonSchema>,
  ) =>
    tool({
      name,
      description,
      input,
      inputSchema,
      annotations: content,
      execute: (args) => request(args).pipe(Effect.flatMap(answer(output))),
    });
  return [
    read(
      "kvitbit_list_workspaces",
      "List workspaces available to the signed-in user.",
      NoArgs,
      Schema.Array(WorkspaceSummary),
      () => online((client) => client.myWorkspaces.listMine()),
    ),
    read("kvitbit_get_workspace", "Get the active workspace.", NoArgs, WorkspaceView, () =>
      online((client) => client.workspace.current({ params })),
    ),
    read(
      "kvitbit_list_documents",
      `List documents in the active workspace. ${OFFLINE_NOTE}`,
      ListDocumentsArgs,
      Page(DocumentSummary),
      (query) => cachedList(workspaceId, "documents", query),
    ),
    read(
      "kvitbit_get_document",
      `Get a document in the active workspace. ${OFFLINE_NOTE}`,
      DocumentIdArgs,
      DocumentView,
      ({ documentId }) => cachedGet(workspaceId, "documents", documentId),
    ),
    read(
      "kvitbit_list_contacts",
      `Search contacts in the active workspace. ${OFFLINE_NOTE}`,
      ListContactsArgs,
      Page(ContactView),
      (query) => cachedList(workspaceId, "contacts", query),
    ),
    read(
      "kvitbit_lookup_ares",
      "Look up a Czech business by its IČO.",
      LookupAresArgs,
      RegistryResult,
      ({ ico }) => online((client) => client.registry.lookupCompany({ params: { ico } })),
    ),
    read(
      "kvitbit_list_expenses",
      `List expenses in the active workspace. ${OFFLINE_NOTE}`,
      ListExpensesArgs,
      Page(ExpenseSummary),
      (query) => cachedList(workspaceId, "expenses", query),
      // The decoder checks unknown filters explicitly. Advertise the contract’s closed shape.
      toolJsonSchema(ListExpensesArgs),
    ),
    read(
      "kvitbit_get_report",
      "Run a report for a date range in the active workspace.",
      GetReportArgs,
      ReportView,
      ({ report, ...query }) =>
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
    name: "kvitbit_create_invoice_draft",
    description:
      "Save an unissued invoice draft and open its editor for review. Offline, the draft is " +
      "queued instead: the result is { queued: true, intentId, kind, editorOpened: false } and " +
      "the draft is saved once the browser is back online.",
    input: DraftInput,
    annotations: { readOnlyHint: false, consequentialHint: true, untrustedContentHint: true },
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
  readonly args: typeof DraftInput.Type;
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

const OFFLINE_NOTE =
  "Offline, the answer comes from this browser's cache as { servedFrom: 'offline-cache', data }.";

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

/** Cached reads: served by the server, else the local cache (ADR-0014). */
const cachedList = <C extends CachedCollection>(
  workspaceId: WorkspaceId,
  collection: C,
  query: ListQuery<C>,
) =>
  Effect.flatMap(LocalStore, (store) => store.list({ collection, workspaceId, query })).pipe(
    Effect.map(({ value, source }) => ({ value, source })),
  );

const cachedGet = <C extends GettableCollection>(
  workspaceId: WorkspaceId,
  collection: C,
  id: string,
) =>
  Effect.flatMap(LocalStore, (store) => store.get({ collection, workspaceId, id })).pipe(
    Effect.map(({ value, source }) => ({ value, source })),
  );

const registrar =
  (context: ModelContext, run: RunTool) =>
  <Input, Failure>(definition: Parameters<typeof registerTool<Input, Failure>>[0]["definition"]) =>
    registerTool({ context, run, definition });
