import { describe, expect, test } from "bun:test";
import { approvalTokens, renderSystemdUnits } from "issue-pool-dispatcher";
import config from "../../issue-pool.config";

describe("KvitBit issue-pool config", () => {
  const repo = { id: 1, full_name: "KvitBit/KvitBit", owner: { id: 1 } };

  test("prioritizes dependency-security issues", () => {
    expect(config.priorityLabels).toContain("dependency-security");
  });

  test("approval brief includes all required protocol tokens", () => {
    const tokens = approvalTokens(repo.id, 42, 999);
    const brief = config.approval?.brief({
      repo,
      issue: 42,
      eventId: 999,
      branch: "issue-pool/approval-42-999",
      tokens,
      humanName: "Filip",
    });
    expect(brief).toBeDefined();
    expect(brief).toContain(tokens.councilConsensus);
    expect(brief).toContain(tokens.humanApproval);
    expect(brief).toContain(tokens.humanApproved);
    expect(brief).toContain("kvitbit-issue-pool.service");
  });

  test("worker brief references the issue and self-nudge", () => {
    const brief = config.worker.brief({ repo, issue: 42, branch: "issue-pool/issue-42" });
    expect(brief).toContain("https://github.com/KvitBit/KvitBit/issues/42");
    expect(brief).toContain("Fixes #42");
    expect(brief).toContain("kvitbit-issue-pool.service");
  });

  test("renders systemd units for kvitbit-issue-pool", () => {
    const units = renderSystemdUnits(config, {
      projectRoot: "/home/dev/.t3/projects/invoicarr",
    });
    expect(units.serviceFileName).toBe("kvitbit-issue-pool.service");
    expect(units.timerFileName).toBe("kvitbit-issue-pool.timer");
    expect(units.serviceContent).toContain("StateDirectory=kvitbit-issue-pool");
  });
});
