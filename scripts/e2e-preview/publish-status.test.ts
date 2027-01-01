import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { KVITBIT_E2E_FLOW_IDS } from "../../.github/actions/kvitbit-e2e-flows/flows.mjs";

const script = new URL(
  "../../.github/actions/kvitbit-e2e-flows/publish-status.mjs",
  import.meta.url,
).pathname;
const node = Bun.which("node") ?? "node";
const sha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const newerSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

let pull: unknown;
let related: unknown[] = [];
let posted: unknown[] = [];
let files: unknown[] = [];
let filesStatus = 200;
let statuses: Record<string, Status> = {};
let dispatched: string[] = [];
// Runs after each aggregate status, standing in for a concurrent edit or result.
const settled = () => undefined;
let afterAggregate: () => void = settled;

const Status = Schema.Struct({
  context: Schema.String,
  state: Schema.String,
  description: Schema.String,
});
interface Status {
  readonly context: string;
  readonly state: string;
  readonly description: string;
}
const Dispatch = Schema.Struct({ inputs: Schema.Struct({ flows: Schema.String }) });

const Posted = Schema.Union([Dispatch, Status]);

const receive = (path: string, body: typeof Posted.Type) => {
  if ("inputs" in body) {
    dispatched.push(body.inputs.flows);
    return;
  }
  posted.push(body);
  if (Str.endsWith(path, sha)) statuses[body.context] = body;
  if (body.context === "Kvitbit E2E") afterAggregate();
};
const server = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const { pathname, searchParams } = new URL(request.url);
    if (request.method === "POST") {
      receive(
        pathname,
        await Effect.runPromise(Schema.decodeUnknownEffect(Posted)(await request.json())),
      );
      return Response.json({});
    }
    if (pathname === `/repos/acme/app/commits/${sha}/pulls`) return Response.json(related);
    if (pathname === "/repos/acme/app/pulls/7") return Response.json(pull);
    if (pathname === "/repos/acme/app/pulls/7/files") {
      const start = (Number(searchParams.get("page")) - 1) * 100;
      return Response.json(files.slice(start, start + 100), { status: filesStatus });
    }
    return Response.json({ statuses: Rec.values(statuses) });
  },
});
beforeEach(() => {
  related = [];
  posted = [];
  files = [];
  filesStatus = 200;
  statuses = {};
  dispatched = [];
  afterAggregate = settled;
});
afterAll(() => server.stop(true));

