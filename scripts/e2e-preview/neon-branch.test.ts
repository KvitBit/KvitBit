import { describe, expect, test } from "bun:test";
import * as Neon from "@distilled.cloud/neon";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import {
  createBranch,
  deleteBranch,
  PREVIEW_TEMPLATE_BRANCH_NAME,
  PRODUCTION_NEON_PROJECT_ID,
  provisionRuntime,
  reapBranches,
} from "./neon-branch";

const PREVIEW_PROJECT_ID = "royal-term-09141812";
const TEMPLATE_PARENT_ID = "br-wispy-boat-bhesfhg8";
const CHILD_BRANCH_ID = "br-preview-child-1";
const TEMPLATE_PASSWORD = "template-owner-secret";
const ROTATED_PASSWORD = "rotated-child-secret";

const baseSettings = {
  KVITBIT_PREVIEW_ID: "r1-2",
  PREVIEW_NEON_PROJECT_ID: PREVIEW_PROJECT_ID,
  PREVIEW_NEON_PARENT_BRANCH_ID: TEMPLATE_PARENT_ID,
  NEON_BRANCH_ID: CHILD_BRANCH_ID,
} satisfies Record<string, string>;
const credentials = Neon.fromApiKey({ apiKey: Redacted.make("test-key") });

const withNeon = <A, E>(
  effect: Effect.Effect<A, E, Neon.NeonOpContext | FileSystem.FileSystem>,
  fetch: (url: URL, init?: RequestInit) => Response,
  envOverrides: Record<string, string | undefined> = {},
) => {
  const entries = new Map<string, string>(EffectRecord.toEntries(baseSettings));
  for (const [key, value] of EffectRecord.toEntries(envOverrides)) {
    if (value === undefined) {
      entries.delete(key);
    } else {
      entries.set(key, value);
    }
  }
  return effect.pipe(
    Effect.provide([
      credentials,
      FetchHttpClient.layer,
      ConfigProvider.layer(ConfigProvider.fromUnknown(EffectRecord.fromEntries(entries))),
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
};

const readFileUtf8 = (filePath: string) => Bun.file(filePath).text();

const withTempGithubOutput = (run: (outputFile: string) => Promise<void>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const outputFile = yield* fs.makeTempFileScoped({ prefix: "kvitbit-neon-branch-test-" });
    yield* fs.writeFileString(outputFile, "");
    yield* Effect.promise(() => run(outputFile));
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise);

const old = "2001-01-01T00:00:00Z";
const fresh = "2099-01-01T00:00:00Z";

interface BranchFixture {
  readonly id: string;
  readonly name: string;
  readonly parent_id?: string | undefined;
  readonly project_id: string;
  readonly current_state: string;
  readonly state_changed_at: string;
  readonly creation_source: string;
  readonly default: boolean;
  readonly protected: boolean;
  readonly cpu_used_sec: number;
  readonly compute_time_seconds: number;
  readonly active_time_seconds: number;
  readonly written_data_bytes: number;
  readonly data_transfer_bytes: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const makeBranch = (
  id: string,
  name: string,
  overrides: Partial<BranchFixture> = {},
): BranchFixture => ({
  id,
  name,
  parent_id: TEMPLATE_PARENT_ID,
  project_id: PREVIEW_PROJECT_ID,
  current_state: "ready",
  state_changed_at: old,
  creation_source: "branch_create",
  default: false,
  protected: false,
  cpu_used_sec: 0,
  compute_time_seconds: 0,
  active_time_seconds: 0,
  written_data_bytes: 0,
  data_transfer_bytes: 0,
  created_at: old,
  updated_at: old,
  ...overrides,
});

const templateParent = (overrides: Partial<BranchFixture> = {}) =>
  makeBranch(TEMPLATE_PARENT_ID, PREVIEW_TEMPLATE_BRANCH_NAME, {
    parent_id: undefined,
    default: true,
    ...overrides,
  });

const makeOperation = (id: string, action: string, status = "finished") => ({
  id,
  project_id: PREVIEW_PROJECT_ID,
  action,
  status,
  failures_count: 0,
  created_at: old,
  updated_at: old,
  total_duration_ms: 10,
});

const makeRoleReset = (
  branchId: string,
  options: {
    readonly password?: string | undefined;
    readonly operations?: ReadonlyArray<ReturnType<typeof makeOperation>>;
    readonly roleName?: string;
  } = {},
) => {
  const baseRole = {
    branch_id: branchId,
    name: options.roleName ?? "neondb_owner",
    protected: false,
    created_at: old,
    updated_at: old,
  };
  const role =
    options.password === undefined ? baseRole : { ...baseRole, password: options.password };
  return {
    role,
    operations: options.operations ?? [makeOperation("op-reset", "apply_config")],
  };
};

describe("createBranch", () => {
  test("verifies e2e-template parent, forks parent-data, rotates neondb_owner password on new child, awaits ops, then reads URIs", async () => {
    await withTempGithubOutput(async (outputFile) => {
      const calls: string[] = [];
      const createRequests: RequestInit[] = [];
      let passwordResetCompleted = false;

      await withNeon(
        createBranch(PREVIEW_PROJECT_ID),
        (url, init) => {
          const method = init?.method ?? "GET";
          calls.push(`${method} ${url.pathname}${url.search}`);
          switch (url.pathname) {
            case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`:
              return Response.json({ branch: templateParent() });
            case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches`:
              if (init !== undefined) createRequests.push(init);
              return Response.json({
                branch: makeBranch(CHILD_BRANCH_ID, "preview-r1-2"),
                endpoints: [],
                operations: [makeOperation("op-create", "create_branch")],
                roles: [],
                databases: [],
              });
            case `/api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-create`:
              return Response.json({ operation: makeOperation("op-create", "create_branch") });
            case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}/roles/neondb_owner/reset_password`:
              return Response.json(makeRoleReset(CHILD_BRANCH_ID, { password: ROTATED_PASSWORD }));
            case `/api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-reset`:
              passwordResetCompleted = true;
              return Response.json({ operation: makeOperation("op-reset", "apply_config") });
            case `/api/v2/projects/${PREVIEW_PROJECT_ID}/connection_uri`: {
              const pwd = passwordResetCompleted ? ROTATED_PASSWORD : TEMPLATE_PASSWORD;
              const host =
                url.searchParams.get("pooled") === "true"
                  ? "ep-preview-pooler.example.neon.tech"
                  : "ep-preview.example.neon.tech";
              return Response.json({
                uri: `postgresql://neondb_owner:${pwd}@${host}/neondb?sslmode=require&channel_binding=require`,
              });
            }
            default:
              return Response.json({ message: `Unexpected path ${url.pathname}` }, { status: 404 });
          }
        },
        { GITHUB_OUTPUT: outputFile },
      );

      expect(new Headers(createRequests[0]?.headers).get("authorization")).toBe("Bearer test-key");
      expect(await new Response(createRequests[0]?.body).json()).toEqual({
        endpoints: [{ type: "read_write" }],
        branch: {
          parent_id: TEMPLATE_PARENT_ID,
          name: "preview-r1-2",
          init_source: "parent-data",
        },
      });
      expect(calls.slice(0, 5)).toEqual([
        `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
        `POST /api/v2/projects/${PREVIEW_PROJECT_ID}/branches`,
        `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-create`,
        `POST /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}/roles/neondb_owner/reset_password`,
        `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-reset`,
      ]);
      const uriCalls = calls.slice(5);
      expect(uriCalls).toHaveLength(2);
      const queries = Arr.map(uriCalls, (call) => new URLSearchParams(Str.split(call, "?")[1]));
      expect(Arr.map(queries, (query) => query.get("pooled"))).toEqual(["false", "true"]);
      expect(Arr.map(queries, (query) => query.get("branch_id"))).toEqual([
        CHILD_BRANCH_ID,
        CHILD_BRANCH_ID,
      ]);

      const output = await readFileUtf8(outputFile);
      expect(output).toBe(
        Arr.join(
          [
            `branch_id=${CHILD_BRANCH_ID}`,
            `database_url=postgresql://neondb_owner:${ROTATED_PASSWORD}@ep-preview-pooler.example.neon.tech/neondb?sslmode=require`,
            `database_direct_url=postgresql://neondb_owner:${ROTATED_PASSWORD}@ep-preview.example.neon.tech/neondb?sslmode=require`,
            "",
          ],
          "\n",
        ),
      );
      expect(output).not.toContain(TEMPLATE_PASSWORD);
    });
  });

  test("fails closed on production project ID hidden-hall-00717862 with zero HTTP calls", async () => {
    const calls: string[] = [];
    await Promise.all(
      Arr.map([PRODUCTION_NEON_PROJECT_ID, ` ${PRODUCTION_NEON_PROJECT_ID} `], (candidate) =>
        expect(
          withNeon(createBranch(candidate), (url, init) => {
            calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
            return Response.json({});
          }),
        ).rejects.toThrow("hidden-hall-00717862"),
      ),
    );
    expect(calls).toEqual([]);
  });

  test("fails closed on blank project, missing parent branch ID, or non-preview ID with zero HTTP calls", async () => {
    const calls: string[] = [];
    const fetch = (url: URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      return Response.json({});
    };

    await expect(withNeon(createBranch("   "), fetch)).rejects.toThrow("PREVIEW_NEON_PROJECT_ID");
    await expect(
      withNeon(createBranch(PREVIEW_PROJECT_ID), fetch, {
        PREVIEW_NEON_PARENT_BRANCH_ID: undefined,
      }),
    ).rejects.toThrow();
    await expect(
      withNeon(createBranch(PREVIEW_PROJECT_ID), fetch, {
        PREVIEW_NEON_PARENT_BRANCH_ID: "  ",
      }),
    ).rejects.toThrow("PREVIEW_NEON_PARENT_BRANCH_ID");
    await expect(
      withNeon(createBranch(PREVIEW_PROJECT_ID), fetch, {
        KVITBIT_PREVIEW_ID: "not-valid",
      }),
    ).rejects.toThrow("KVITBIT_PREVIEW_ID");
    expect(calls).toEqual([]);
  });

  test("fails closed when parent branch is not named e2e-template or belongs to another project", async () => {
    const calls: string[] = [];
    await expect(
      withNeon(createBranch(PREVIEW_PROJECT_ID), (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        return Response.json({ branch: templateParent({ name: "main" }) });
      }),
    ).rejects.toThrow("must be named e2e-template");
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
    ]);

    calls.length = 0;
    await expect(
      withNeon(createBranch(PREVIEW_PROJECT_ID), (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        return Response.json({
          branch: templateParent({ project_id: PRODUCTION_NEON_PROJECT_ID }),
        });
      }),
    ).rejects.toThrow("does not belong to configured preview project");
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
    ]);
  });

  test("stops before password reset or connection lookup when the created branch ID is missing", async () => {
    const calls: string[] = [];
    await expect(
      withNeon(createBranch(PREVIEW_PROJECT_ID), (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        if (init?.method === "POST") {
          return Response.json({
            branch: { ...makeBranch("unused", "preview-r1-2"), id: undefined },
            endpoints: [],
            operations: [],
            roles: [],
            databases: [],
          });
        }
        return Response.json({ branch: templateParent() });
      }),
    ).rejects.toThrow("Neon create response has no valid branch ID");
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
      `POST /api/v2/projects/${PREVIEW_PROJECT_ID}/branches`,
    ]);
  });

  test("refuses to rotate password when create returns the template parent or an unverified branch", async () => {
    await withTempGithubOutput(async (outputFile) => {
      const calls: string[] = [];
      await expect(
        withNeon(
          createBranch(PREVIEW_PROJECT_ID),
          (url, init) => {
            calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
            if (init?.method === "POST") {
              return Response.json({
                branch: templateParent(),
                endpoints: [],
                operations: [],
                roles: [],
                databases: [],
              });
            }
            return Response.json({ branch: templateParent() });
          },
          { GITHUB_OUTPUT: outputFile },
        ),
      ).rejects.toThrow("unexpected branch");
      expect(calls).toEqual([
        `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
        `POST /api/v2/projects/${PREVIEW_PROJECT_ID}/branches`,
      ]);
      expect(await readFileUtf8(outputFile)).toBe("");
    });
  });

  test("sends a single POST on a transient branch-create server error", async () => {
    const calls: string[] = [];
    await expect(
      withNeon(createBranch(PREVIEW_PROJECT_ID), (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        if (init?.method === "POST") {
          return Response.json({ message: "Unavailable" }, { status: 503 });
        }
        return Response.json({ branch: templateParent() });
      }),
    ).rejects.toThrow();
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
      `POST /api/v2/projects/${PREVIEW_PROJECT_ID}/branches`,
    ]);
  });

  test("fails closed before connection_uri if password reset fails or returns malformed role metadata", async () => {
    const scenarios = [
      {
        label: "operation failed",
        resetResponse: () =>
          Response.json(
            makeRoleReset(CHILD_BRANCH_ID, {
              password: ROTATED_PASSWORD,
              operations: [makeOperation("op-reset", "apply_config")],
            }),
          ),
        opResetStatus: "failed",
        expectedError: "ended with failed",
        expectOpPoll: true,
      },
      {
        label: "missing password",
        resetResponse: () =>
          Response.json(makeRoleReset(CHILD_BRANCH_ID, { password: undefined, operations: [] })),
        opResetStatus: "finished",
        expectedError: "did not include a new password",
        expectOpPoll: false,
      },
      {
        label: "mismatched role branch",
        resetResponse: () =>
          Response.json(
            makeRoleReset(TEMPLATE_PARENT_ID, { password: ROTATED_PASSWORD, operations: [] }),
          ),
        opResetStatus: "finished",
        expectedError: "unexpected role",
        expectOpPoll: false,
      },
      {
        label: "transient 503",
        resetResponse: () => Response.json({ message: "Unavailable" }, { status: 503 }),
        opResetStatus: "finished",
        expectedError: "",
        expectOpPoll: false,
      },
    ];

    await Promise.all(
      Arr.map(scenarios, (scenario) =>
        withTempGithubOutput(async (outputFile) => {
          const calls: string[] = [];
          await expect(
            withNeon(
              createBranch(PREVIEW_PROJECT_ID),
              (url, init) => {
                calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
                switch (url.pathname) {
                  case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`:
                    return Response.json({ branch: templateParent() });
                  case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches`:
                    return Response.json({
                      branch: makeBranch(CHILD_BRANCH_ID, "preview-r1-2"),
                      endpoints: [],
                      operations: [makeOperation("op-create", "create_branch")],
                      roles: [],
                      databases: [],
                    });
                  case `/api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-create`:
                    return Response.json({
                      operation: makeOperation("op-create", "create_branch"),
                    });
                  case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}/roles/neondb_owner/reset_password`:
                    return scenario.resetResponse();
                  case `/api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-reset`:
                    return Response.json({
                      operation: makeOperation("op-reset", "apply_config", scenario.opResetStatus),
                    });
                  default:
                    return Response.json({ message: "should not be called" }, { status: 500 });
                }
              },
              { GITHUB_OUTPUT: outputFile },
            ),
          ).rejects.toThrow(scenario.expectedError);

          const expectedCalls = [
            `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
            `POST /api/v2/projects/${PREVIEW_PROJECT_ID}/branches`,
            `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-create`,
            `POST /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}/roles/neondb_owner/reset_password`,
            ...(scenario.expectOpPoll
              ? [`GET /api/v2/projects/${PREVIEW_PROJECT_ID}/operations/op-reset`]
              : []),
          ];
          expect(calls).toEqual(expectedCalls);
          expect(await readFileUtf8(outputFile)).toBe(`branch_id=${CHILD_BRANCH_ID}\n`);
        }),
      ),
    );
  });

  test("fails closed if connection_uri still carries the inherited template password instead of the rotated password", async () => {
    await withTempGithubOutput(async (outputFile) => {
      let caughtMessage = "";
      try {
        await withNeon(
          createBranch(PREVIEW_PROJECT_ID),
          (url) => {
            switch (url.pathname) {
              case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`:
                return Response.json({ branch: templateParent() });
              case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches`:
                return Response.json({
                  branch: makeBranch(CHILD_BRANCH_ID, "preview-r1-2"),
                  endpoints: [],
                  operations: [],
                  roles: [],
                  databases: [],
                });
              case `/api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}/roles/neondb_owner/reset_password`:
                return Response.json(
                  makeRoleReset(CHILD_BRANCH_ID, { password: ROTATED_PASSWORD, operations: [] }),
                );
              case `/api/v2/projects/${PREVIEW_PROJECT_ID}/connection_uri`:
                return Response.json({
                  uri: `postgresql://neondb_owner:${TEMPLATE_PASSWORD}@ep-preview.example.neon.tech/neondb?sslmode=require`,
                });
              default:
                return Response.json({}, { status: 404 });
            }
          },
          { GITHUB_OUTPUT: outputFile },
        );
      } catch (error) {
        caughtMessage = String(error);
      }

      expect(caughtMessage).toContain("does not match rotated child role password");
      expect(caughtMessage).not.toContain(TEMPLATE_PASSWORD);
      expect(caughtMessage).not.toContain(ROTATED_PASSWORD);
      expect(await readFileUtf8(outputFile)).toBe(`branch_id=${CHILD_BRANCH_ID}\n`);
    });
  });
});

