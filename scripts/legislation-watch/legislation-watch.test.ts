import { describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  evaluateAnnualRollover,
  evaluateEpoDrift,
  evaluateMirrorFreshness,
  evaluateNextFormProbe,
  evaluateStatuteDrift,
  extractSection,
  type LawRepoConfig,
  type LegislationFinding,
  LegislationManifestJson,
  manifestFilePaths,
  type ScanReport,
  sha256Hex,
  type TrackedEpoForm,
  type TrackedStatute,
} from "./manifest";
import { formatLegislationTicket, publishLegislationTickets } from "./tickets";

const sampleLawMarkdown = `# Zakon 235/2004 Sb.

## Cast prvni

### § 6

Osobami povinnymi k dani jsou...
Limit 2 000 000 Kc.

### § 47

Sazby dane jsou 21 % a 12 %.

#### Odstavec 1

Detail k sazbe.

### § 47a

Jiny paragraf.
`;

const lawRepo: LawRepoConfig = {
  repo: "lexifina/czechia-law",
  branch: "main",
  commit: "aaaa1111bbbb2222",
  committedAt: "2026-12-01T00:00:00Z",
  maxStaleDays: 30,
};

const utc = (iso: string) => DateTime.makeUnsafe(iso);

const IssuePagesJson = Schema.Struct({
  number: Schema.Int,
  body: Schema.String,
}).pipe(Schema.Array, Schema.Array, Schema.fromJsonString);

describe("extractSection", () => {
  test("extracts a single section including nested subheadings until next sibling heading", () => {
    const sec47 = Option.getOrThrow(
      extractSection({ markdown: sampleLawMarkdown, section: "§ 47" }),
    );
    expect(sec47).toContain("### § 47");
    expect(sec47).toContain("#### Odstavec 1");
    expect(sec47).not.toContain("### § 47a");
  });

  test("distinguishes § 47 from § 47a and returns None for missing sections", () => {
    const sec47a = Option.getOrThrow(
      extractSection({ markdown: sampleLawMarkdown, section: "§ 47a" }),
    );
    expect(sec47a).toContain("Jiny paragraf.");
    const missing = extractSection({ markdown: sampleLawMarkdown, section: "§ 999" });
    expect(Option.isNone(missing)).toBe(true);
  });
});

describe("drift evaluators", () => {
  test("detects changed and missing statute sections without false positives on unchanged ones", () => {
    const sec6 = Option.getOrThrow(extractSection({ markdown: sampleLawMarkdown, section: "§ 6" }));
    const statute: TrackedStatute = {
      id: "235/2004 Sb.",
      name: "Zakon o DPH",
      path: "sb/2004/235.md",
      sections: [
        { section: "§ 6", sha256: sha256Hex(sec6), reason: "Turnover", files: ["a.ts"] },
        { section: "§ 47", sha256: "000000000000", reason: "Rates", files: ["b.ts"] },
        { section: "§ 999", sha256: "111111111111", reason: "Repealed", files: ["c.ts"] },
      ],
    };
    const findings = evaluateStatuteDrift({
      lawRepo,
      statute,
      markdown: sampleLawMarkdown,
      newCommit: "cccc3333dddd4444",
    });
    expect(Arr.map(findings, (f) => [f.kind, f.key])).toEqual([
      ["statute_changed", "statute:235/2004 Sb.:§ 47"],
      ["statute_section_missing", "statute:235/2004 Sb.:§ 999"],
    ]);
  });

  test("detects EPO XSD changes and new form availability", () => {
    const xsd = "<xs:schema><xs:element name='DPHDP3'/></xs:schema>";
    const form: TrackedEpoForm = {
      code: "DPHDP3",
      name: "Priznani k DPH",
      xsdUrl: "https://adisspr.mfcr.cz/adis/jepo/schema/dphdp3_epo2.xsd",
      structureUrl:
        "https://adisspr.mfcr.cz/dpr/adis/idpr_pub/epo2_info/popis_struktury_detail.faces?zkratka=DPHDP3",
      verzePis: "03.01.04",
      xsdSha256: sha256Hex(xsd),
      files: ["packages/core/src/modules/reports/epo/dphdp3.ts"],
    };
    const same = evaluateEpoDrift({ form, xsdText: xsd });
    const changed = evaluateEpoDrift({ form, xsdText: `${xsd}\n<!-- v2 -->` });
    expect(Option.isNone(same)).toBe(true);
    expect(Option.isSome(changed)).toBe(true);

    const probe = {
      code: "DPFDP8",
      xsdUrl: "https://adisspr.mfcr.cz/adis/jepo/schema/dpfdp8_epo2.xsd",
      reason: "Needed for 2026+",
      files: ["packages/core/src/modules/reports/epo/dpfdp7.ts"],
    };
    const absent = evaluateNextFormProbe({ probe, xsdText: Option.none() });
    const present = evaluateNextFormProbe({ probe, xsdText: Option.some("<xs:schema/>") });
    expect(Option.isNone(absent)).toBe(true);
    expect(Option.isSome(present)).toBe(true);
  });

  test("flags annual rollover only in or after rolloverCheckMonth when next year is uncovered", () => {
    const annual = {
      latestCoveredYear: 2025,
      rolloverCheckMonth: 10,
      description: "Average and minimum wage decrees",
      files: ["packages/core/src/modules/reports/epo/dpfoTax.ts"],
    };
    const sept = evaluateAnnualRollover({ annual, now: utc("2025-09-30T00:00:00Z") });
    const oct = evaluateAnnualRollover({ annual, now: utc("2025-10-01T00:00:00Z") });
    const covered = evaluateAnnualRollover({
      annual: { ...annual, latestCoveredYear: 2026 },
      now: utc("2025-11-15T00:00:00Z"),
    });
    expect(Option.isNone(sept)).toBe(true);
    expect(Option.isSome(oct)).toBe(true);
    expect(Option.isNone(covered)).toBe(true);
  });

  test("flags stale law mirror when age exceeds maxStaleDays", () => {
    const fresh = evaluateMirrorFreshness({
      lawRepo,
      latestCommittedAt: "2026-12-01T00:00:00Z",
      now: utc("2026-12-15T00:00:00Z"),
    });
    const stale = evaluateMirrorFreshness({
      lawRepo,
      latestCommittedAt: "2026-10-01T00:00:00Z",
      now: utc("2026-12-15T00:00:00Z"),
    });
    expect(Option.isNone(fresh)).toBe(true);
    expect(Option.isSome(stale)).toBe(true);
  });
});

