import { describe, expect, test } from "bun:test";
import { renderWorkflowFile } from "issue-pool-dispatcher";
import config from "../../issue-pool.config";

const repo = { id: 1, full_name: "KvitBit/KvitBit", owner: { id: 1 } };
const url = "https://github.com/KvitBit/KvitBit/issues/42";
// 0.1 protocol leftovers: sentinel tokens and the systemd self-nudge.
const legacyProtocol = /ISSUE_POOL_|tokens|systemd|kvitbit-issue-pool\.service|awaiting-approval/;
const effectImport = /from "effect/;

describe("KvitBit issue-pool config", () => {
  test("runs as the kvitbit-issue-pool T3 workflows every five minutes", () => {
    expect(config.workflow).toEqual({ name: "kvitbit-issue-pool", schedule: "5 minutes" });
    expect(config.envFile).toBe("/home/dev/.config/issue-pool/issue-pool.env");
    expect(config).not.toHaveProperty("systemd");
  });

  test("keeps labels, priority and admission limits", () => {
    expect(config.priorityLabels).toEqual(["dependency-security"]);
    expect(config.claimLabel).toBe("pool:claimed");
    expect(config.approval).toMatchObject({
      label: "approval-needed",
      releasedLabel: "planned",
      humanName: "Filip",
    });
    expect(config.approval).not.toHaveProperty("parkedLabel");
    expect(config.approval).not.toHaveProperty("trustedHumanActorIds");
    expect(config.admission).toEqual({
      maxWorkers: 2,
      minMemoryMiB: 8192,
      maxLoadPercent: 75,
      minDiskMiB: 30720,
    });
  });

  test("approval brief asks for a typed verdict without sentinel lines", () => {
    const brief = config.approval.brief({
      repo,
      issue: 42,
      title: "Pick a VAT rounding mode",
      url,
      humanName: "Filip",
    });
    expect(brief).toContain(url);
    expect(brief).toContain("agent-decision");
    expect(brief).toContain("human-required");
    expect(brief).toContain("role-council");
    expect(brief).toContain("council-consensus");
    expect(brief).toContain("validate statutory/accounting rules against the primary law text");
    expect(brief).not.toContain("make a legal or accounting judgment");
    expect(brief).not.toMatch(legacyProtocol);
  });

  test("worker brief references the issue without the systemd nudge", () => {
    const ctx = { repo, issue: 42, title: "Fix totals", url, branch: "issue-pool/issue-42" };
    expect(config.worker.title(ctx)).toBe("Kvitbit issue #42");
    const brief = config.worker.brief(ctx);
    expect(brief).toContain(url);
    expect(brief).toContain("Fixes #42");
    expect(brief).not.toMatch(legacyProtocol);
  });

  test("renders a workflow file that registers this config", () => {
    const file = renderWorkflowFile({
      configPath: "/home/dev/.t3/projects/invoicarr/issue-pool.config.ts",
      dispatcherEntry:
        "/home/dev/.t3/projects/invoicarr/node_modules/issue-pool-dispatcher/dist/index.js",
      projectRoot: "/home/dev/.t3/projects/invoicarr",
    });
    expect(file).toContain(
      'import config from "file:///home/dev/.t3/projects/invoicarr/issue-pool.config.ts";',
    );
    expect(file).toContain(
      'import { registerPoolWorkflows } from "file:///home/dev/.t3/projects/invoicarr/node_modules/issue-pool-dispatcher/dist/index.js";',
    );
    expect(file).toContain(
      "registerPoolWorkflows({ T3, Effect, Schema, Option, Duration, Schedule }, config, {",
    );
    expect(file).toContain('projectRoot: "/home/dev/.t3/projects/invoicarr"');
    expect(file).not.toMatch(effectImport);
  });
});
