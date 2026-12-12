import { expect, test } from "bun:test";
import { tickets } from "./incidents.mjs";

const incident = {
  name: "private-name",
  policy: { displayName: "kvitbit-prod dependency unavailable" },
  openTime: "2026-12-12T12:00:00Z",
  metric: {
    type: "logging.googleapis.com/user/kvitbit-prod-dependency-failures",
    labels: { dependency: "exchange_rates", extra: "private-label" },
  },
};

test("only production dependency incidents produce sanitized, claimable issues", () => {
  const results = tickets(
    [
      incident,
      incident,
      { ...incident, policy: {} },
      { ...incident, metric: { ...incident.metric, labels: { dependency: "private-value" } } },
    ],
    [],
  );
  expect(results).toHaveLength(1);
  expect(results[0].labels).toEqual(["alert"]);
  expect(results[0].body).toContain("exchange_rates");
  expect(JSON.stringify(results)).not.toContain("private-");
});

test("deduplicate open work and closed incidents, but allow a recurrence", () => {
  const [ticket] = tickets([incident], []);
  const recurrence = { ...incident, name: "new" };
  expect(tickets([recurrence], [{ ...ticket, state: "open" }])).toEqual([]);
  expect(tickets([incident], [{ ...ticket, state: "closed" }])).toEqual([]);
  expect(tickets([recurrence], [{ ...ticket, state: "closed" }])).toHaveLength(1);
});