describe("ticket formatting and deduplication", () => {
  const finding: LegislationFinding = {
    kind: "statute_changed",
    key: "statute:235/2004 Sb.:§ 47",
    title: "Legislation update: Zakon o DPH (235/2004 Sb.) § 47 changed",
    summary: "Pinned hash changed.",
    sourceUrl: "https://github.com/lexifina/czechia-law/blob/abc/sb/2004/235.md",
    upstreamRef: "abc:def",
    files: ["packages/core/src/engines/vat.ts"],
  };

  test("formats approval-needed ticket with Council instructions and markers", () => {
    const ticket = formatLegislationTicket(finding);
    expect(ticket.marker).toBe("<!-- kvitbit-legislation-watch:statute:235/2004 Sb.:§ 47 -->");
    expect(ticket.body).toContain("Council validation instructions");
    expect(ticket.body).toContain("packages/core/src/engines/vat.ts");
  });

  test("creates a new issue when absent, skips identical ref, and updates on new ref", async () => {
    const report: ScanReport = {
      scannedAt: "2026-12-08T12:00:00Z",
      lawRepoCommit: "abc",
      lawRepoCommittedAt: "2026-12-08T06:00:00Z",
      findings: [finding],
    };

    const createdCalls: Array<ReadonlyArray<string>> = [];
    await Effect.runPromise(
      publishLegislationTickets(
        report,
        (args) => {
          createdCalls.push(args);
          return Effect.succeed(args[0] === "api" ? "[[]]" : "");
        },
        "KvitBit/KvitBit",
      ),
    );
    expect(createdCalls.length).toBe(2);
    expect(createdCalls[1]?.[0]).toBe("issue");
    expect(createdCalls[1]?.[1]).toBe("create");

    const existingTicket = formatLegislationTicket(finding);
    const existingPayload = await Effect.runPromise(
      Schema.encodeEffect(IssuePagesJson)([[{ number: 99, body: existingTicket.body }]]),
    );

    const dedupCalls: Array<ReadonlyArray<string>> = [];
    await Effect.runPromise(
      publishLegislationTickets(
        report,
        (args) => {
          dedupCalls.push(args);
          return Effect.succeed(args[0] === "api" ? existingPayload : "");
        },
        "KvitBit/KvitBit",
      ),
    );
    expect(dedupCalls.length).toBe(1);

    const updatedCalls: Array<ReadonlyArray<string>> = [];
    await Effect.runPromise(
      publishLegislationTickets(
        {
          ...report,
          findings: [{ ...finding, upstreamRef: "xyz:999" }],
        },
        (args) => {
          updatedCalls.push(args);
          return Effect.succeed(args[0] === "api" ? existingPayload : "");
        },
        "KvitBit/KvitBit",
      ),
    );
    expect(updatedCalls.length).toBe(2);
    expect(updatedCalls[1]?.slice(0, 3)).toEqual(["issue", "edit", "99"]);
  });
});

describe("formal/legislation-manifest.json offline integrity", () => {
  test("decodes cleanly, has populated hashes, and every referenced Kvitbit file exists", async () => {
    const check = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const raw = yield* fs.readFileString("formal/legislation-manifest.json");
      const manifest = yield* Schema.decodeEffect(LegislationManifestJson)(raw);
      expect(manifest.statutes.length).toBeGreaterThanOrEqual(3);
      expect(manifest.epoForms.length).toBeGreaterThanOrEqual(4);
      for (const statute of manifest.statutes) {
        for (const section of statute.sections) {
          expect(section.sha256.length).toBe(64);
        }
      }
      for (const form of manifest.epoForms) {
        expect(form.xsdSha256.length).toBe(64);
      }
      for (const file of manifestFilePaths(manifest)) {
        const exists = yield* fs.exists(file);
        expect(exists).toBe(true);
      }
    }).pipe(Effect.provide(BunServices.layer));
    await Effect.runPromise(check);
  });
});
