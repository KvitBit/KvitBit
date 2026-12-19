import { expect, test } from "bun:test";
import { Api } from "@kvitbit/ui-port";
import {
  type CachedCollection,
  Intent,
  type ListRequest,
  LocalStore,
  type LocalStoreService,
  type OutboxScope,
  type ReadSource,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { demoRoutes } from "../../src/demo";
import { isStatus, match } from "../../src/demo/router";
import { demoId } from "../../src/demo/shell";
import type { ModelContextTool, RunTool } from "../../src/webmcp/context";
import { mountTools } from "../../src/webmcp/tools";
import { mockWire } from "../public/wire";
import { DEMO_WORKSPACE } from "../support";
import { testLocalStore } from "../support/local-store";

const workspaceId = DEMO_WORKSPACE.id;
const workspaceSlug = DEMO_WORKSPACE.slug;
const args = {
  contact: demoId(201),
  lines: [{ description: "Design", quantity: "1", unitPrice: "42" }],
};

const queuedIntent = Effect.runSync(
  Schema.decodeEffect(Intent)({
    id: "intent-1",
    kind: "documents.createDraft",
    scope: { _tag: "Workspace", userId: "user-1", workspaceId },
    aggregate: "document:new:intent-1",
    target: null,
    requestKey: "key-1",
    expectedRevision: null,
    payload: { ...args, kind: "invoice" },
    attempts: 0,
    firstSentAt: null,
    createdAt: 0,
    seq: 0,
    state: { _tag: "Queued" },
  }),
);

const awaited = ["kvitbit_create_invoice_draft", "kvitbit_list_documents"];

/** Mounts the workspace tools over a test `LocalStore` and returns the draft tool. */
const draftTool = async (write?: LocalStoreService["write"], listSource: ReadSource = "server") => {
  const active = new Map<string, ModelContextTool>();
  const registered = Promise.withResolvers<void>();
  const navigations: Array<string> = [];
  const writes: Array<{ readonly kind: string; readonly input: object }> = [];
  const recorded: LocalStoreService["write"] | undefined =
    write === undefined
      ? undefined
      : (kind, input) => {
          writes.push({ kind, input });
          return write(kind, input);
        };
  const discards: Array<{ readonly scope: OutboxScope; readonly intentId: string }> = [];
  const discard: LocalStoreService["discard"] = (scope, intentId) =>
    Effect.sync(() => {
      discards.push({ scope, intentId });
    });
  // Re-labels each list answer's source, as the store does when it answers from its cache.
  const layer = LocalStore.pipe(
    Effect.map((base) => ({
      ...base,
      list: <C extends CachedCollection>(request: ListRequest<C>) =>
        Effect.map(base.list(request), (listed) => ({ ...listed, source: listSource })),
    })),
    Layer.effect(LocalStore),
    Layer.provide(
      testLocalStore(recorded === undefined ? { discard } : { discard, write: recorded }),
    ),
  );
  const run: RunTool = (effect, options) =>
    Effect.runPromise(
      effect.pipe(
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
      ),
      options,
    );
  const fiber = Effect.runFork(
    mountTools({
      context: {
        registerTool: (tool) => {
          active.set(tool.name, tool);
          if (Arr.every(awaited, (name) => active.has(name))) registered.resolve();
          return Promise.resolve();
        },
      },
      run,
      page: { route: "DocumentCreate", locale: "cs", workspaceId, workspaceSlug, canDraft: true },
      navigation: {
        sequence: () => 0,
        open: (path) => {
          navigations.push(path);
        },
      },
    }),
  );
  await registered.promise;
  const create = active.get("kvitbit_create_invoice_draft");
  if (create === undefined) throw new Error("Missing invoice draft tool");
  const stop = () => fiber.pipe(Fiber.interrupt, Effect.runPromise);
  return { create, active, navigations, writes, discards, stop };
};

test("a confirmed draft returns the saved document and opens its editor", async () => {
  const posts: Array<{ path: string; body: unknown }> = [];
  const fetch = mockWire(async (request) => {
    const url = new URL(request.url);
    const body: unknown = request.method === "POST" ? await request.json() : null;
    if (request.method === "POST") posts.push({ path: url.pathname, body });
    const fixture = match(demoRoutes, request.method, url.pathname);
    const result = fixture?.route.respond({
      method: request.method,
      path: url.pathname,
      params: fixture.params,
      query: url.searchParams,
      body,
    });
    return isStatus(result)
      ? Response.json(result.body, { status: result.status })
      : Response.json(result ?? null);
  });
  const tool = await draftTool();
  try {
    expect(await tool.create.execute(args)).toMatchObject({
      status: "draft",
      kind: "invoice",
      number: null,
    });
    expect(posts).toEqual([
      {
        path: `/api/v1/workspaces/${workspaceId}/documents`,
        body: { ...args, kind: "invoice" },
      },
    ]);
    expect(tool.navigations).toEqual([
      expect.stringMatching(new RegExp(`^/w/${workspaceSlug}/documents/.+/edit$`)),
    ]);
  } finally {
    await tool.stop();
    fetch.mockRestore();
  }
});

test("an offline draft is queued: the result names the intent and no editor opens", async () => {
  const tool = await draftTool(() =>
    Effect.succeed({ _tag: "Queued" as const, intent: queuedIntent }),
  );
  try {
    expect(await tool.create.execute(args)).toEqual({
      queued: true,
      intentId: "intent-1",
      kind: "invoice",
      editorOpened: false,
    });
    expect(tool.writes).toMatchObject([
      {
        kind: "documents.createDraft",
        input: { workspaceId, payload: { contact: args.contact, kind: "invoice" } },
      },
    ]);
    expect(tool.navigations).toEqual([]);
  } finally {
    await tool.stop();
  }
});

test("the agent's idempotency key becomes the intent's request key", async () => {
  const tool = await draftTool(() =>
    Effect.succeed({ _tag: "Queued" as const, intent: queuedIntent }),
  );
  const idempotencyKey = "agent-retry-key-0001";
  try {
    await tool.create.execute({ ...args, idempotencyKey });
    expect(tool.writes).toMatchObject([
      { kind: "documents.createDraft", input: { workspaceId, requestKey: idempotencyKey } },
    ]);
  } finally {
    await tool.stop();
  }
});

test("a rejected draft fails the tool call, leaves no intent behind and opens nothing", async () => {
  const tool = await draftTool(() =>
    Effect.succeed({
      _tag: "Rejected" as const,
      intent: queuedIntent,
      error: Api.UiError.unexpected(422),
    }),
  );
  try {
    await expect(tool.create.execute(args)).rejects.toMatchObject({
      _tag: "Unexpected",
      status: 422,
    });
    expect(tool.writes).toHaveLength(1);
    expect(tool.discards).toEqual([
      { scope: { _tag: "Workspace", workspaceId }, intentId: "intent-1" },
    ]);
    expect(tool.navigations).toEqual([]);
  } finally {
    await tool.stop();
  }
});

test("a list served from the offline cache is flagged; a server answer is returned as is", async () => {
  const page = { items: [], nextCursor: null };
  const fetch = mockWire(() => Response.json(page));
  try {
    const cached = await draftTool(undefined, "cache");
    try {
      expect(await cached.active.get("kvitbit_list_documents")?.execute({})).toEqual({
        servedFrom: "offline-cache",
        data: page,
      });
    } finally {
      await cached.stop();
    }
    const fresh = await draftTool();
    try {
      expect(await fresh.active.get("kvitbit_list_documents")?.execute({})).toEqual(page);
    } finally {
      await fresh.stop();
    }
  } finally {
    fetch.mockRestore();
  }
});
