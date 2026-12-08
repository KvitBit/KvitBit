import { expect, test } from "bun:test";
import {
  DEVELOPER_DOCS,
  toolJsonSchema,
  WEBMCP_SITE_PAGES,
  WEBMCP_TOOLS,
  type WebMcpVisibility,
  webMcpTools,
} from "@kvitbit/api-contract";
import { Api } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { href, routeFromPath } from "../../src/app/routing";
import type { ModelContextTool, RunTool } from "../../src/webmcp/context";
import { mountTools } from "../../src/webmcp/tools";
import { DEMO_WORKSPACE } from "../support";

// Only kvitbit_navigate runs here, and it makes no request.
const run: RunTool = (effect, options) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Api.layerFetch({
          baseUrl: "http://test.invalid",
          credentials: Api.sessionCookie,
          acceptLanguage: () => "en",
        }),
      ),
    ),
    options,
  );

const mounted = async (workspace: boolean) => {
  const active = new Map<string, ModelContextTool>();
  const navigations: string[] = [];
  const fiber = Effect.runFork(
    mountTools({
      context: {
        registerTool: (tool, { signal }) => {
          active.set(tool.name, tool);
          signal.addEventListener("abort", () => active.delete(tool.name), { once: true });
          return Promise.resolve();
        },
      },
      run,
      page: {
        route: "Landing",
        locale: "en",
        workspaceId: workspace ? DEMO_WORKSPACE.id : null,
        workspaceSlug: workspace ? DEMO_WORKSPACE.slug : null,
        canDraft: workspace,
      },
      navigation: { sequence: () => 0, open: (path) => navigations.push(path) },
    }),
  );
  await ready(active, workspace ? webMcpTools.length : names("public").length);
  const stop = () => fiber.pipe(Fiber.interrupt, Effect.runPromise);
  return { active, navigations, stop };
};

const ready = async (active: ReadonlyMap<string, unknown>, count: number, attempts = 100) => {
  if (active.size >= count || attempts === 0) return;
  await Bun.sleep(1);
  await ready(active, count, attempts - 1);
};

const sorted = (values: Iterable<string>): Array<string> => Arr.sort(values, Order.String);

const names = (visibility: WebMcpVisibility) =>
  Arr.map(
    Arr.filter(webMcpTools, (tool) => tool.visibility === visibility),
    (tool) => tool.name,
  );

const propertyNames = (schema: object | undefined) => {
  const properties = Predicate.isObject(schema) ? Reflect.get(schema, "properties") : undefined;
  return Predicate.isObject(properties) ? Record.keys(properties) : [];
};

test("descriptor keys match their tool names", () => {
  expect<ReadonlyArray<string>>(Record.keys(WEBMCP_TOOLS)).toEqual(
    Arr.map(webMcpTools, (tool) => tool.name),
  );
});

test("signed-out pages register exactly the public descriptors", async () => {
  const { active, stop } = await mounted(false);
  try {
    expect(sorted(active.keys())).toEqual(sorted(names("public")));
  } finally {
    await stop();
  }
});

test("workspace pages register every descriptor with its contract name, text, hint and input", async () => {
  const { active, stop } = await mounted(true);
  try {
    expect(sorted(active.keys())).toEqual(sorted(Arr.map(webMcpTools, (tool) => tool.name)));
    const registered = Arr.map(webMcpTools, ({ name }) => {
      const tool = active.get(name);
      return {
        name: tool?.name,
        title: tool?.title,
        description: tool?.description,
        readOnly: tool?.annotations?.readOnlyHint,
        untrusted: tool?.annotations?.untrustedContentHint,
      };
    });
    expect(registered).toEqual(
      Arr.map(webMcpTools, ({ name, title, description, readOnly, visibility }) => ({
        name,
        title,
        description,
        readOnly,
        // Workspace results hold text other people wrote; the guide promises this hint.
        untrusted: visibility === "workspace" ? true : undefined,
      })),
    );
    const typed = Arr.filter(webMcpTools, (tool) => tool.input !== undefined);
    expect(Arr.map(typed, (tool) => propertyNames(active.get(tool.name)?.inputSchema))).toEqual(
      Arr.map(typed, (tool) =>
        tool.input === undefined ? [] : tool.input.pipe(toolJsonSchema, propertyNames),
      ),
    );
  } finally {
    await stop();
  }
});

test("kvitbit_navigate opens every developer doc and site page, and nothing else", async () => {
  const { active, navigations, stop } = await mounted(false);
  try {
    const navigate = active.get(WEBMCP_TOOLS.kvitbit_navigate.name);
    if (navigate === undefined) throw new Error("Missing navigation tool");
    const paths = [
      ...Arr.map(DEVELOPER_DOCS, (page) => page.path),
      ...Arr.map(WEBMCP_SITE_PAGES, (page) => page.path),
    ];
    await Promise.all(Arr.map(paths, (path) => navigate.execute({ path })));
    expect(sorted(navigations)).toEqual(sorted(paths));
    expect(propertyNames(navigate.inputSchema)).toEqual(["path"]);
    const properties = Reflect.get(navigate.inputSchema ?? {}, "properties");
    expect(sorted(Reflect.get(Reflect.get(properties, "path"), "enum"))).toEqual(sorted(paths));
    await expect(navigate.execute({ path: "/cli" })).rejects.toBeDefined();
  } finally {
    await stop();
  }
});

test("every kvitbit_navigate target is a real web route", () => {
  for (const path of [
    ...Arr.map(WEBMCP_SITE_PAGES, (page) => page.path),
    ...Arr.map(DEVELOPER_DOCS, (page) => page.path),
  ]) {
    const route = routeFromPath(path);
    expect({ path, route: route._tag }).not.toEqual({ path, route: "Error" });
    expect(href(route)).toBe(path);
  }
});
