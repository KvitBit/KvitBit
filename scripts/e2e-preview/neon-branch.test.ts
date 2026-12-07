import { expect, test } from "bun:test";
import * as Neon from "@distilled.cloud/neon";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { createBranch, reapBranches } from "./neon-branch";

const settings = ConfigProvider.fromUnknown({
  KVITBIT_PREVIEW_ID: "r1-2",
  PREVIEW_NEON_PARENT_BRANCH_ID: "parent",
});
const credentials = Neon.fromApiKey({ apiKey: Redacted.make("test-key") });

const withNeon = <A, E>(
  effect: Effect.Effect<A, E, Neon.NeonOpContext | FileSystem.FileSystem>,
  fetch: (url: URL, init?: RequestInit) => Response,
) =>
  effect.pipe(
    Effect.provide([
      credentials,
      FetchHttpClient.layer,
      ConfigProvider.layer(settings),
      BunServices.layer,
    ]),
    Effect.provideService(
      FetchHttpClient.Fetch,
      Object.assign(
        (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) =>
          Promise.resolve(fetch(new URL(String(input)), init)),
        { preconnect: globalThis.fetch.preconnect },
      ),
    ),
    Effect.runPromise,
  );

const old = "2001-01-01T00:00:00Z";
const branch = (id: string, name: string) => ({
  id,
  name,
  parent_id: "parent",
  project_id: "project",
  current_state: "ready",
  state_changed_at: old,
  creation_source: "schema-only",
  default: false,
  protected: false,
  cpu_used_sec: 0,
  compute_time_seconds: 0,
  active_time_seconds: 0,
  written_data_bytes: 0,
  data_transfer_bytes: 0,
  created_at: old,
  updated_at: old,
});
const operation = {
  id: "operation",
  project_id: "project",
  action: "create_branch",
  status: "finished",
  failures_count: 0,
  created_at: old,
  updated_at: old,
  total_duration_ms: 10,
};

test("create sends a schema-only request, waits, then fetches both connection URIs", async () => {
  const calls: string[] = [];
  const requests: RequestInit[] = [];
  const resets: string[] = [];
  await withNeon(
    createBranch("project", (url) =>
      Effect.sync(() => {
        resets.push(url);
      }),
    ),
    (url, init) => {
      calls.push(`${init?.method} ${url.pathname}${url.search}`);
      switch (url.pathname) {
        case "/api/v2/projects/project/branches":
          if (init !== undefined) requests.push(init);
          return Response.json({
            branch: branch("preview", "preview-r1-2"),
            endpoints: [],
            operations: [operation],
            roles: [],
            databases: [],
          });
        case "/api/v2/projects/project/operations/operation":
          return Response.json({ operation });
        default:
          return Response.json({
            uri: "postgresql://test@localhost/neondb?sslmode=require&channel_binding=require",
          });
      }
    },
  );
  expect(new Headers(requests[0]?.headers).get("authorization")).toBe("Bearer test-key");
  expect(await new Response(requests[0]?.body).json()).toEqual({
    endpoints: [{ type: "read_write" }],
    branch: { parent_id: "parent", name: "preview-r1-2", init_source: "schema-only" },
  });
  expect(calls.slice(0, 2)).toEqual([
    "POST /api/v2/projects/project/branches",
    "GET /api/v2/projects/project/operations/operation",
  ]);
  const queries = Arr.map(calls.slice(2), (call) => new URLSearchParams(Str.split(call, "?")[1]));
  expect(Arr.map(queries, (query) => query.get("pooled"))).toEqual(["false", "true"]);
  expect(Arr.map(queries, (query) => query.get("branch_id"))).toEqual(["preview", "preview"]);
  expect(resets).toEqual(["postgresql://test@localhost/neondb?sslmode=require"]);
});

test("create stops before a connection lookup or schema reset when the branch ID is missing", async () => {
  const calls: string[] = [];
  const resets: string[] = [];
  await expect(
    withNeon(
      createBranch("project", (url) =>
        Effect.sync(() => {
          resets.push(url);
        }),
      ),
      (url, init) => {
        calls.push(`${init?.method} ${url.pathname}`);
        return Response.json({
          branch: { ...branch("unused", "preview-r1-2"), id: undefined },
          endpoints: [],
          operations: [],
          roles: [],
          databases: [],
        });
      },
    ),
  ).rejects.toThrow("Neon create response has no valid branch ID");
  expect(calls).toEqual(["POST /api/v2/projects/project/branches"]);
  expect(resets).toEqual([]);
});

test("create sends a single POST on a transient server error", async () => {
  const calls: string[] = [];
  await expect(
    withNeon(createBranch("project"), (_url, init) => {
      calls.push(init?.method ?? "");
      return Response.json({ message: "Unavailable" }, { status: 503 });
    }),
  ).rejects.toThrow();
  expect(calls).toEqual(["POST"]);
});

test("reap follows pagination and deletes only stale, unprotected preview children", async () => {
  const calls: string[] = [];
  await withNeon(reapBranches("project"), (url, init) => {
    calls.push(`${init?.method} ${url.pathname}${url.search}`);
    if (init?.method === "DELETE") {
      return Response.json({ branch: branch("stale", "preview-r1-2"), operations: [] });
    }
    const next = url.searchParams.get("cursor");
    return Response.json(
      next === null
        ? {
            branches: [
              branch("unrelated", "production"),
              { ...branch("protected", "preview-r3-4"), protected: true },
              { ...branch("foreign", "preview-r4-5"), parent_id: "other" },
            ],
            annotations: {},
            pagination: { next: "next+page" },
          }
        : {
            branches: [branch("stale", "preview-r1-2")],
            annotations: {},
            pagination: { next: null },
          },
    );
  });
  expect(calls).toEqual([
    "GET /api/v2/projects/project/branches",
    "GET /api/v2/projects/project/branches?cursor=next%2Bpage",
    "DELETE /api/v2/projects/project/branches/stale",
  ]);
});
