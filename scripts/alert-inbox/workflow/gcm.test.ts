import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import { type GcmAlert, gcmAlert, gcmEmail, POLICY, PROJECT, RESOURCE } from "./fixtures";
import {
  applyAlert,
  emptyIndex,
  type GcmCandidate,
  type GcmInput,
  gcmCandidate,
  INDEX_RETENTION_MS,
  type Investigation,
  parseGcmLinks,
  planBatch,
} from "./kvitbit-alert-inbox-lib/gcm";

const NOW = Date.parse("2026-12-20T23:00:00Z");
const HOUR_MS = 3_600_000;
const BASE64_LINE = /(.{76})/g;
const ONE_INCIDENT = /one incident link/;
const TWO_INCIDENTS = /one incident link, found 2/;

const links = (incidentId: string) => ({ incidentId, projectId: PROJECT, policyId: POLICY });

const candidateOf = (alert: GcmAlert): GcmCandidate => {
  const candidate = gcmCandidate(alert);
  if (candidate === null) throw new Error(`${alert.dedupKey} is not a GCM alert`);
  return candidate;
};

const input = (
  key: string,
  state: "ALERT" | "RESOLVED",
  at: string,
  incident: string,
): GcmInput => {
  const alert = gcmAlert({ dedupKey: key, state, signedDate: at });
  return { alert, candidate: candidateOf(alert), links: links(incident) };
};

const decisions = (planned: ReturnType<typeof planBatch>) =>
  Arr.map(planned.decisions, (d) => [d.dedupKey, d.investigationId, d.dispatch]);

test("gcmCandidate accepts verified GCM alerts and keeps others ordinary", () => {
  expect(gcmCandidate(gcmAlert({ dedupKey: "a", state: "ALERT", signedDate: "x" }))).toEqual({
    state: "firing",
    resource: RESOURCE,
  });
  expect(gcmCandidate(gcmAlert({ dedupKey: "a", state: "RESOLVED", signedDate: "x" }))).toEqual({
    state: "resolved",
    resource: RESOURCE,
  });
  for (const overrides of [
    { fromAddress: "hey@posthog.com" },
    { signingDomain: "evil.example" },
    { sensitive: true },
    { archiveUri: "file:///x.eml" },
    { signedSubject: "Weekly digest" },
  ]) {
    expect(
      gcmCandidate(gcmAlert({ dedupKey: "a", state: "ALERT", signedDate: "x", ...overrides })),
    ).toBeNull();
  }
});

test("parseGcmLinks decodes quoted-printable HTML and reads incident, project and policy", () => {
  expect(parseGcmLinks(Buffer.from(gcmEmail("0.ogfuza76y88m")))).toEqual({
    incidentId: "0.ogfuza76y88m",
    projectId: PROJECT,
    policyId: POLICY,
  });
});

test("parseGcmLinks reads base64 parts inside multipart messages", () => {
  const html = `<a href="https://console.cloud.google.com/monitoring/alerting/alerts/0.abc?project=kvitbit-prod">x</a>
<a href="https://console.cloud.google.com/monitoring/alerting/policies/42">p</a>`;
  const raw = Arr.join(
    [
      'Content-Type: multipart/alternative; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain",
      "",
      "plain text",
      "--b1",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      Str.replace(BASE64_LINE, "$1\r\n")(Buffer.from(html).toString("base64")),
      "--b1--",
      "",
    ],
    "\r\n",
  );
  expect(parseGcmLinks(raw)).toEqual({
    incidentId: "0.abc",
    projectId: "kvitbit-prod",
    policyId: "42",
  });
});

test("parseGcmLinks refuses missing or ambiguous links", () => {
  expect(() => parseGcmLinks("Content-Type: text/plain\r\n\r\nno links")).toThrow(ONE_INCIDENT);
  expect(() => parseGcmLinks(gcmEmail("0.aaa", "0.bbb"))).toThrow(TWO_INCIDENTS);
});

test("a firing alert opens an investigation and dispatches its triage once", () => {
  const firing = input("f1", "ALERT", "Sun, 20 Dec 2026 13:18:52 -0800", "0.i1");
  const first = applyAlert(emptyIndex(), undefined, firing, NOW);
  expect(first.dispatch).toBe(true);
  expect(first.investigation.id).toBe("f1");
  expect(first.investigation.triageRunKey).toBe("alert/f1");
  // Replaying the same alert changes nothing and repeats the (keyed, idempotent) dispatch decision.
  const replay = applyAlert(first.index, first.investigation, firing, NOW);
  expect(replay.duplicate).toBe(true);
  expect(replay.dispatch).toBe(true);
  expect(replay.investigation).toEqual(first.investigation);
  expect(replay.index).toEqual(first.index);
});

