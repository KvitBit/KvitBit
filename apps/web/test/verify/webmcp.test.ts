import { expect, test } from "bun:test";
import { MCP_RESOURCES } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";
import { demoRoutes } from "../../src/demo";
import { isStatus, match } from "../../src/demo/router";
import { demoId } from "../../src/demo/shell";
import { detectModelContext, type ModelContextTool, type RunTool } from "../../src/webmcp/context";
import { makeToolLockRegistry } from "../../src/webmcp/register";
import { webMcpSubscriptions } from "../../src/webmcp/subscription";
import { mountTools } from "../../src/webmcp/tools";
import {
  anonymous,
  ctxFor,
  DEMO_WORKSPACE,
  DEMO_WORKSPACES,
  signedIn,
  testLocalStore,
} from "../support";

const registry = () => {
  const active = new Map<string, ModelContextTool>();
  const registerTool = (tool: ModelContextTool, { signal }: { signal: AbortSignal }) => {
    if (active.has(tool.name)) throw new DOMException(tool.name, "InvalidStateError");
    active.set(tool.name, tool);
    signal.addEventListener("abort", () => active.delete(tool.name), { once: true });
    return Promise.resolve();
  };
  return { active, registerTool };
};

const publicPage = {
  route: "Landing",
  locale: "cs",
  workspaceId: null,
  workspaceSlug: null,
  canDraft: false,
};
const run: RunTool = (effect, options) =>
  effect.pipe(Effect.provide(testLocalStore()), (program) => Effect.runPromise(program, options));

const ready = async (
  active: ReadonlyMap<string, ModelContextTool>,
  count: number,
  attempts = 100,
): Promise<void> => {
  if (active.size === count) return;
  if (attempts === 0) throw new Error(`Expected ${count} registered tools, found ${active.size}`);
  await Bun.sleep(1);
  return ready(active, count, attempts - 1);
};

test("detects document.modelContext and starts its subscription only on a supported browser", async () => {
  const page = ctxFor({ route: { _tag: "Landing" }, session: anonymous });
  expect(detectModelContext(undefined)).toBeUndefined();
  expect(detectModelContext({})).toBeUndefined();
  expect(detectModelContext({ modelContext: {} })).toBeUndefined();
  expect(
    webMcpSubscriptions({
      browser: { run, navigation: { sequence: () => 0, open: () => undefined } },
      page,
    }),
  ).toEqual([]);
  const context = registry();
  const restore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { modelContext: context },
  });
  try {
    const [subscription] = webMcpSubscriptions({
      browser: { run, navigation: { sequence: () => 0, open: () => undefined } },
      page,
    });
    if (subscription === undefined) throw new Error("Missing WebMCP subscription");
    expect(context.active.size).toBe(0);
    const fiber = subscription.stream.pipe(Stream.runDrain, Effect.runFork);
    try {
      await ready(context.active, 4);
    } finally {
      await fiber.pipe(Fiber.interrupt, Effect.runPromise);
    }
    expect(context.active.size).toBe(0);
  } finally {
    if (restore === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.defineProperty(globalThis, "document", restore);
  }
});

test("changes the tool registration key when the active workspace loses draft eligibility", () => {
  const restore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { modelContext: registry() },
  });
  const browser = { run, navigation: { sequence: () => 0, open: () => undefined } };
  const route = { _tag: "Dashboard", ws: DEMO_WORKSPACE.slug } as const;
  const key = (workspace: typeof DEMO_WORKSPACE) => {
    const session = { ...signedIn, workspaces: [workspace] } as const;
    return webMcpSubscriptions({ browser, page: ctxFor({ route, session }) })[0]?.key;
  };
  try {
    expect(key(DEMO_WORKSPACE)).toBeDefined();
    expect(key({ ...DEMO_WORKSPACE, role: "accountant" })).not.toBe(key(DEMO_WORKSPACE));
    expect(key({ ...DEMO_WORKSPACE, closed: true })).not.toBe(key(DEMO_WORKSPACE));
  } finally {
    if (restore === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.defineProperty(globalThis, "document", restore);
  }
});

