import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export const LawRepoConfig = Schema.Struct({
  repo: Schema.NonEmptyString,
  branch: Schema.NonEmptyString,
  commit: Schema.NonEmptyString,
  committedAt: Schema.NonEmptyString,
  maxStaleDays: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type LawRepoConfig = typeof LawRepoConfig.Type;

export const TrackedSection = Schema.Struct({
  section: Schema.NonEmptyString,
  sha256: Schema.String,
  reason: Schema.NonEmptyString,
  files: Schema.Array(Schema.NonEmptyString),
});
export type TrackedSection = typeof TrackedSection.Type;

export const TrackedStatute = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  path: Schema.NonEmptyString,
  sections: Schema.Array(TrackedSection),
});
export type TrackedStatute = typeof TrackedStatute.Type;

export const TrackedEpoForm = Schema.Struct({
  code: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  xsdUrl: Schema.NonEmptyString,
  structureUrl: Schema.NonEmptyString,
  verzePis: Schema.NonEmptyString,
  xsdSha256: Schema.String,
  files: Schema.Array(Schema.NonEmptyString),
});
export type TrackedEpoForm = typeof TrackedEpoForm.Type;

export const ProbedEpoForm = Schema.Struct({
  code: Schema.NonEmptyString,
  xsdUrl: Schema.NonEmptyString,
  reason: Schema.NonEmptyString,
  files: Schema.Array(Schema.NonEmptyString),
});
export type ProbedEpoForm = typeof ProbedEpoForm.Type;

export const AnnualConstantsConfig = Schema.Struct({
  latestCoveredYear: Schema.Int.check(Schema.isGreaterThan(2020)),
  rolloverCheckMonth: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
  description: Schema.NonEmptyString,
  files: Schema.Array(Schema.NonEmptyString),
});
export type AnnualConstantsConfig = typeof AnnualConstantsConfig.Type;

export const LegislationManifest = Schema.Struct({
  version: Schema.Literal(1),
  lawRepo: LawRepoConfig,
  statutes: Schema.Array(TrackedStatute),
  epoForms: Schema.Array(TrackedEpoForm),
  probeNextForms: Schema.Array(ProbedEpoForm),
  annualConstants: AnnualConstantsConfig,
});
export type LegislationManifest = typeof LegislationManifest.Type;

export const FindingKind = Schema.Literals([
  "statute_changed",
  "statute_section_missing",
  "epo_xsd_changed",
  "epo_new_form_available",
  "annual_rollover_needed",
  "mirror_stale",
]);
export type FindingKind = typeof FindingKind.Type;

export const LegislationFinding = Schema.Struct({
  kind: FindingKind,
  key: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
  sourceUrl: Schema.NonEmptyString,
  upstreamRef: Schema.NonEmptyString,
  files: Schema.Array(Schema.NonEmptyString),
});
export type LegislationFinding = typeof LegislationFinding.Type;

export const ScanReport = Schema.Struct({
  scannedAt: Schema.NonEmptyString,
  lawRepoCommit: Schema.NonEmptyString,
  lawRepoCommittedAt: Schema.NonEmptyString,
  findings: Schema.Array(LegislationFinding),
});
export type ScanReport = typeof ScanReport.Type;

export const LegislationManifestJson = Schema.fromJsonString(LegislationManifest, { space: 2 });
export const ScanReportJson = Schema.fromJsonString(ScanReport, { space: 2 });

export const sha256Hex = (text: string): string =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex");

const HEADING_RE = /^(#{1,6})\s+/;
const CRLF_RE = /\r\n/g;

const headingLevel = (line: string): number => {
  const match = HEADING_RE.exec(line);
  return match?.[1]?.length ?? 0;
};

const isSectionHeading = (line: string, section: string): boolean => {
  const level = headingLevel(line);
  if (level === 0) return false;
  const heading = Str.trim(Str.slice(level)(line));
  return heading === section || Str.startsWith(`${section} `)(heading);
};

/**
 * Extracts a single `### § ...` block from a lexifina/czechia-law Markdown file,
 * normalized to LF line endings with trailing whitespace stripped.
 */
export const extractSection = (input: {
  readonly markdown: string;
  readonly section: string;
}): Option.Option<string> => {
  const lines = Str.split("\n")(Str.replace(CRLF_RE, "\n")(input.markdown));
  const start = Arr.findFirstIndex(lines, (line) => isSectionHeading(line, input.section));
  if (Option.isNone(start)) return Option.none();
  const startIndex = start.value;
  const startLevel = headingLevel(lines[startIndex] ?? "");
  const collected: Array<string> = [];
  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (i > startIndex) {
      const level = headingLevel(line);
      if (level > 0 && level <= startLevel) break;
    }
    collected.push(Str.trimEnd(line));
  }
  return Option.some(Str.trim(Arr.join(collected, "\n")));
};

