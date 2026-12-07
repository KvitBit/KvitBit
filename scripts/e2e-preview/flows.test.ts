import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  computeMissingFlows,
  encodeFlowShortCodes,
  formatPassedStatusDescription,
  KVITBIT_E2E_FLOW_IDS,
  KVITBIT_E2E_FLOW_SHORT_CODES,
  KVITBIT_E2E_STATUS_MAX_LENGTH,
  parseFlowsInput,
  parsePassedFlowsFromStatusDescription,
  parsePrBodyE2EFlows,
} from "../../.github/actions/kvitbit-e2e-flows/flows.mjs";

const LOWERCASE_CODE = /^[a-z]+$/;

describe("kvitbit-e2e-flows PR parser and status encoding", () => {
  test("rejects missing or duplicate ## E2E flows sections", () => {
    expect(parsePrBodyE2EFlows("No section here").ok).toBe(false);
    expect(parsePrBodyE2EFlows("## E2E flows\nnone\n\n## E2E flows\nall").ok).toBe(false);
  });

  test("parses none, all, bullet lists, and comma lists", () => {
    expect(parsePrBodyE2EFlows("## Summary\nhi\n\n## E2E flows\n- none: docs only")).toMatchObject({
      ok: true,
      kind: "none",
      runE2E: false,
      selected: [],
    });
    expect(parsePrBodyE2EFlows("## E2E flows\n`all`")).toMatchObject({
      ok: true,
      kind: "all",
      runE2E: true,
      selected: [...KVITBIT_E2E_FLOW_IDS],
    });
    expect(
      parsePrBodyE2EFlows(
        "## E2E flows\n- `invoicing`: changed VAT calc\n- payments-reminders: due date fix",
      ),
    ).toMatchObject({
      ok: true,
      kind: "subset",
      flows: "invoicing,payments-reminders",
      selected: ["invoicing", "payments-reminders"],
    });
    expect(parsePrBodyE2EFlows("## E2E flows\ninvoicing, expenses")).toMatchObject({
      ok: true,
      kind: "subset",
      flows: "invoicing,expenses",
    });
  });

  test("ignores fenced code blocks and HTML comments", () => {
    const body = Arr.join(
      [
        "<!-- ## E2E flows\nall\n-->",
        "```md",
        "## E2E flows",
        "invoicing",
        "```",
        "## E2E flows",
        "- share-links",
      ],
      "\n",
    );
    expect(parsePrBodyE2EFlows(body)).toMatchObject({
      ok: true,
      flows: "share-links",
    });
  });

  test("stops the section at thematic breaks such as PR footers", () => {
    const body = Arr.join(
      ["## E2E flows", "all", "", "---", '<a href="https://example.com">footer</a>'],
      "\n",
    );
    expect(parsePrBodyE2EFlows(body)).toMatchObject({
      ok: true,
      kind: "all",
      flows: "all",
    });
  });

  test("rejects unknown flows and illegal combinations", () => {
    expect(parsePrBodyE2EFlows("## E2E flows\n- nope").ok).toBe(false);
    expect(parsePrBodyE2EFlows("## E2E flows\n- all\n- invoicing").ok).toBe(false);
    expect(parsePrBodyE2EFlows("## E2E flows\n- none\n- invoicing").ok).toBe(false);
    expect(parseFlowsInput("").ok).toBe(false);
  });

  test("round-trips short codes through commit status descriptions and computes incremental diff", () => {
    const subset = ["invoicing", "payments-reminders", "pwa-ui"] as const;
    const desc = formatPassedStatusDescription(subset);
    expect(desc.length).toBeLessThanOrEqual(140);
    expect(parsePassedFlowsFromStatusDescription(desc)).toEqual(subset);
    expect(computeMissingFlows(["invoicing", "expenses", "pwa-ui"], subset)).toEqual(["expenses"]);
    expect(encodeFlowShortCodes(KVITBIT_E2E_FLOW_IDS)).toBe("all");
    expect(
      parsePassedFlowsFromStatusDescription(formatPassedStatusDescription(KVITBIT_E2E_FLOW_IDS)),
    ).toEqual([...KVITBIT_E2E_FLOW_IDS]);
  });

  test("registers all 14 lanes with unique lowercase short codes", () => {
    expect(KVITBIT_E2E_FLOW_IDS).toHaveLength(14);
    expect(KVITBIT_E2E_FLOW_IDS).toContain("roles-rbac");
    expect(KVITBIT_E2E_FLOW_IDS).toContain("locale-cs");
    expect(KVITBIT_E2E_FLOW_SHORT_CODES["roles-rbac"]).toBe("rr");
    expect(KVITBIT_E2E_FLOW_SHORT_CODES["locale-cs"]).toBe("lc");
    const codes = Arr.map(KVITBIT_E2E_FLOW_IDS, (id) => KVITBIT_E2E_FLOW_SHORT_CODES[id]);
    expect(new Set(codes).size).toBe(KVITBIT_E2E_FLOW_IDS.length);
    for (const code of codes) {
      expect(code).toMatch(LOWERCASE_CODE);
    }
  });

  test("every lane has a Playwright spec, so no lane passes on setup alone", async () => {
    for (const id of KVITBIT_E2E_FLOW_IDS) {
      expect(await Bun.file(`e2e/flows/${id}.pw.ts`).exists()).toBe(true);
    }
  });

  test("the new lanes parse from a PR body and round-trip through status codes", () => {
    expect(parsePrBodyE2EFlows("## E2E flows\n- roles-rbac\n- `locale-cs`")).toMatchObject({
      ok: true,
      kind: "subset",
      flows: "roles-rbac,locale-cs",
    });
    const desc = formatPassedStatusDescription(["locale-cs", "roles-rbac", "pwa-ui"]);
    expect(desc).toBe("Passed E2E flows [pw,rr,lc]");
    expect(parsePassedFlowsFromStatusDescription(desc)).toEqual([
      "pwa-ui",
      "roles-rbac",
      "locale-cs",
    ]);
  });

  test("commit status descriptions stay within the GitHub limit for 13 of 14 and all 14", () => {
    for (const skipped of KVITBIT_E2E_FLOW_IDS) {
      const thirteen = Arr.filter(KVITBIT_E2E_FLOW_IDS, (id) => id !== skipped);
      const desc = formatPassedStatusDescription(thirteen);
      expect(desc.length).toBeLessThanOrEqual(KVITBIT_E2E_STATUS_MAX_LENGTH);
      expect(parsePassedFlowsFromStatusDescription(desc)).toEqual(thirteen);
    }
    const all = formatPassedStatusDescription(KVITBIT_E2E_FLOW_IDS);
    expect(all.length).toBeLessThanOrEqual(KVITBIT_E2E_STATUS_MAX_LENGTH);
    expect(parsePassedFlowsFromStatusDescription(all)).toEqual([...KVITBIT_E2E_FLOW_IDS]);
  });
});