describe("deleteBranch", () => {
  test("verifies e2e-template parent and disposable preview child before deleting", async () => {
    const calls: string[] = [];
    await withNeon(deleteBranch(PREVIEW_PROJECT_ID), (url, init) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}`);
      if (Str.endsWith(`/${TEMPLATE_PARENT_ID}`)(url.pathname)) {
        return Response.json({ branch: templateParent() });
      }
      if (method === "DELETE") {
        return Response.json({
          branch: makeBranch(CHILD_BRANCH_ID, "preview-r1-2"),
          operations: [],
        });
      }
      return Response.json({ branch: makeBranch(CHILD_BRANCH_ID, "preview-r1-2") });
    });

    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}`,
      `DELETE /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}`,
    ]);
  });

  test("fails closed on production project ID, missing parent ID, or deleting the template parent itself", async () => {
    const calls: string[] = [];
    const fetch = (url: URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      return Response.json({});
    };

    await expect(withNeon(deleteBranch(PRODUCTION_NEON_PROJECT_ID), fetch)).rejects.toThrow(
      "hidden-hall-00717862",
    );
    await expect(
      withNeon(deleteBranch(PREVIEW_PROJECT_ID), fetch, {
        PREVIEW_NEON_PARENT_BRANCH_ID: undefined,
      }),
    ).rejects.toThrow();
    await expect(
      withNeon(deleteBranch(PREVIEW_PROJECT_ID), fetch, {
        NEON_BRANCH_ID: TEMPLATE_PARENT_ID,
      }),
    ).rejects.toThrow("Refusing to delete preview template parent branch");
    expect(calls).toEqual([]);
  });

  test("refuses to delete when parent is not e2e-template or target is not a disposable preview child", async () => {
    const calls: string[] = [];
    await expect(
      withNeon(deleteBranch(PREVIEW_PROJECT_ID), (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        return Response.json({ branch: templateParent({ name: "main" }) });
      }),
    ).rejects.toThrow("must be named e2e-template");
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
    ]);

    const unsafeTargets = [
      makeBranch(CHILD_BRANCH_ID, "preview-r1-2", { protected: true }),
      makeBranch(CHILD_BRANCH_ID, "preview-r1-2", { default: true }),
      makeBranch(CHILD_BRANCH_ID, "preview-r1-2", { parent_id: "br-other-parent" }),
      makeBranch(CHILD_BRANCH_ID, "main"),
      makeBranch(CHILD_BRANCH_ID, PREVIEW_TEMPLATE_BRANCH_NAME),
    ];

    await Promise.all(
      Arr.map(unsafeTargets, async (unsafe) => {
        const targetCalls: string[] = [];
        await expect(
          withNeon(deleteBranch(PREVIEW_PROJECT_ID), (url, init) => {
            targetCalls.push(`${init?.method ?? "GET"} ${url.pathname}`);
            if (Str.endsWith(`/${TEMPLATE_PARENT_ID}`)(url.pathname)) {
              return Response.json({ branch: templateParent() });
            }
            return Response.json({ branch: unsafe });
          }),
        ).rejects.toThrow("Refusing to delete branch");
        expect(targetCalls).toEqual([
          `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
          `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${CHILD_BRANCH_ID}`,
        ]);
      }),
    );
  });
});

describe("reapBranches", () => {
  test("verifies e2e-template parent, follows pagination, and deletes only stale unprotected preview children", async () => {
    const calls: string[] = [];
    await withNeon(reapBranches(PREVIEW_PROJECT_ID), (url, init) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}${url.search}`);
      if (Str.endsWith(`/${TEMPLATE_PARENT_ID}`)(url.pathname)) {
        return Response.json({ branch: templateParent() });
      }
      if (method === "DELETE") {
        return Response.json({ branch: makeBranch("stale", "preview-r1-2"), operations: [] });
      }
      const next = url.searchParams.get("cursor");
      return Response.json(
        next === null
          ? {
              branches: [
                templateParent({ default: false, created_at: old }),
                makeBranch("unrelated", "production"),
                makeBranch("protected", "preview-r3-4", { protected: true }),
                makeBranch("foreign", "preview-r4-5", { parent_id: "br-other" }),
                makeBranch("fresh-child", "preview-r5-6", { created_at: fresh }),
              ],
              annotations: {},
              pagination: { next: "next+page" },
            }
          : {
              branches: [makeBranch("stale", "preview-r1-2")],
              annotations: {},
              pagination: { next: null },
            },
      );
    });
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches`,
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches?cursor=next%2Bpage`,
      `DELETE /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/stale`,
    ]);
  });

  test("fails closed on production project ID, missing parent config, non-e2e-template parent, or repeated cursor", async () => {
    const calls: string[] = [];
    const fetch = (url: URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      return Response.json({});
    };

    await expect(withNeon(reapBranches(PRODUCTION_NEON_PROJECT_ID), fetch)).rejects.toThrow(
      "hidden-hall-00717862",
    );
    await expect(
      withNeon(reapBranches(PREVIEW_PROJECT_ID), fetch, {
        PREVIEW_NEON_PARENT_BRANCH_ID: undefined,
      }),
    ).rejects.toThrow();
    await expect(
      withNeon(reapBranches(PREVIEW_PROJECT_ID), fetch, { MAX_AGE_MINUTES: "-1" }),
    ).rejects.toThrow("MAX_AGE_MINUTES");
    expect(calls).toEqual([]);

    await expect(
      withNeon(reapBranches(PREVIEW_PROJECT_ID), (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        return Response.json({ branch: templateParent({ name: "main" }) });
      }),
    ).rejects.toThrow("must be named e2e-template");
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
    ]);

    calls.length = 0;
    await expect(
      withNeon(reapBranches(PREVIEW_PROJECT_ID), (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
        if (Str.endsWith(`/${TEMPLATE_PARENT_ID}`)(url.pathname)) {
          return Response.json({ branch: templateParent() });
        }
        return Response.json({
          branches: [makeBranch("stale", "preview-r1-2")],
          annotations: {},
          pagination: { next: "loop-cursor" },
        });
      }),
    ).rejects.toThrow("repeated the branch pagination cursor");
    expect(calls).toEqual([
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches/${TEMPLATE_PARENT_ID}`,
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches`,
      `GET /api/v2/projects/${PREVIEW_PROJECT_ID}/branches?cursor=loop-cursor`,
    ]);
  });
});

