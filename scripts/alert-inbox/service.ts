/**
 * Stateless pure-Effect v4 alert poller for `alerts@kvitbit.com` GCS archive objects.
 *
 * - Lists raw `.eml` objects under `gs://<bucket>/inbound/alerts/` (failing explicitly on
 *   missing `gcloud`, missing buckets, or permissions errors; only returning empty when the
 *   bucket is confirmed reachable).
 * - Cryptographically verifies RFC 6376 / RFC 8301 / RFC 8463 DKIM signatures against an
 *   explicit sender-domain allowlist (`DEFAULT_ALLOWED_DOMAINS`), passing only verified
 *   header instances (including top-level MIME headers) and verified body bytes to formatting.
 * - Holds no state: the caller (the `kvitbit-alert-inbox` T3 workflow) passes the known
 *   terminal objects, dispatched dedup keys, pending retries and fairness turn on stdin, and
 *   persists the returned outcome. The pass dedups against that state and within itself.
 */

import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type DkimVerified, DnsTxtResolverLive, verifyAlertDkim } from "./dkim";
import { formatVerifiedAlert, renderVerifiedAlertBodyText, type VerifiedAlert } from "./format";
import { exportLegacySqlite, type LegacyAlertKeys } from "./legacy";

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Fn.flow(encodeJsonValue, Result.getOrThrow);

const cleanPrefixPattern = /^\/+/;
const lineBreakPattern = /\r?\n/;
const oneOrMorePattern = /One or more URLs matched no objects/i;
const byHashPattern = /(?:^|\/)by-hash\/([a-f0-9]{32})\//i;
const mainPattern = /^[1-9][0-9]*$/;
const trailingDotPattern = /\.$/;

const DEFAULT_ALERT_BUCKET = "kvitbit-prod-mail-archive-prod";
const DEFAULT_ALERT_PREFIX = "inbound/alerts/";
export const DEFAULT_ALLOWED_DOMAINS = [
  "google.com",
  "posthog.com",
  "neon.tech",
  "resend.com",
  "github.com",
  "spaceship.com",
  "wedos.com",
  "nic.cz",
  "blacksmith.sh",
] as const;

const ALLOWED_GITHUB_NOTIFICATION_REASONS: ReadonlySet<string> = new Set([
  "security_alert",
  "ci_activity",
]);
const GITHUB_REPO_THREAD_MESSAGE_ID = /\/(?:issues?|pull|discussions?|commit)\//i;

export const checkGitHubLoopGuard = (verified: DkimVerified): string | null => {
  if (verified.matchedAllowedDomain !== "github.com") {
    return null;
  }
  if (Str.toLowerCase(verified.fromAddress) !== "notifications@github.com") {
    return null;
  }
  if (
    verified.signedMessageId !== undefined &&
    GITHUB_REPO_THREAD_MESSAGE_ID.test(verified.signedMessageId)
  ) {
    return "Rejected GitHub issue/PR/discussion notification to prevent alert feedback loop";
  }
  if (
    verified.signedGithubReason !== undefined &&
    ALLOWED_GITHUB_NOTIFICATION_REASONS.has(verified.signedGithubReason)
  ) {
    return null;
  }
  return "Rejected GitHub repository notification mail (only security_alert and ci_activity notifications are accepted from notifications@github.com)";
};

const TRANSACTIONAL_SUBJECT_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:invited to join|invitation to join|you['’]?ve been invited|you are invited|accept(?:ing)? your invite|team invite|organization invite)\b/i,
  /\b(?:verify your email|confirm your email|email verification|verify your address|confirm your account|activate your account)\b/i,
  /\b(?:reset your password|password reset|forgot your password|recover your password|change your password)\b/i,
  /\b(?:sign[- ]?in code|login code|verification code|one[- ]?time (?:code|passcode|password)|security code|magic link|sign[- ]?in link|log[- ]?in link|confirm your sign[- ]?in)\b/i,
  /\b(?:welcome (?:to|aboard|back)|you['’]?re in|you are in|saved you a seat|get(?:ting)? started|quick[- ]?start|tips to get started|how to get the most out of|show you around|thanks for signing up|thank you for signing up|your account (?:has been|is) created)\b/i,
  /\b(?:your receipt|payment receipt|receipt from|receipt for|thank you for your payment|order confirmation)\b/i,
];

const ONBOARDING_BODY_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:your team saved you a seat|someone invited you to|show you around|welcome aboard|thanks for signing up|thank you for signing up)\b/i,
  /\butm_campaign=(?:onboarding|welcome|activation|drip|newsletter|marketing|product[-_]?updates?)\b/i,
  /\/messaging-preferences\//i,
];

