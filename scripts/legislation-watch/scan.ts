#!/usr/bin/env bun
/**
 * Legislation and EPO XSD drift scanner for Kvitbit.
 *
 * Commands:
 * - default: fetches live lexifina/czechia-law and adisspr.mfcr.cz XSDs, compares against
 *   `formal/legislation-manifest.json`, and prints a JSON ScanReport to stdout.
 * - `--update`: refreshes hashes and commit SHA in `formal/legislation-manifest.json`.
 * - `--check-local`: offline integrity check asserting the manifest decodes and every
 *   referenced Kvitbit file exists on disk.
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  evaluateAnnualRollover,
  evaluateEpoDrift,
  evaluateMirrorFreshness,
  evaluateNextFormProbe,
  evaluateStatuteDrift,
  extractSection,
  type LegislationFinding,
  type LegislationManifest,
  LegislationManifestJson,
  manifestFilePaths,
  type ScanReport,
  ScanReportJson,
  sha256Hex,
  type TrackedEpoForm,
  type TrackedSection,
  type TrackedStatute,
} from "./manifest";

const MANIFEST_PATH = "formal/legislation-manifest.json";
const CRLF_RE = /\r\n/g;

class LegislationWatchError extends Schema.TaggedError<
  LegislationWatchError,
  { readonly brand: unique symbol }
>()("LegislationWatchError", { message: Schema.String }) {}

const GithubCommitJson = Schema.fromJsonString(
  Schema.Struct({
    sha: Schema.NonEmptyString,
    commit: Schema.Struct({
      committer: Schema.Struct({
        date: Schema.NonEmptyString,
      }),
    }),
  }),
);

const fetchText = Effect.fn("LegislationWatch.fetchText")(function* (url: string) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .get(url)
    .pipe(
      Effect.mapError((cause) =>
        LegislationWatchError.make({ message: `GET ${url} failed: ${String(cause)}` }),
      ),
    );
  if (response.status < 200 || response.status >= 300) {
    return yield* LegislationWatchError.make({
      message: `GET ${url} returned HTTP ${response.status}`,
    });
  }
  return yield* response.text.pipe(
    Effect.mapError((cause) =>
      LegislationWatchError.make({ message: `Read body ${url} failed: ${String(cause)}` }),
    ),
  );
});

const probeOptionalXsd = Effect.fn("LegislationWatch.probeOptionalXsd")(function* (url: string) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .get(url)
    .pipe(
      Effect.mapError((cause) =>
        LegislationWatchError.make({ message: `GET ${url} failed: ${String(cause)}` }),
      ),
    );
  if (response.status !== 200) return Option.none<string>();
  const body = yield* response.text.pipe(
    Effect.mapError((cause) =>
      LegislationWatchError.make({ message: `Read body ${url} failed: ${String(cause)}` }),
    ),
  );
  return Str.includes("<xs:schema")(body) ? Option.some(body) : Option.none<string>();
});

const fetchLawHead = Effect.fn("LegislationWatch.fetchLawHead")(function* (
  repo: string,
  branch: string,
) {
  const url = `https://api.github.com/repos/${repo}/commits/${branch}`;
  const raw = yield* fetchText(url);
  const parsed = yield* Schema.decodeEffect(GithubCommitJson)(raw).pipe(
    Effect.mapError((cause) =>
      LegislationWatchError.make({ message: `Invalid GitHub commit JSON: ${String(cause)}` }),
    ),
  );
  return { commit: parsed.sha, committedAt: parsed.commit.committer.date };
});

const readManifest = Effect.fn("LegislationWatch.readManifest")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs
    .readFileString(path)
    .pipe(
      Effect.mapError((cause) =>
        LegislationWatchError.make({ message: `Read ${path} failed: ${String(cause)}` }),
      ),
    );
  return yield* Schema.decodeEffect(LegislationManifestJson)(raw).pipe(
    Effect.mapError((cause) =>
      LegislationWatchError.make({ message: `Invalid manifest ${path}: ${String(cause)}` }),
    ),
  );
});

const checkLocalManifest = Effect.fn("LegislationWatch.checkLocal")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const manifest = yield* readManifest(path);
  const missing: Array<string> = [];
  for (const file of manifestFilePaths(manifest)) {
    const exists = yield* fs
      .exists(file)
      .pipe(
        Effect.mapError((cause) =>
          LegislationWatchError.make({ message: `Stat ${file} failed: ${String(cause)}` }),
        ),
      );
    if (!exists) missing.push(file);
  }
  if (missing.length > 0) {
    return yield* LegislationWatchError.make({
      message: `Manifest references missing files: ${Arr.join(missing, ", ")}`,
    });
  }
  yield* Console.log(
    `ok   ${path} (${manifest.statutes.length} statutes, ${manifest.epoForms.length} EPO forms)`,
  );
});

const runScan = Effect.fn("LegislationWatch.scan")(function* (path: string) {
  const manifest = yield* readManifest(path);
  const now = yield* DateTime.now;
  const head = yield* fetchLawHead(manifest.lawRepo.repo, manifest.lawRepo.branch);
  const findings: Array<LegislationFinding> = [];

  const stale = evaluateMirrorFreshness({
    lawRepo: manifest.lawRepo,
    latestCommittedAt: head.committedAt,
    now,
  });
  if (Option.isSome(stale)) findings.push(stale.value);

  for (const statute of manifest.statutes) {
    const url = `https://raw.githubusercontent.com/${manifest.lawRepo.repo}/${head.commit}/${statute.path}`;
    const markdown = yield* fetchText(url);
    findings.push(
      ...evaluateStatuteDrift({
        lawRepo: manifest.lawRepo,
        statute,
        markdown,
        newCommit: head.commit,
      }),
    );
  }

  for (const form of manifest.epoForms) {
    const xsd = yield* fetchText(form.xsdUrl);
    const drift = evaluateEpoDrift({ form, xsdText: xsd });
    if (Option.isSome(drift)) findings.push(drift.value);
  }

  for (const probe of manifest.probeNextForms) {
    const xsd = yield* probeOptionalXsd(probe.xsdUrl);
    const found = evaluateNextFormProbe({ probe, xsdText: xsd });
    if (Option.isSome(found)) findings.push(found.value);
  }

  const rollover = evaluateAnnualRollover({ annual: manifest.annualConstants, now });
  if (Option.isSome(rollover)) findings.push(rollover.value);

  const report: ScanReport = {
    scannedAt: DateTime.formatIso(now),
    lawRepoCommit: head.commit,
    lawRepoCommittedAt: head.committedAt,
    findings,
  };
  const encoded = yield* Schema.encodeEffect(ScanReportJson)(report).pipe(
    Effect.mapError((cause) =>
      LegislationWatchError.make({ message: `Encode report failed: ${String(cause)}` }),
    ),
  );
  yield* Console.log(encoded);
});

const refreshStatutes = Effect.fn("LegislationWatch.refreshStatutes")(function* (
  manifest: LegislationManifest,
  commit: string,
) {
  const updatedStatutes: Array<TrackedStatute> = [];
  for (const statute of manifest.statutes) {
    const url = `https://raw.githubusercontent.com/${manifest.lawRepo.repo}/${commit}/${statute.path}`;
    const markdown = yield* fetchText(url);
    const updatedSections: Array<TrackedSection> = [];
    for (const section of statute.sections) {
      const extracted = extractSection({ markdown, section: section.section });
      if (Option.isNone(extracted)) {
        return yield* LegislationWatchError.make({
          message: `Cannot refresh: ${statute.path} is missing ${section.section}`,
        });
      }
      updatedSections.push({ ...section, sha256: sha256Hex(extracted.value) });
    }
    updatedStatutes.push({ ...statute, sections: updatedSections });
  }
  return updatedStatutes;
});

const runUpdate = Effect.fn("LegislationWatch.update")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const manifest = yield* readManifest(path);
  const head = yield* fetchLawHead(manifest.lawRepo.repo, manifest.lawRepo.branch);
  const updatedStatutes = yield* refreshStatutes(manifest, head.commit);
  const updatedForms: Array<TrackedEpoForm> = [];
  for (const form of manifest.epoForms) {
    const xsd = yield* fetchText(form.xsdUrl);
    updatedForms.push({ ...form, xsdSha256: sha256Hex(Str.replace(CRLF_RE, "\n")(xsd)) });
  }
  const next: LegislationManifest = {
    ...manifest,
    lawRepo: { ...manifest.lawRepo, commit: head.commit, committedAt: head.committedAt },
    statutes: updatedStatutes,
    epoForms: updatedForms,
  };
  const encoded = yield* Schema.encodeEffect(LegislationManifestJson)(next).pipe(
    Effect.mapError((cause) =>
      LegislationWatchError.make({ message: `Encode manifest failed: ${String(cause)}` }),
    ),
  );
  yield* fs
    .writeFileString(path, `${encoded}\n`)
    .pipe(
      Effect.mapError((cause) =>
        LegislationWatchError.make({ message: `Write ${path} failed: ${String(cause)}` }),
      ),
    );
  yield* Console.log(`Updated ${path} to ${manifest.lawRepo.repo}@${head.commit}`);
});

const program = Effect.gen(function* () {
  const flag = process.argv[2];
  if (flag === "--check-local") {
    return yield* checkLocalManifest(MANIFEST_PATH);
  }
  if (flag === "--update") {
    return yield* runUpdate(MANIFEST_PATH);
  }
  return yield* runScan(MANIFEST_PATH);
});

if (import.meta.main) {
  BunRuntime.runMain(program.pipe(Effect.provide([BunServices.layer, FetchHttpClient.layer])));
}
