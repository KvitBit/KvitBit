import { expect, test } from "bun:test";
import { Api } from "@kvitbit/ui-port";
import { Intent, type LocalStoreShape, type OutboxScope } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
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

/** Mounts the workspace tools over a test `LocalStore` and returns the draft tool. */
const draftTool = async (write?: LocalStoreShape["write"]) => {
  const registered = Promise.withResolvers<ModelContextTool>();
  const navigations: Array<string> = [];
  const writes: Array<{ readonly kind: string; readonly input: object }> = [];
  const recorded: LocalStoreShape["write"] | undefined =
    write === undefined
      ? undefined
      : (kind, input) => {
          writes.push({ kind, input });
          return write(kind, input);
        };
  const discards: Array<{ readonly scope: OutboxScope; readonly intentId: string }> = [];
  const discard: LocalStoreShape["discard"] = (scope, intentId) =>
    Effect.sync(() => {
      discards.push({ scope, intentId });
    });
  const layer = testLocalStore(recorded === undefined ? { discard } : { discard, write: recorded });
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
          if (tool.name === "kvitbit_create_invoice_draft") registered.resolve(tool);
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
  const create = await registered.promise;
  const stop = () => fiber.pipe(Fiber.interrupt, Effect.runPromise);
  return { create, navigations, writes, discards, stop };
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
    await expect(tool.create.execute(args)).rejects.toMatchObject({ tag: "Unexpected" });
    expect(tool.writes).toHaveLength(1);
    expect(tool.discards).toEqual([
      { scope: { _tag: "Workspace", workspaceId }, intentId: "intent-1" },
    ]);
    expect(tool.navigations).toEqual([]);
  } finally {
    await tool.stop();
  }
});
