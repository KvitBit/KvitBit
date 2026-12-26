import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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
beforeEach(() => {
  posted = [];
});
afterAll(() => server.stop(true));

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

const Workflow = Schema.Struct({
  jobs: Schema.Struct({
    "preview-e2e": Schema.Struct({
      concurrency: Schema.Unknown,
      steps: Schema.Array(
        Schema.Struct({
          name: Schema.optionalKey(Schema.String),
          if: Schema.optionalKey(Schema.String),
          run: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  }),
});

describe("e2e-preview.yml", () => {
  test("queues every preview job and checks the PR before creating anything", async () => {
    const file = new URL("../../.github/workflows/e2e-preview.yml", import.meta.url);
    const workflow = await Effect.runPromise(
      Schema.decodeUnknownEffect(Workflow)(Bun.YAML.parse(await Bun.file(file).text())),
    );
    const { concurrency, steps } = workflow.jobs["preview-e2e"];
    expect(concurrency).toEqual({
      group: "kvitbit-preview-environment",
      "cancel-in-progress": false,
      queue: "max",
    });
    // The check needs only the trusted checkout, so it must be the very next step.
    expect(steps[0]?.name).toBe("Checkout trusted control plane");
    expect(steps[1]).toEqual({
      name: "Stop if the PR no longer needs this preview",
      if: "inputs.pr_number != ''",
      run: "node .github/actions/kvitbit-e2e-flows/publish-status.mjs check-current",
    });
    const teardown = Arr.findFirst(
      steps,
      (step) => step.name === "Tear down disposable Alchemy preview stack",
    );
    expect(Option.getOrThrow(teardown).if).toBe(
      "always() && steps.alchemy-auth.outcome == 'success'",
    );
  });
});
