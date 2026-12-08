import { expect, test } from "bun:test";
import { renderCoreSurfaceAudit } from "../../core-surface-audit";

const auditPath = `${import.meta.dir}/../../../../docs/design/core-surface-audit.tsv`;

// Regenerate with: bun apps/server/core-surface-audit.ts > docs/design/core-surface-audit.tsv
test("docs/design/core-surface-audit.tsv matches apps/server/core-surface-audit.ts", async () => {
  // Console.log in the script adds the trailing newline the committed file ends with.
  expect(`${renderCoreSurfaceAudit()}\n`).toBe(await Bun.file(auditPath).text());
});
