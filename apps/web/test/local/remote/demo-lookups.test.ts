import { expect, test } from "bun:test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { demoTemplates } from "../../../src/demo/documents";
import { demoRoutes } from "../../../src/demo/index";
import { match } from "../../../src/demo/router";
import { DEMO_WORKSPACE } from "../../../src/demo/shell";
import { withRemote } from "./harness";

test("the demo supplies synchronized editor lookups and only returns the profile on request", async () => {
  const remote = withRemote(({ url, method }) => {
    const found = match(demoRoutes, method, url.pathname);
    if (found === undefined) throw new Error("Missing demo route");
    return Response.json(
      found.route.respond({
        params: found.params,
        path: url.pathname,
        query: url.searchParams,
        body: undefined,
        method,
      }),
    );
  });
  const result = await remote.run((client) => client.lookups(DEMO_WORKSPACE.id, {}));
  expect(result.taxProfile).toBeUndefined();
  for (const entry of [result.series, result.bankAccounts, result.templates]) {
    if (entry._tag !== "Fresh") throw new Error("Missing initial lookup");
    expect(entry.value.length).toBeGreaterThan(0);
  }
  if (result.templates._tag !== "Fresh") throw new Error("Missing templates");
  const templates = result.templates.tag;
  const explicit = await remote.run((client) =>
    client.lookups(DEMO_WORKSPACE.id, { templates, taxProfile: "" }),
  );
  expect(explicit.templates._tag).toBe("Current");
  expect(explicit.taxProfile?._tag).toBe("Fresh");

  const [template] = demoTemplates();
  if (template === undefined) throw new Error("Missing demo template");
  const path = `/api/v1/workspaces/${DEMO_WORKSPACE.id}/templates/${template.id}`;
  const update = match(demoRoutes, "PUT", path);
  if (update === undefined) throw new Error("Missing template update");
  const input = Option.getOrThrow(Schema.decodeUnknownOption(Schema.JsonObject)(template.input));
  const revision = template.revision;
  const updated = update.route.respond({
    params: update.params,
    path,
    query: new URLSearchParams(),
    method: "PUT",
    body: { ...input, name: template.name },
  });
  expect(updated).toMatchObject({ revision: revision + 1 });
  const after = await remote.run((client) => client.lookups(DEMO_WORKSPACE.id, { templates }));
  expect(after.templates._tag).toBe("Fresh");
});
