import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  computeMissingFlows,
  encodeFlowShortCodes,
  formatPassedStatusDescription,
  KVITBIT_E2E_FLOW_IDS,
  parseFlowsInput,
  parsePassedFlowsFromStatusDescription,
  parsePrBodyE2EFlows,
} from "../../.github/actions/kvitbit-e2e-flows/flows.mjs";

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
});
