import { expect, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain/contract";
import { json, WS, withRemote } from "./harness";

test("the lookup client distinguishes an omitted profile from an explicit first read", async () => {
  const denied = { _tag: "Denied" } as const;
  const base = {
    workspace: denied,
    series: denied,
    bankAccounts: denied,
    branding: denied,
    templates: { _tag: "Current" },
    taxDefaults: denied,
  };
  const remote = withRemote(({ url }) =>
    json(200)(url.searchParams.has("taxProfile") ? { ...base, taxProfile: denied } : base),
  );
  const workspaceId = WorkspaceId.make(WS);
  const initial = await remote.run((r) => r.lookups(workspaceId, { templates: "previous" }));
  expect(initial.taxProfile).toBeUndefined();
  expect(remote.calls[0]?.url.searchParams.has("taxProfile")).toBe(false);
  const requested = await remote.run((r) =>
    r.lookups(workspaceId, { templates: "previous", taxProfile: "" }),
  );
  expect(requested.taxProfile).toEqual(denied);
  expect(remote.calls[1]?.url.searchParams.get("taxProfile")).toBe("");
  expect(remote.calls[1]?.url.searchParams.get("templates")).toBe("previous");
});