test("serializes overlapping mounts and revokes callbacks across locale and workspace changes", async () => {
  const context = registry();
  const locks = makeToolLockRegistry();
  const navigation = { sequence: () => 0, open: () => undefined };
  const first = Effect.runFork(mountTools({ context, run, locks, page: publicPage, navigation }));
  await ready(context.active, 4);
  const previous = context.active.get("kvitbit_get_page_context");
  const second = Effect.runFork(
    mountTools({
      context,
      run,
      locks,
      page: {
        ...publicPage,
        locale: "en",
        workspaceId: DEMO_WORKSPACE.id,
        workspaceSlug: DEMO_WORKSPACE.slug,
        canDraft: false,
      },
      navigation,
    }),
  );
  try {
    await first.pipe(Fiber.interrupt, Effect.runPromise);
    await ready(context.active, 12);
    expect(context.active.has("kvitbit_create_invoice_draft")).toBe(false);
    expect(await context.active.get("kvitbit_get_page_context")?.execute({})).toEqual({
      route: "Landing",
      locale: "en",
    });
    if (previous === undefined) throw new Error("Missing original tool");
    await expect(previous.execute({})).rejects.toBeDefined();
  } finally {
    await first.pipe(Fiber.interrupt, Effect.runPromise);
    await second.pipe(Fiber.interrupt, Effect.runPromise);
  }
  expect(context.active.size).toBe(0);
});

test("separate sessions with independent lock registries mount concurrently without blocking", async () => {
  const contextA = registry();
  const contextB = registry();
  const navigation = { sequence: () => 0, open: () => undefined };
  const first = Effect.runFork(
    mountTools({
      context: contextA,
      run,
      locks: makeToolLockRegistry(),
      page: publicPage,
      navigation,
    }),
  );
  const second = Effect.runFork(
    mountTools({
      context: contextB,
      run,
      locks: makeToolLockRegistry(),
      page: { ...publicPage, locale: "en" },
      navigation,
    }),
  );
  try {
    await ready(contextA.active, 4);
    await ready(contextB.active, 4);
    expect(await contextA.active.get("kvitbit_get_page_context")?.execute({})).toEqual({
      route: "Landing",
      locale: "cs",
    });
    expect(await contextB.active.get("kvitbit_get_page_context")?.execute({})).toEqual({
      route: "Landing",
      locale: "en",
    });
  } finally {
    await first.pipe(Fiber.interrupt, Effect.runPromise);
    await second.pipe(Fiber.interrupt, Effect.runPromise);
  }
});

test("returns direct JSON from public tools and restricts navigation to public pages", async () => {
  const context = registry();
  const navigations: string[] = [];
  const fiber = Effect.runFork(
    mountTools({
      context,
      run,
      page: publicPage,
      navigation: {
        sequence: () => 0,
        open: (path) => {
          navigations.push(path);
        },
      },
    }),
  );
  try {
    await ready(context.active, 4);
    expect(await context.active.get("kvitbit_get_site_info")?.execute({})).toMatchObject({
      name: "Kvitbit",
      documentation: "/developers",
    });
    expect(await context.active.get("kvitbit_list_mcp_capabilities")?.execute({})).toEqual({
      tools: expect.arrayContaining([expect.objectContaining({ name: "templates_set_schedule" })]),
      resources: MCP_RESOURCES,
    });
    const navigate = context.active.get("kvitbit_navigate");
    if (navigate === undefined) throw new Error("Missing navigation tool");
    expect(await navigate.execute({ path: "/docs/mcp" })).toEqual({ path: "/docs/mcp" });
    expect(navigate.inputSchema).toMatchObject({ additionalProperties: false });
    await expect(navigate.execute({ path: "/docs/mcp", tab: "overview" })).rejects.toBeDefined();
    await expect(navigate.execute({ path: "//external.invalid" })).rejects.toBeDefined();
    expect(navigations).toEqual(["/docs/mcp"]);
  } finally {
    await fiber.pipe(Fiber.interrupt, Effect.runPromise);
  }
});