const MARKETING_SENDER_HEADER_PATTERN = /^\s*"?[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+at\s+[A-Z]/;
const MARKETING_SENDER_LOCAL_PART_PATTERN = /^(?:marketing|newsletter|growth|community|founders)@/i;

export const checkTransactionalMailGuard = (verified: DkimVerified): string | null => {
  const subject = verified.signedSubject;
  if (
    subject !== undefined &&
    subject.length > 0 &&
    Arr.some(TRANSACTIONAL_SUBJECT_PATTERNS, (pattern) => pattern.test(subject))
  ) {
    return `Rejected account/transactional email (${verified.matchedAllowedDomain}): not an operational alert`;
  }
  if (
    MARKETING_SENDER_HEADER_PATTERN.test(verified.fromHeader) ||
    MARKETING_SENDER_LOCAL_PART_PATTERN.test(verified.fromAddress)
  ) {
    return `Rejected onboarding/marketing email (${verified.matchedAllowedDomain}): lifecycle/marketing sender`;
  }
  const renderedBody = renderVerifiedAlertBodyText(verified);
  const rawBody = Buffer.from(verified.verifiedBodyBytes).toString("utf8");
  if (
    Arr.some(
      ONBOARDING_BODY_PATTERNS,
      (pattern) => pattern.test(renderedBody) || pattern.test(rawBody),
    )
  ) {
    return `Rejected onboarding/marketing email (${verified.matchedAllowedDomain}): not an operational alert`;
  }
  return null;
};

const checkAlertPolicyGuards = (verified: DkimVerified): string | null =>
  checkGitHubLoopGuard(verified) ?? checkTransactionalMailGuard(verified);

export class AlertInboxError extends Schema.TaggedError<
  AlertInboxError,
  { readonly brand: unique symbol }
>()("AlertInboxError", {
  reason: Schema.String,
}) {}

export interface AlertBucketService {
  readonly listObjects: (
    bucket: string,
    prefix: string,
  ) => Effect.Effect<ReadonlyArray<string>, AlertInboxError>;
  readonly downloadObject: (
    bucket: string,
    objectKey: string,
  ) => Effect.Effect<Uint8Array, AlertInboxError>;
}

export class AlertBucket extends Context.Service<AlertBucket, AlertBucketService>()(
  "kvitbit/scripts/alert-inbox/service/AlertBucket",
) {}
export type SubprocessRunner = (
  cmd: ReadonlyArray<string>,
  stdinBytes?: Uint8Array,
) => Effect.Effect<Uint8Array, AlertInboxError>;

