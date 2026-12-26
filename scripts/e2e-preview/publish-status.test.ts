import { afterAll, beforeEach, describe, expect, test } from "bun:test";

const script = new URL(
  "../../.github/actions/kvitbit-e2e-flows/publish-status.mjs",
  import.meta.url,
).pathname;
const node = Bun.which("node") ?? "node";
const sha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const newerSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

let pull: unknown;
let posted: unknown[] = [];
const server = Bun.serve({
  port: 0,
  fetch: async (request) => {
    if (request.method === "POST") {
      posted.push(await request.json());
      return Response.json({});
    }
    return new URL(request.url).pathname === "/repos/acme/app/pulls/7"
      ? Response.json(pull)
      : Response.json({ statuses: [] });
  },
});
afterAll(() => server.stop(true));
beforeEach(() => {
  posted = [];
});

const run = async (command: string) => {
  const child = Bun.spawn([node, script, command], {
    env: {
      GITHUB_API_URL: server.url.origin,
      GITHUB_REPOSITORY: "acme/app",
      GH_TOKEN: "test",
      PR_NUMBER: "7",
      TARGET_SHA: sha,
      RAN_FLOWS: "expenses",
      E2E_OUTCOME: "",
    },
    stdout: "pipe",
  });
  return { output: await new Response(child.stdout).text(), code: await child.exited };
};

describe("preview E2E check when a queued run gets its turn", () => {
  test("continues for the current head of an open PR", async () => {
    pull = { state: "open", head: { sha } };
    expect((await run("check-current")).code).toBe(0);
  });

  test("stops for a replaced head, which then reads as superseded", async () => {
    pull = { state: "open", head: { sha: newerSha } };
    const check = await run("check-current");
    expect(check.code).toBe(1);
    expect(check.output).toContain("moved past aaaaaaa");
    expect(posted).toEqual([]);

    expect((await run("publish-result")).code).toBe(0);
    expect(posted).toMatchObject([
      { state: "error", context: "Kvitbit E2E", description: expect.stringContaining("uperseded") },
    ]);
  });

  test("stops for a closed PR", async () => {
    pull = { state: "closed", head: { sha } };
    const check = await run("check-current");
    expect(check.code).toBe(1);
    expect(check.output).toContain("no longer open");
  });
});

describe("e2e-preview.yml", () => {
  test("queues every preview job and checks the PR before creating anything", async () => {
    const workflow = Bun.YAML.parse(
      await Bun.file(new URL("../../.github/workflows/e2e-preview.yml", import.meta.url)).text(),
    );
    expect(workflow).toMatchObject({
      jobs: {
        "preview-e2e": {
          concurrency: {
            group: "kvitbit-preview-environment",
            "cancel-in-progress": false,
            queue: "max",
          },
          steps: expect.arrayContaining([
            expect.objectContaining({ run: expect.stringContaining("check-current") }),
          ]),
        },
      },
    });
  });
});