const run = async (command: string, env: Record<string, string> = {}) => {
  const child = Bun.spawn([node, script, command], {
    env: {
      GITHUB_API_URL: server.url.origin,
      GITHUB_REPOSITORY: "acme/app",
      GH_TOKEN: "test",
      PR_NUMBER: "7",
      TARGET_SHA: sha,
      RAN_FLOWS: "expenses",
      E2E_OUTCOME: "",
      ...env,
    },
    stdout: "pipe",
    stderr: "ignore",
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

const file = (filename: string, patch = "@@ -1 +1 @@\n+x") => ({
  filename,
  status: "modified",
  additions: 1,
  deletions: 0,
  contents_url: `https://api.github.com/repos/acme/app/contents/file?ref=${sha}`,
  patch,
});
const authChange = file("packages/db/src/schema/auth.ts");
const openPull = (flows: string, changedFiles = files.length) => ({
  state: "open",
  draft: false,
  body: `## E2E flows\n${flows}`,
  changed_files: changedFiles,
  head: { sha, ref: "feature" },
  base: { ref: "main" },
});
const aggregate = (): Status | undefined => statuses["Kvitbit E2E"];

describe("mandatory flows across dispatch and reconciliation", () => {
  test("`none` cannot skip a mandatory flow", async () => {
    files = [authChange];
    pull = openPull("none");
    expect((await run("sync-pr-flows")).code).toBe(0);
    expect(dispatched).toEqual(["public-auth"]);
    expect(aggregate()?.state).toBe("pending");

    const result = { RAN_FLOWS: "public-auth", E2E_OUTCOME: "success" };
    expect((await run("publish-result", result)).code).toBe(0);
    expect(aggregate()).toMatchObject({ state: "success", description: "Passed E2E flows [pa]" });
  });

  test("author choices are added to mandatory flows and passed flows are not repeated", async () => {
    files = [authChange];
    pull = openPull("expenses");
    await run("sync-pr-flows");
    expect(dispatched).toEqual(["public-auth,expenses"]);
    await run("publish-result", { RAN_FLOWS: "expenses", E2E_OUTCOME: "success" });
    expect(aggregate()?.state).toBe("pending");
    await run("sync-pr-flows");
    expect(dispatched).toHaveLength(1);
  });

  test("a second PR cannot clear the shared commit status with none", async () => {
    files = [file("README.md")];
    pull = openPull("none");
    related = [{ ...openPull("none"), number: 8, base: { ref: "stack" } }];
    expect((await run("sync-pr-flows")).code).toBe(0);
    expect(dispatched).toEqual([Arr.join(KVITBIT_E2E_FLOW_IDS, ",")]);
    expect(aggregate()?.state).toBe("pending");
  });

  test("`none` still passes when nothing is mandatory", async () => {
    files = [file("README.md")];
    pull = openPull("none");
    await run("sync-pr-flows");
    expect(dispatched).toEqual([]);
    expect(aggregate()?.state).toBe("success");
  });

  test("finds a mandatory file past the first page", async () => {
    files = [...Arr.makeBy(100, (index) => file(`docs/${index}.md`)), authChange];
    pull = openPull("none");
    await run("sync-pr-flows");
    expect(dispatched).toEqual(["public-auth"]);
  });

  test("requires every flow when GitHub lists fewer files than the PR changes", async () => {
    files = [file("README.md")];
    pull = openPull("none", 2);
    await run("sync-pr-flows");
    expect(Str.split(dispatched[0] ?? "", ",")).toHaveLength(14);
    expect(aggregate()?.state).toBe("pending");
  });

  test("replaces an earlier success with an error when the files cannot be read", async () => {
    statuses["Kvitbit E2E"] = {
      context: "Kvitbit E2E",
      state: "success",
      description: "Skipped (## E2E flows: none)",
    };
    filesStatus = 500;
    pull = openPull("none", 1);
    expect((await run("sync-pr-flows")).code).not.toBe(0);
    expect(dispatched).toEqual([]);
    expect(aggregate()?.state).toBe("error");
  });

  test("a description edit during publication corrects the status", async () => {
    files = [file("README.md")];
    pull = openPull("expenses");
    afterAggregate = () => {
      pull = openPull("expenses, invoicing");
    };
    await run("publish-result", { E2E_OUTCOME: "success" });
    expect(Arr.map(Arr.filter(posted, Schema.is(Status)), (status) => status.state)).toEqual([
      "success",
      "success",
      "pending",
    ]);
  });

  test("a retarget that adds database changes on the same head corrects the status", async () => {
    files = [file("README.md")];
    pull = openPull("none");
    afterAggregate = () => {
      files = [authChange];
      pull = { ...openPull("none"), base: { ref: "release" } };
    };
    await run("sync-pr-flows");
    expect(aggregate()?.state).toBe("pending");
  });

  test("does not reconcile a head that was replaced mid-publication", async () => {
    files = [file("README.md")];
    pull = openPull("none");
    afterAggregate = () => {
      pull = { ...openPull("all"), head: { sha: newerSha, ref: "feature" } };
    };
    expect((await run("sync-pr-flows")).code).toBe(0);
    expect(posted).toHaveLength(1);
  });
});

const SyncWorkflow = Schema.Struct({
  jobs: Schema.Struct({
    "validate-and-sync": Schema.Struct({
      permissions: Schema.Record(Schema.String, Schema.String),
      steps: Schema.Array(
        Schema.Struct({ with: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) }),
      ),
    }),
  }),
});

test("e2e-pr-sync.yml runs the default branch's parser with the access it needs", async () => {
  const path = new URL("../../.github/workflows/e2e-pr-sync.yml", import.meta.url);
  const workflow = await Effect.runPromise(
    Schema.decodeUnknownEffect(SyncWorkflow)(Bun.YAML.parse(await Bun.file(path).text())),
  );
  const job = workflow.jobs["validate-and-sync"];
  expect(job.permissions).toEqual({
    actions: "write",
    contents: "read",
    "pull-requests": "read",
    statuses: "write",
  });
  expect(job.steps[0]?.with?.["ref"]).toBe("$" + "{{ github.event.repository.default_branch }}");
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
    const path = new URL("../../.github/workflows/e2e-preview.yml", import.meta.url);
    const workflow = await Effect.runPromise(
      Schema.decodeUnknownEffect(Workflow)(Bun.YAML.parse(await Bun.file(path).text())),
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