export const evaluateStatuteDrift = (input: {
  readonly lawRepo: LawRepoConfig;
  readonly statute: TrackedStatute;
  readonly markdown: string;
  readonly newCommit: string;
}): ReadonlyArray<LegislationFinding> => {
  const { lawRepo, statute, markdown, newCommit } = input;
  const sourceUrl = `https://github.com/${lawRepo.repo}/blob/${newCommit}/${statute.path}`;
  return Arr.getSomes(
    Arr.map(statute.sections, (entry): Option.Option<LegislationFinding> => {
      const extracted = extractSection({ markdown, section: entry.section });
      if (Option.isNone(extracted)) {
        return Option.some({
          kind: "statute_section_missing" as const,
          key: `statute:${statute.id}:${entry.section}`,
          title: `Legislation watch: ${statute.id} ${entry.section} missing in upstream mirror`,
          summary: `Section ${entry.section} (${entry.reason}) was not found in ${statute.path} at ${newCommit}. Check whether it was repealed, renumbered, or reformatted.`,
          sourceUrl,
          upstreamRef: newCommit,
          files: entry.files,
        });
      }
      const digest = sha256Hex(extracted.value);
      if (digest === entry.sha256) return Option.none();
      const shortSha = Str.slice(0, 10)(newCommit);
      const diffUrl = `https://github.com/${lawRepo.repo}/compare/${lawRepo.commit}...${newCommit}`;
      return Option.some({
        kind: "statute_changed" as const,
        key: `statute:${statute.id}:${entry.section}`,
        title: `Legislation update: ${statute.name} (${statute.id}) ${entry.section} changed`,
        summary: `Pinned hash ${Str.slice(0, 12)(entry.sha256)} changed to ${Str.slice(0, 12)(digest)} at ${shortSha}. Reason tracked: ${entry.reason}. Diff: ${diffUrl}`,
        sourceUrl,
        upstreamRef: `${newCommit}:${digest}`,
        files: entry.files,
      });
    }),
  );
};

export const evaluateEpoDrift = (input: {
  readonly form: TrackedEpoForm;
  readonly xsdText: string;
}): Option.Option<LegislationFinding> => {
  const { form, xsdText } = input;
  const digest = sha256Hex(Str.replace(CRLF_RE, "\n")(xsdText));
  if (digest === form.xsdSha256) return Option.none();
  return Option.some({
    kind: "epo_xsd_changed",
    key: `epo-xsd:${form.code}`,
    title: `EPO XSD update: ${form.code} schema changed`,
    summary: `Live XSD at ${form.xsdUrl} changed hash from ${Str.slice(0, 12)(form.xsdSha256)} to ${Str.slice(0, 12)(digest)} (pinned verzePis ${form.verzePis}). Check structure page ${form.structureUrl} for field or version changes.`,
    sourceUrl: form.structureUrl,
    upstreamRef: digest,
    files: form.files,
  });
};

export const evaluateNextFormProbe = (input: {
  readonly probe: ProbedEpoForm;
  readonly xsdText: Option.Option<string>;
}): Option.Option<LegislationFinding> => {
  const { probe, xsdText } = input;
  if (Option.isNone(xsdText)) return Option.none();
  const digest = sha256Hex(Str.replace(CRLF_RE, "\n")(xsdText.value));
  return Option.some({
    kind: "epo_new_form_available",
    key: `epo-new-form:${probe.code}`,
    title: `EPO new form published: ${probe.code}`,
    summary: `Financni sprava published ${probe.code} at ${probe.xsdUrl} (sha256 ${Str.slice(0, 12)(digest)}). ${probe.reason}`,
    sourceUrl: probe.xsdUrl,
    upstreamRef: digest,
    files: probe.files,
  });
};

export const evaluateAnnualRollover = (input: {
  readonly annual: AnnualConstantsConfig;
  readonly now: DateTime.Utc;
}): Option.Option<LegislationFinding> => {
  const { annual, now } = input;
  const parts = DateTime.toPartsUtc(now);
  const targetYear = parts.year + 1;
  if (parts.month < annual.rolloverCheckMonth || annual.latestCoveredYear >= targetYear) {
    return Option.none();
  }
  return Option.some({
    kind: "annual_rollover_needed",
    key: `annual-rollover:${targetYear}`,
    title: `Annual tax constants needed for ${targetYear}`,
    summary: `Annual constants currently cover up to ${annual.latestCoveredYear}, and ${targetYear} decrees are due (${annual.description}). Verify the ${targetYear} Czech Government Decrees on average wage and minimum wage and add ${targetYear} rows.`,
    sourceUrl: "https://www.e-sbirka.cz/",
    upstreamRef: String(targetYear),
    files: annual.files,
  });
};

const MS_PER_DAY = 86_400_000;

export const evaluateMirrorFreshness = (input: {
  readonly lawRepo: LawRepoConfig;
  readonly latestCommittedAt: string;
  readonly now: DateTime.Utc;
}): Option.Option<LegislationFinding> => {
  const { lawRepo, latestCommittedAt, now } = input;
  const parsed = DateTime.make(latestCommittedAt);
  if (Option.isNone(parsed)) return Option.none();
  const ageDays = Math.floor(
    (DateTime.toEpochMillis(now) - DateTime.toEpochMillis(parsed.value)) / MS_PER_DAY,
  );
  if (ageDays <= lawRepo.maxStaleDays) return Option.none();
  return Option.some({
    kind: "mirror_stale",
    key: `mirror-stale:${lawRepo.repo}`,
    title: `Legislation mirror stale: ${lawRepo.repo} (${ageDays} days old)`,
    summary: `The latest commit on ${lawRepo.repo}@${lawRepo.branch} is from ${latestCommittedAt} (${ageDays} days ago, threshold ${lawRepo.maxStaleDays} days). Verify whether the e-Sbirka mirror stopped syncing.`,
    sourceUrl: `https://github.com/${lawRepo.repo}`,
    upstreamRef: latestCommittedAt,
    files: ["formal/legislation-manifest.json"],
  });
};

export const manifestFilePaths = (manifest: LegislationManifest): ReadonlyArray<string> =>
  Arr.dedupe([
    ...Arr.flatMap(manifest.statutes, (statute) =>
      Arr.flatMap(statute.sections, (section) => section.files),
    ),
    ...Arr.flatMap(manifest.epoForms, (form) => form.files),
    ...Arr.flatMap(manifest.probeNextForms, (probe) => probe.files),
    ...manifest.annualConstants.files,
  ]);