const runSubprocessLive: SubprocessRunner = Effect.fn("AlertInbox.runSubprocess")(
  function* (cmd, stdinBytes) {
    const failed = (cause: unknown) =>
      AlertInboxError.make({ reason: cause instanceof Error ? cause.message : String(cause) });
    const proc = yield* Effect.try({
      try: () =>
        Bun.spawn([...cmd], {
          stdin: stdinBytes !== undefined ? new Response(stdinBytes) : "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      catch: failed,
    });
    const [stdoutBuf, stderrBuf, exitCode] = yield* Effect.all(
      [
        Effect.tryPromise({ try: () => new Response(proc.stdout).arrayBuffer(), catch: failed }),
        Effect.tryPromise({ try: () => new Response(proc.stderr).arrayBuffer(), catch: failed }),
        Effect.tryPromise({ try: () => proc.exited, catch: failed }),
      ],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) {
      const stderrText = Str.trim(Buffer.from(stderrBuf).toString("utf8"));
      return yield* AlertInboxError.make({
        reason: `${cmd[0]} exited ${exitCode}: ${stderrText === "" ? "unknown error" : stderrText}`,
      });
    }
    return new Uint8Array(stdoutBuf);
  },
);

export function makeGcloudAlertBucket(run: SubprocessRunner): AlertBucketService {
  return {
    listObjects: Effect.fn("AlertInbox.listObjects")((bucket, prefix) => {
      const cleanPrefix = Str.replace(cleanPrefixPattern, "")(prefix);
      const uri = `gs://${bucket}/${cleanPrefix}`;
      return run(["gcloud", "storage", "ls", "--recursive", uri]).pipe(
        Effect.map((buf) => {
          const prefixUri = `gs://${bucket}/`;
          return Arr.map(
            Arr.filter(
              Arr.map(Str.split(Buffer.from(buf).toString("utf8"), lineBreakPattern), (line) =>
                Str.trim(line),
              ),
              (line) => Str.startsWith(prefixUri)(line) && Str.endsWith(".eml")(line),
            ),
            (line) => Str.slice(prefixUri.length)(line),
          ).sort(Order.String);
        }),
        Effect.catchIf(
          (err) => oneOrMorePattern.test(err.reason),
          (listErr) =>
            // Confirm the bucket itself actually exists before treating no-match as an empty prefix.
            run([
              "gcloud",
              "storage",
              "buckets",
              "describe",
              `gs://${bucket}`,
              "--format=value(name)",
            ]).pipe(
              Effect.as<ReadonlyArray<string>>([]),
              Effect.mapError((bucketErr) =>
                AlertInboxError.make({
                  reason: `Unable to verify bucket '${bucket}' after empty listing (${listErr.reason}): ${bucketErr.reason}`,
                }),
              ),
            ),
        ),
      );
    }),
    downloadObject: (bucket, objectKey) =>
      run(["gcloud", "storage", "cat", `gs://${bucket}/${objectKey}`]),
  };
}

const GcloudAlertBucketLive: Layer.Layer<AlertBucket> = Layer.succeed(
  AlertBucket,
  makeGcloudAlertBucket(runSubprocessLive),
);

const BASE_RETRY_DELAY_MS = 5 * 60 * 1000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

const extractDeliveryHash = (objectKey: string, rawBytes: Uint8Array): string => {
  const match = Option.getOrNull(Str.match(byHashPattern)(objectKey));
  if (match?.[1] !== undefined && match?.[1] !== "") return Str.toLowerCase(match[1]);
  return Str.slice(0, 32)(createHash("sha256").update(rawBytes).digest("hex"));
};

const computeAuthenticatedDedupKey = (
  deliveryHash: string,
  signedMessageId: string | undefined,
): string => {
  if (signedMessageId !== undefined && signedMessageId.length > 0) {
    return Str.slice(0, 32)(createHash("sha256").update(signedMessageId).digest("hex"));
  }
  return deliveryHash;
};

const computeNextRetryIso = (nowMs: number, priorAttempts: number): string => {
  const exponent = Math.min(Math.max(priorAttempts, 0), 4);
  const delayMs = Math.min(BASE_RETRY_DELAY_MS * 2 ** exponent, MAX_RETRY_DELAY_MS);
  return DateTime.formatIso(DateTime.makeUnsafe(nowMs + delayMs));
};

const SchedulerQueue = Schema.Literals(["fresh", "retry"]);
type SchedulerQueue = typeof SchedulerQueue.Type;

const PendingRetry = Schema.Struct({
  objectKey: Schema.String,
  attemptCount: Schema.Finite,
  nextRetryAt: Schema.String,
});
type PendingRetry = typeof PendingRetry.Type;

const StringList = Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([])));