describe("provisionRuntime", () => {
  test("fails closed on production project ID, missing parent ID, or non-GitHub-Actions environment", async () => {
    const runWithEnv = (overrides: Record<string, string | undefined>) =>
      withNeon(provisionRuntime(), () => Response.json({}), overrides);

    await expect(
      runWithEnv({
        PREVIEW_NEON_PROJECT_ID: PRODUCTION_NEON_PROJECT_ID,
        GITHUB_ACTIONS: "true",
      }),
    ).rejects.toThrow("hidden-hall-00717862");

    await expect(
      runWithEnv({
        PREVIEW_NEON_PARENT_BRANCH_ID: undefined,
        GITHUB_ACTIONS: "true",
      }),
    ).rejects.toThrow();

    await expect(
      runWithEnv({
        GITHUB_ACTIONS: "false",
      }),
    ).rejects.toThrow("requires GitHub Actions");
  });
});

describe("CLI entry", () => {
  test("fails closed for every subcommand when PREVIEW_NEON_PROJECT_ID targets production", async () => {
    const script = new URL("./neon-branch.ts", import.meta.url).pathname;
    await Promise.all(
      Arr.map(["create", "delete", "reap", "runtime"], async (command) => {
        const child = Bun.spawn([process.execPath, script, command], {
          env: {
            PREVIEW_NEON_PROJECT_ID: PRODUCTION_NEON_PROJECT_ID,
            PREVIEW_NEON_PARENT_BRANCH_ID: TEMPLATE_PARENT_ID,
            NEON_PREVIEW_API_KEY: "test-key",
            KVITBIT_PREVIEW_ID: "r1-2",
            NEON_BRANCH_ID: CHILD_BRANCH_ID,
            GITHUB_ACTIONS: "true",
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exitCode, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect(exitCode).not.toBe(0);
        expect(`${stdout}${stderr}`).toContain(PRODUCTION_NEON_PROJECT_ID);
      }),
    );
  });
});