test("calls the typed workspace API and only saves an invoice draft before opening its editor", async () => {
  const context = registry();
  const workspaceId = DEMO_WORKSPACE.id;
  const workspaceSlug = DEMO_WORKSPACE.slug;
  const navigations: string[] = [];
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  // Pages and WebMCP reach the server only through LocalStore (ADR-0014); the double sends over fetch.
  const api = testLocalStore();
  const fetchFixture = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body: unknown = request.method === "POST" ? await request.json() : null;
      calls.push({ method: request.method, path: url.pathname, body });
      const fixture = match(demoRoutes, request.method, url.pathname);
      const result = fixture?.route.respond({
        method: request.method,
        path: url.pathname,
        params: fixture.params,
        query: url.searchParams,
        body,
      });
      if (url.pathname === "/api/v1/me/workspaces") return Response.json(DEMO_WORKSPACES);
      if (url.pathname === "/api/v1/registry/companies/27082440") {
        return Response.json({
          ico: "27082440",
          name: "Example company",
          address: { street: "Example 1", city: "Praha", postalCode: "170 00", country: "CZ" },
          dic: null,
          legalForm: "a.s.",
          registerEntry: null,
          terminatedOn: null,
        });
      }
      return isStatus(result)
        ? Response.json(result.body, { status: result.status })
        : Response.json(result ?? { items: [], nextCursor: null });
    },
    { preconnect: () => undefined },
  );
  const runner: RunTool = (effect, options) =>
    Effect.runPromise(
      effect.pipe(Effect.provide(api), Effect.provideService(FetchHttpClient.Fetch, fetchFixture)),
      options,
    );
  const fiber = Effect.runFork(
    mountTools({
      context,
      run: runner,
      page: { route: "DocumentCreate", locale: "cs", workspaceId, workspaceSlug, canDraft: true },
      navigation: {
        sequence: () => 0,
        open: (path) => {
          navigations.push(path);
        },
      },
    }),
  );
  try {
    await ready(context.active, 13);
    expect(await context.active.get("kvitbit_list_workspaces")?.execute({})).toEqual(
      DEMO_WORKSPACES,
    );
    expect(
      await context.active.get("kvitbit_list_documents")?.execute({ limit: 2 }),
    ).toHaveProperty("items");
    expect(await context.active.get("kvitbit_get_workspace")?.execute({})).toMatchObject({
      slug: workspaceSlug,
    });
    const documentId = demoId(601);
    expect(await context.active.get("kvitbit_get_document")?.execute({ documentId })).toMatchObject(
      {
        id: documentId,
      },
    );
    expect(await context.active.get("kvitbit_list_contacts")?.execute({})).toHaveProperty("items");
    const expenses = context.active.get("kvitbit_list_expenses");
    if (expenses === undefined) throw new Error("Missing expense listing tool");
    expect(expenses.inputSchema).toMatchObject({ additionalProperties: false });
    expect(expenses.inputSchema).not.toHaveProperty("properties.supplier");
    await expect(expenses.execute({ supplier: "example" })).rejects.toBeDefined();
    expect(await expenses.execute({})).toHaveProperty("items");
    expect(
      await context.active.get("kvitbit_lookup_ares")?.execute({ ico: "27082440" }),
    ).toMatchObject({
      ico: "27082440",
    });
    expect(
      await context.active.get("kvitbit_get_report")?.execute({
        report: "expenses",
        from: "2026-01-01",
        to: "2026-12-31",
      }),
    ).toMatchObject({ report: "expenses" });
    const create = context.active.get("kvitbit_create_invoice_draft");
    if (create === undefined) throw new Error("Missing invoice draft tool");
    expect(create.inputSchema).toMatchObject({ additionalProperties: false });
    expect(create.annotations).toMatchObject({ readOnlyHint: false, consequentialHint: true });
    const args = {
      contact: demoId(201),
      lines: [{ description: "Design", quantity: "1", unitPrice: "42" }],
    };
    await expect(create.execute({ ...args, kind: "proforma" })).rejects.toBeDefined();
    expect(await create.execute(args)).toMatchObject({
      status: "draft",
      kind: "invoice",
      number: null,
    });
    expect(Arr.filter(calls, ({ method }) => method === "POST")).toEqual([
      {
        method: "POST",
        path: `/api/v1/workspaces/${workspaceId}/documents`,
        body: { ...args, kind: "invoice" },
      },
    ]);
    expect(navigations).toEqual([
      expect.stringMatching(new RegExp(`^/w/${workspaceSlug}/documents/.+/edit$`)),
    ]);
  } finally {
    await fiber.pipe(Fiber.interrupt, Effect.runPromise);
  }
});