test("resolutions and recurrences within 24h join the investigation without dispatch", () => {
  const planned = planBatch(
    emptyIndex(),
    [
      input("f1", "ALERT", "2026-12-20T16:54:00Z", "0.i1"),
      input("r1", "RESOLVED", "2026-12-20T16:59:00Z", "0.i1"),
      input("f2", "ALERT", "2026-12-20T17:24:00Z", "0.i2"),
      input("f2b", "ALERT", "2026-12-20T17:30:00Z", "0.i2"),
      input("r2", "RESOLVED", "2026-12-20T17:35:00Z", "0.i2"),
    ],
    () => undefined,
    NOW,
  );
  expect(decisions(planned)).toEqual([
    ["f1", "f1", true],
    ["r1", "f1", false],
    ["f2", "f1", false],
    ["f2b", "f1", false],
    ["r2", "f1", false],
  ]);
  expect(planned.investigations).toHaveLength(1);
  expect(planned.investigations[0]).toMatchObject({
    incidentIds: ["0.i1", "0.i2"],
    evidenceCount: 5,
    lastSeenAt: "2026-12-20T17:35:00.000Z",
  });
});

test("the window rolls from the last alert; past 24h a new incident opens a new investigation", () => {
  const hour = (h: number) =>
    DateTime.formatIso(DateTime.makeUnsafe(Date.parse("2026-12-18T00:00:00Z") + h * HOUR_MS));
  const planned = planBatch(
    emptyIndex(),
    [
      input("a", "ALERT", hour(0), "0.a"),
      input("b", "ALERT", hour(20), "0.b"), // within 24h of a
      input("c", "ALERT", hour(43), "0.c"), // within 24h of b, not of a
      input("d", "ALERT", hour(68), "0.d"), // 25h after c
      input("c-resolved", "RESOLVED", hour(70), "0.c"), // exact incident wins over the window
      input("e", "ALERT", hour(71), "0.e"),
    ],
    () => undefined,
    Date.parse(hour(70)),
  );
  expect(decisions(planned)).toEqual([
    ["a", "a", true],
    ["b", "a", false],
    ["c", "a", false],
    ["d", "d", true],
    ["c-resolved", "a", false],
    ["e", "d", false],
  ]);
});

test("a different policy, project or resource is a different investigation", () => {
  const base = input("a", "ALERT", "2026-12-20T10:00:00Z", "0.a");
  const otherResource = input("b", "ALERT", "2026-12-20T10:05:00Z", "0.b");
  const resource = {
    ...otherResource,
    candidate: { ...otherResource.candidate, resource: "Other on kvitbit-prod" },
  };
  const otherPolicy = {
    ...input("c", "ALERT", "2026-12-20T10:05:00Z", "0.c"),
    links: { ...links("0.c"), policyId: "1" },
  };
  const otherProject = {
    ...input("d", "ALERT", "2026-12-20T10:05:00Z", "0.d"),
    links: { ...links("0.d"), projectId: "kvitbit-dev" },
  };
  const planned = planBatch(
    emptyIndex(),
    [base, resource, otherPolicy, otherProject],
    () => undefined,
    NOW,
  );
  expect(Arr.map(planned.decisions, (d) => d.dispatch)).toEqual([true, true, true, true]);
});

test("a resolution with no known incident records evidence only; the next firing alert dispatches", () => {
  const planned = planBatch(
    emptyIndex(),
    [
      input("r", "RESOLVED", "2026-12-20T10:00:00Z", "0.x"),
      input("f", "ALERT", "2026-12-20T10:10:00Z", "0.y"),
    ],
    () => undefined,
    NOW,
  );
  expect(decisions(planned)).toEqual([
    ["r", "r", false],
    ["f", "r", true],
  ]);
  expect(planned.investigations[0]?.triageRunKey).toBe("alert/f");
});

test("a seeded investigation absorbs later alerts without dispatch", () => {
  const seeded = planBatch(
    emptyIndex(),
    [input("seed", "ALERT", "2026-12-20T16:54:00Z", "0.s")],
    () => undefined,
    NOW,
  );
  const stored = new Map<string, Investigation>(Arr.map(seeded.investigations, (i) => [i.id, i]));
  const next = planBatch(
    seeded.index,
    [input("later", "ALERT", "2026-12-20T22:13:00Z", "0.t")],
    (id) => stored.get(id),
    NOW,
  );
  expect(next.decisions).toEqual([{ dedupKey: "later", investigationId: "seed", dispatch: false }]);
});

test("index rows past retention are pruned", () => {
  const old = DateTime.formatIso(DateTime.makeUnsafe(NOW - INDEX_RETENTION_MS - 1000));
  const planned = planBatch(
    emptyIndex(),
    [input("old", "ALERT", old, "0.old"), input("new", "ALERT", "2026-12-20T22:00:00Z", "0.new")],
    () => undefined,
    NOW,
  );
  expect(Record.keys(planned.index.incidents)).toEqual(["0.new"]);
});