/** Caller-owned state; unknown keys (such as the workflow's migration flag) are ignored. */
export const AlertPollState = Schema.Struct({
  lastScheduledQueue: Schema.NullOr(SchedulerQueue).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  knownObjects: StringList,
  knownDeliveryHashes: StringList,
  knownDedupKeys: StringList,
  knownMessageIds: StringList,
  pendingRetries: Schema.Array(PendingRetry).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type AlertPollState = typeof AlertPollState.Type;

export const EMPTY_ALERT_POLL_STATE: AlertPollState = {
  lastScheduledQueue: null,
  knownObjects: [],
  knownDeliveryHashes: [],
  knownDedupKeys: [],
  knownMessageIds: [],
  pendingRetries: [],
};

interface QueuedCandidate {
  readonly objectKey: string;
  readonly attemptCount: number;
  readonly queue: SchedulerQueue;
}

/** Alternates `primary` and `secondary` items, continuing with whichever queue remains. */
const interleave = <A>(
  primary: ReadonlyArray<A>,
  secondary: ReadonlyArray<A>,
  limit: number,
): ReadonlyArray<A> => {
  const merged: Array<A> = [];
  const longest = Math.max(primary.length, secondary.length);
  for (let i = 0; i < longest; i += 1) {
    merged.push(...primary.slice(i, i + 1), ...secondary.slice(i, i + 1));
  }
  return merged.slice(0, limit);
};

const selectFairBatch = (
  fresh: ReadonlyArray<QueuedCandidate>,
  dueRetries: ReadonlyArray<QueuedCandidate>,
  lastScheduledQueue: SchedulerQueue | null,
  maxPerPass: number,
): {
  readonly batch: ReadonlyArray<QueuedCandidate>;
  readonly nextLastScheduledQueue: SchedulerQueue | null;
} => {
  if (fresh.length === 0 && dueRetries.length === 0) {
    return { batch: [], nextLastScheduledQueue: null };
  }
  if (fresh.length === 0) {
    return { batch: dueRetries.slice(0, maxPerPass), nextLastScheduledQueue: "retry" };
  }
  if (dueRetries.length === 0) {
    return { batch: fresh.slice(0, maxPerPass), nextLastScheduledQueue: "fresh" };
  }

  // Alternate starting queue whenever both queues have ready work so neither fresh arrivals nor
  // due retries can starve, even when maxPerPass === 1.
  const startWith: SchedulerQueue = lastScheduledQueue === "fresh" ? "retry" : "fresh";
  const primary = startWith === "fresh" ? fresh : dueRetries;
  const secondary = startWith === "fresh" ? dueRetries : fresh;
  return { batch: interleave(primary, secondary, maxPerPass), nextLastScheduledQueue: startWith };
};

const retryOrder: Order.Order<PendingRetry> = Order.combineAll([
  Order.mapInput(Order.String, (retry: PendingRetry) => retry.nextRetryAt),
  Order.mapInput(Order.Number, (retry: PendingRetry) => retry.attemptCount),
  Order.mapInput(Order.String, (retry: PendingRetry) => retry.objectKey),
]);

const planCandidates = (
  objectKeys: ReadonlyArray<string>,
  state: AlertPollState,
  nowIso: string,
): {
  readonly fresh: ReadonlyArray<QueuedCandidate>;
  readonly dueRetries: ReadonlyArray<QueuedCandidate>;
} => {
  const listed = new Set(objectKeys);
  const terminal = new Set(state.knownObjects);
  const pending = new Map(Arr.map(state.pendingRetries, (retry) => [retry.objectKey, retry]));
  const fresh = Arr.filterMap(objectKeys, (objectKey) =>
    terminal.has(objectKey) || pending.has(objectKey)
      ? Result.failVoid
      : Result.succeed<QueuedCandidate>({ objectKey, attemptCount: 0, queue: "fresh" }),
  );
  const dueRetries = Arr.map(
    Arr.sort(
      Arr.filter(
        Array.from(pending.values()),
        (retry) =>
          listed.has(retry.objectKey) &&
          !terminal.has(retry.objectKey) &&
          retry.nextRetryAt <= nowIso,
      ),
      retryOrder,
    ),
    (retry): QueuedCandidate => ({
      objectKey: retry.objectKey,
      attemptCount: retry.attemptCount,
      queue: "retry",
    }),
  );
  return { fresh, dueRetries };
};

export type DuplicateMatch = "delivery_hash" | "dedup_key" | "message_id";

export interface AlertPollOptions {
  readonly bucket: string;
  readonly prefix: string;
  readonly allowedDomains: ReadonlyArray<string>;
  readonly maxPerPass: number;
  readonly state: AlertPollState;
}

export interface AlertPollResult {
  readonly scanned: number;
  readonly alerts: ReadonlyArray<VerifiedAlert>;
  readonly duplicates: ReadonlyArray<{
    readonly objectKey: string;
    readonly deliveryHash: string;
    readonly matchedBy: DuplicateMatch;
    readonly dedupKey: string | null;
  }>;
  readonly rejected: ReadonlyArray<{
    readonly objectKey: string;
    readonly deliveryHash: string | null;
    readonly reason: string;
  }>;
  readonly failures: ReadonlyArray<{
    readonly objectKey: string;
    readonly reason: string;
    readonly attemptCount: number;
    readonly nextRetryAt: string;
  }>;
  readonly nextLastScheduledQueue: SchedulerQueue | null;
}

type CandidateOutcome =
  | { readonly _tag: "Alert"; readonly alert: VerifiedAlert; readonly messageId: string | null }
  | {
      readonly _tag: "Duplicate";
      readonly deliveryHash: string;
      readonly matchedBy: DuplicateMatch;
      readonly dedupKey: string | null;
    }
  | { readonly _tag: "Rejected"; readonly deliveryHash: string; readonly reason: string }
  | { readonly _tag: "Retry"; readonly reason: string };

/** Keys already dispatched, seeded from caller state and grown as this pass accepts alerts. */
interface SeenKeys {
  readonly deliveryHashes: Set<string>;
  readonly dedupKeys: Set<string>;
  readonly messageIds: Set<string>;
}

const authenticatedDuplicate = (
  seen: SeenKeys,
  dedupKey: string,
  messageId: string | undefined,
): DuplicateMatch | null => {
  if (seen.dedupKeys.has(dedupKey)) return "dedup_key";
  if (messageId !== undefined && messageId !== "" && seen.messageIds.has(messageId)) {
    return "message_id";
  }
  return null;
};

const classifyCandidate = Effect.fn("AlertInbox.classifyCandidate")(function* (
  objectKey: string,
  options: AlertPollOptions,
  seen: SeenKeys,
) {
  const bucketSvc = yield* AlertBucket;
  const raw = yield* Effect.result(bucketSvc.downloadObject(options.bucket, objectKey));
  if (Result.isFailure(raw)) {
    return { _tag: "Retry", reason: raw.failure.reason } satisfies CandidateOutcome;
  }
  // The delivery hash covers the wire bytes, so it is safe to dedup on before DKIM.
  const deliveryHash = extractDeliveryHash(objectKey, raw.success);
  if (seen.deliveryHashes.has(deliveryHash)) {
    return {
      _tag: "Duplicate",
      deliveryHash,
      matchedBy: "delivery_hash",
      dedupKey: null,
    } satisfies CandidateOutcome;
  }
  const dkim = yield* verifyAlertDkim(raw.success, options.allowedDomains);
  if (dkim._tag === "DkimTransientError") {
    return { _tag: "Retry", reason: dkim.reason } satisfies CandidateOutcome;
  }
  const rejection = dkim._tag === "DkimRejected" ? dkim.reason : checkAlertPolicyGuards(dkim);
  if (dkim._tag === "DkimRejected" || rejection !== null) {
    return {
      _tag: "Rejected",
      deliveryHash,
      reason: rejection ?? dkim._tag,
    } satisfies CandidateOutcome;
  }
  return classifyVerified(objectKey, options.bucket, deliveryHash, dkim, seen);
});

const classifyVerified = (
  objectKey: string,
  bucket: string,
  deliveryHash: string,
  verified: DkimVerified,
  seen: SeenKeys,
): CandidateOutcome => {
  const dedupKey = computeAuthenticatedDedupKey(deliveryHash, verified.signedMessageId);
  const matchedBy = authenticatedDuplicate(seen, dedupKey, verified.signedMessageId);
  if (matchedBy !== null) {
    return { _tag: "Duplicate", deliveryHash, matchedBy, dedupKey };
  }
  const alert = formatVerifiedAlert({
    verified,
    objectKey,
    archiveUri: `gs://${bucket}/${objectKey}`,
    deliveryHash,
    dedupKey,
  });
  return { _tag: "Alert", alert, messageId: verified.signedMessageId ?? null };
};

const recordSeen = (seen: SeenKeys, outcome: CandidateOutcome): void => {
  if (outcome._tag === "Duplicate") {
    seen.deliveryHashes.add(outcome.deliveryHash);
    return;
  }
  if (outcome._tag !== "Alert") return;
  seen.deliveryHashes.add(outcome.alert.deliveryHash);
  seen.dedupKeys.add(outcome.alert.dedupKey);
  if (outcome.messageId !== null && outcome.messageId !== "")
    seen.messageIds.add(outcome.messageId);
};

/**
 * One stateless poll pass. Objects in `state.knownObjects` are terminal; retries run once their
 * `nextRetryAt` is due. An alert is deduped against caller state and earlier alerts of the pass.
 */
export const runAlertPollPass = Effect.fn("AlertInbox.runAlertPollPass")(function* (
  options: AlertPollOptions,
) {
  const bucketSvc = yield* AlertBucket;
  const startedMs = yield* Clock.currentTimeMillis;
  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(startedMs));
  const objectKeys = yield* bucketSvc.listObjects(options.bucket, options.prefix);
  const { fresh, dueRetries } = planCandidates(objectKeys, options.state, nowIso);
  const { batch, nextLastScheduledQueue } = selectFairBatch(
    fresh,
    dueRetries,
    options.state.lastScheduledQueue,
    options.maxPerPass,
  );
  const seen: SeenKeys = {
    deliveryHashes: new Set(options.state.knownDeliveryHashes),
    dedupKeys: new Set(options.state.knownDedupKeys),
    messageIds: new Set(options.state.knownMessageIds),
  };
  const alerts: Array<VerifiedAlert> = [];
  const duplicates: Array<AlertPollResult["duplicates"][number]> = [];
  const rejected: Array<AlertPollResult["rejected"][number]> = [];
  const failures: Array<AlertPollResult["failures"][number]> = [];

  for (const candidate of batch) {
    const { objectKey } = candidate;
    const outcome = yield* classifyCandidate(objectKey, options, seen);
    recordSeen(seen, outcome);
    if (outcome._tag === "Alert") {
      alerts.push(outcome.alert);
    } else if (outcome._tag === "Duplicate") {
      const { deliveryHash, matchedBy, dedupKey } = outcome;
      duplicates.push({ objectKey, deliveryHash, matchedBy, dedupKey });
    } else if (outcome._tag === "Rejected") {
      rejected.push({ objectKey, deliveryHash: outcome.deliveryHash, reason: outcome.reason });
    } else {
      const nowMs = yield* Clock.currentTimeMillis;
      failures.push({
        objectKey,
        reason: outcome.reason,
        attemptCount: candidate.attemptCount + 1,
        nextRetryAt: computeNextRetryIso(nowMs, candidate.attemptCount),
      });
    }
  }

  return {
    scanned: batch.length,
    alerts,
    duplicates,
    rejected,
    failures,
    nextLastScheduledQueue,
  } satisfies AlertPollResult;
});

const parseAllowedDomains = (raw: string): ReadonlyArray<string> =>
  Arr.filter(
    Arr.map(Str.split(raw, ","), (d) =>
      Str.replace(trailingDotPattern, "")(Str.toLowerCase(Str.trim(d))),
    ),
    (d) => d.length > 0,
  );

const decodeStateJson = Schema.decodeUnknownEffect(Schema.fromJsonString(AlertPollState));

const readStateText = (source: string | undefined): Effect.Effect<string, AlertInboxError> => {
  const failed = (cause: unknown) =>
    AlertInboxError.make({
      reason: `Unable to read state: ${cause instanceof Error ? cause.message : String(cause)}`,
    });
  if (source === "-" || (source === undefined && process.stdin.isTTY !== true)) {
    return Effect.tryPromise({ try: () => Bun.stdin.text(), catch: failed });
  }
  if (source === undefined || source === "") return Effect.succeed("");
  return Effect.tryPromise({ try: () => Bun.file(source).text(), catch: failed });
};

const readState = (source: string | undefined): Effect.Effect<AlertPollState, AlertInboxError> =>
  readStateText(source).pipe(
    Effect.flatMap((text) =>
      Str.trim(text) === ""
        ? Effect.succeed(EMPTY_ALERT_POLL_STATE)
        : decodeStateJson(text).pipe(
            Effect.mapError((error) =>
              AlertInboxError.make({ reason: `Invalid state JSON: ${error.message}` }),
            ),
          ),
    ),
  );

const parseCliArgs = Effect.try({
  try: () =>
    parseArgs({
      options: {
        bucket: { type: "string", default: DEFAULT_ALERT_BUCKET },
        prefix: { type: "string", default: DEFAULT_ALERT_PREFIX },
        "allowed-domains": { type: "string", default: Arr.join(DEFAULT_ALLOWED_DOMAINS, ",") },
        "max-per-pass": { type: "string", default: "20" },
        "state-json": { type: "string" },
        "export-legacy-sqlite": { type: "string" },
      },
    }),
  catch: (error) =>
    AlertInboxError.make({ reason: error instanceof Error ? error.message : String(error) }),
});

type CliOutput =
  | LegacyAlertKeys
  | (AlertPollResult & { readonly bucket: string; readonly prefix: string });

const writeJson = (value: CliOutput) =>
  Effect.sync(() => {
    process.stdout.write(`${encodeJson(value)}\n`);
  });

const main = Effect.gen(function* () {
  const { values } = yield* parseCliArgs;
  const legacyPath = values["export-legacy-sqlite"];
  if (legacyPath !== undefined) {
    if (legacyPath === "") {
      return yield* AlertInboxError.make({ reason: "--export-legacy-sqlite requires a path" });
    }
    const exported = yield* exportLegacySqlite(legacyPath).pipe(
      Effect.mapError((error) => AlertInboxError.make({ reason: error.reason })),
    );
    return yield* writeJson(exported);
  }
  const maxPerPass = Number(values["max-per-pass"]);
  if (!(mainPattern.test(values["max-per-pass"]) && Number.isSafeInteger(maxPerPass))) {
    return yield* AlertInboxError.make({ reason: "--max-per-pass must be a positive integer" });
  }
  const allowedDomains = parseAllowedDomains(values["allowed-domains"]);
  if (allowedDomains.length === 0) {
    return yield* AlertInboxError.make({
      reason: "--allowed-domains must contain at least one domain",
    });
  }
  const state = yield* readState(values["state-json"]);
  const result = yield* runAlertPollPass({
    bucket: values.bucket,
    prefix: values.prefix,
    allowedDomains,
    maxPerPass,
    state,
  });
  yield* writeJson({ bucket: values.bucket, prefix: values.prefix, ...result });
});

if (import.meta.main) {
  const LiveLayer = Layer.mergeAll(GcloudAlertBucketLive, DnsTxtResolverLive, BunServices.layer);
  await Effect.runPromise(
    main.pipe(
      Effect.provide(LiveLayer),
      Effect.catch((error) =>
        Effect.sync(() => {
          process.stderr.write(`${error.reason}\n`);
          process.exitCode = 1;
        }),
      ),
    ),
  );
}
