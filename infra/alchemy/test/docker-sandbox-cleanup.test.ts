import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  abandonedContainers,
  createContainerCleanupRegistry,
  dockerRmArgs,
  ownerLabelArg,
  postgresRoleSandboxOwnerLabel,
  reapAbandonedContainers,
} from "./docker-sandbox-cleanup";

describe("docker sandbox cleanup", () => {
  test("dockerRmArgs passes --force and --volumes to prevent anonymous volume leaks", () => {
    expect(dockerRmArgs(["kvitbit-pg-roles-1", "kvitbit-pg-roles-2"])).toEqual([
      "rm",
      "--force",
      "--volumes",
      "kvitbit-pg-roles-1",
      "kvitbit-pg-roles-2",
    ]);
  });

  test("ownerLabelArg formats the owner PID label", () => {
    expect(ownerLabelArg(4242)).toBe(`${postgresRoleSandboxOwnerLabel}=4242`);
  });

  test("abandonedContainers keeps live owners and selects dead or malformed ones", () => {
    const dockerPsOutput = Arr.join("\n")([
      "live-container 1001",
      "dead-container 2002",
      "missing-pid",
      "non-numeric-pid abc",
      "zero-pid 0",
      "negative-pid -5",
      "",
    ]);

    const stale = abandonedContainers({
      dockerPsOutput,
      isRunning: (pid) => pid === 1001,
    });
    expect(stale).toEqual([
      "dead-container",
      "missing-pid",
      "non-numeric-pid",
      "zero-pid",
      "negative-pid",
    ]);
  });

  test("reapAbandonedContainers removes only containers owned by dead PIDs with --volumes", async () => {
    const calls: Array<ReadonlyArray<string>> = [];
    const runDocker = (args: ReadonlyArray<string>) => {
      calls.push(args);
      if (args[0] === "ps") {
        return Promise.resolve({
          exitCode: 0,
          stdout: "alive-id 111\nstale-id 222\n",
          stderr: "",
        });
      }
      return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
    };

    const reaped = await reapAbandonedContainers({
      runDocker,
      isRunning: (pid) => pid === 111,
    });
    expect(reaped).toEqual(["stale-id"]);
    expect(calls).toEqual([
      [
        "ps",
        "--all",
        "--filter",
        `label=${postgresRoleSandboxOwnerLabel}`,
        "--format",
        `{{.ID}} {{.Label "${postgresRoleSandboxOwnerLabel}"}}`,
      ],
      ["rm", "--force", "--volumes", "stale-id"],
    ]);
  });

  test("reapAbandonedContainers skips docker rm when all containers have live owners", async () => {
    const calls: Array<ReadonlyArray<string>> = [];
    const runDocker = (args: ReadonlyArray<string>) => {
      calls.push(args);
      return Promise.resolve({ exitCode: 0, stdout: "alive-id 111\n", stderr: "" });
    };

    const reaped = await reapAbandonedContainers({
      runDocker,
      isRunning: (pid) => pid === 111,
    });
    expect(reaped).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  test("cleanup registry tracks active containers and removes them on cleanupAll", async () => {
    const asyncRemoved: Array<ReadonlyArray<string>> = [];
    const registry = createContainerCleanupRegistry({
      runDocker: (args) => {
        asyncRemoved.push(args);
        return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
      },
    });

    registry.track("c1");
    registry.track("c2");
    registry.untrack("c1");
    expect(registry.activeCount()).toBe(1);

    await registry.cleanupAll();
    expect(registry.activeCount()).toBe(0);
    expect(asyncRemoved).toEqual([["rm", "--force", "--volumes", "c2"]]);
  });
});
