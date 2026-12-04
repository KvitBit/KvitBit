import { Database } from "bun:sqlite";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

export const feedbackLabel = "visual-feedback";
export const alertLabel = "alert";
export const dependencyUpgradeLabel = "dependency-upgrade";
export const dependencySecurityLabel = "dependency-security";
export const plannedLabel = "planned";
export const approvalNeededLabel = "approval-needed";
export const awaitingApprovalLabel = "awaiting-approval";
export const poolLabels = [
  feedbackLabel,
  alertLabel,
  dependencyUpgradeLabel,
  plannedLabel,
  approvalNeededLabel,
] as const;
export const claimedLabel = "pool:claimed";

interface Issue {
  number: number;
  claimed: boolean;
  priority: boolean;
  approval: boolean;
  parked: boolean;
}

export interface IssueTracker {
  readonly list: Effect.Effect<ReadonlyArray<Issue>, PoolError>;
  isAvailable(number: number, approval: boolean): Effect.Effect<boolean, PoolError>;
  readonly ensureClaimLabel: Effect.Effect<void, PoolError>;
  approvalRequest(number: number): Effect.Effect<number, PoolError>;
  releaseApproval(number: number, event: number, parked?: boolean): Effect.Effect<void, PoolError>;
  clearParking(number: number): Effect.Effect<void, PoolError>;
  claim(number: number): Effect.Effect<boolean, PoolError>;
  parkApproval(
    number: number,
    event: number,
  ): Effect.Effect<"parked" | "pending" | "superseded", PoolError>;
  comment(number: number, body: string): Effect.Effect<void, PoolError>;
  releaseClaim(number: number): Effect.Effect<void, PoolError>;
}

export interface WorkerRunner {
  approvalEvidence(
    thread: string,
    issue: number,
    event: number,
  ): Effect.Effect<
    { kind: "council"; taskId: string; decision: string } | { kind: "human" } | null,
    PoolError
  >;
  hasLocalBranch(issue: number, approval: number | null): Effect.Effect<boolean, PoolError>;
  notifyOrphan(issue: number, slot: number): Effect.Effect<void, PoolError>;
  humanApproval(
    thread: string,
    issue: number,
    event: number,
  ): Effect.Effect<{ decision: string } | null, PoolError>;
  approvalFinished(thread: string): Effect.Effect<boolean, PoolError>;
  retryApproval(thread: string, issue: number, event: number): Effect.Effect<void, PoolError>;
  find(
    number: number,
    approval: number | null,
    reserved: boolean,
  ): Effect.Effect<string | null, PoolError>;
  start(number: number, approval: number | null): Effect.Effect<string, PoolError>;
}

interface Assignment {
  number: number;
  phase: "claiming" | "starting" | "assigned";
  threadId: string | null;
}

export class IssuePool {
  private readonly db: Database;
  private readonly repoId: number;

  constructor(path: string, repoId: number, readonly = false) {
    this.repoId = repoId;
    this.db = new Database(path, { readonly, create: !readonly, strict: true });
    this.db.exec("PRAGMA busy_timeout = 5000");
    if (!readonly) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS assignment (
          repo_id INTEGER NOT NULL,
          issue INTEGER NOT NULL,
          phase TEXT NOT NULL CHECK (phase IN ('claiming', 'starting', 'assigned')),
          thread_id TEXT,
          CHECK ((phase = 'assigned') = (thread_id IS NOT NULL)),
          PRIMARY KEY (repo_id, issue)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS claim_cleanup (
          repo_id INTEGER NOT NULL,
          issue INTEGER NOT NULL,
          PRIMARY KEY (repo_id, issue)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS approval_retry (
          repo_id INTEGER NOT NULL,
          event INTEGER NOT NULL,
          attempts INTEGER NOT NULL,
          PRIMARY KEY (repo_id, event)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS approval_handoff (
          repo_id INTEGER NOT NULL,
          event INTEGER NOT NULL,
          PRIMARY KEY (repo_id, event)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS approval_parking (
          repo_id INTEGER NOT NULL,
          event INTEGER NOT NULL,
          authorized INTEGER NOT NULL DEFAULT 0,
          applied INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (repo_id, event)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS launch_orphan (
          repo_id INTEGER NOT NULL,
          slot INTEGER NOT NULL,
          observed_at INTEGER NOT NULL,
          reported INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (repo_id, slot)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS approval_request (
          repo_id INTEGER NOT NULL,
          event INTEGER NOT NULL,
          issue INTEGER NOT NULL,
          PRIMARY KEY (repo_id, event)
        ) STRICT;
      `);
    }
  }

  close(): void {
    this.db.close();
  }

  assignment(issue: number): Assignment | null {
    return this.db
      .query<Assignment, [number, number]>(
        "SELECT issue AS number, phase, thread_id AS threadId FROM assignment WHERE repo_id = ? AND issue = ?",
      )
      .get(this.repoId, issue);
  }

  pendingAssignments(): Assignment[] {
    return this.db
      .query<Assignment, [number]>(`
        SELECT issue AS number, phase, thread_id AS threadId FROM assignment
        WHERE repo_id = ? AND phase != 'assigned' ORDER BY issue
      `)
      .all(this.repoId);
  }

  reserveAssignment(issue: number): boolean {
    return (
      this.db
        .query(`
          INSERT INTO assignment (repo_id, issue, phase) VALUES (?, ?, 'claiming')
          ON CONFLICT DO NOTHING
        `)
        .run(this.repoId, issue).changes === 1
    );
  }

  approvalRetriesExhausted(event: number): boolean {
    return (
      this.db
        .query<{ attempts: number }, [number, number]>(
          "SELECT attempts FROM approval_retry WHERE repo_id = ? AND event = ?",
        )
        .get(this.repoId, event)?.attempts === 2
    );
  }

  hasHandoff(event: number): boolean {
    return (
      this.db
        .query<{ found: number }, [number, number]>(
          "SELECT 1 AS found FROM approval_handoff WHERE repo_id = ? AND event = ?",
        )
        .get(this.repoId, event) !== null
    );
  }

  reserveApprovalRetry(event: number): boolean {
    return (
      this.db
        .query(`
      INSERT INTO approval_retry VALUES (?, ?, 1)
      ON CONFLICT (repo_id, event) DO UPDATE SET attempts = attempts + 1
      WHERE attempts < 2
    `)
        .run(this.repoId, event).changes === 1
    );
  }

  recordHandoff(event: number): void {
    this.db.query("INSERT OR IGNORE INTO approval_handoff VALUES (?, ?)").run(this.repoId, event);
  }

  requestParking(event: number): void {
    this.db
      .query("INSERT OR IGNORE INTO approval_parking (repo_id, event) VALUES (?, ?)")
      .run(this.repoId, event);
  }

  isParking(event: number): boolean {
    return (
      this.db
        .query("SELECT 1 FROM approval_parking WHERE repo_id = ? AND event = ?")
        .get(this.repoId, event) !== null
    );
  }

  pendingParking(): Array<{ number: number; event: number }> {
    return this.db
      .query<{ number: number; event: number }, [number]>(`
      SELECT request.issue AS number, parking.event AS event
      FROM approval_parking AS parking
      JOIN approval_request AS request USING (repo_id, event)
      WHERE parking.repo_id = ? AND parking.authorized = 0 AND parking.applied = 0
    `)
      .all(this.repoId);
  }

  finishParking(event: number): void {
    this.db
      .query("UPDATE approval_parking SET applied = 1 WHERE repo_id = ? AND event = ?")
      .run(this.repoId, event);
  }

  removePendingParking(event: number): void {
    this.db
      .query("DELETE FROM approval_parking WHERE repo_id = ? AND event = ? AND applied = 0")
      .run(this.repoId, event);
  }

  authorizeParking(event: number): boolean {
    return (
      this.db
        .query(
          "UPDATE approval_parking SET authorized = 1 WHERE repo_id = ? AND event = ? AND applied = 1",
        )
        .run(this.repoId, event).changes === 1
    );
  }

  tracksApproval(issue: number): boolean {
    return (
      this.db
        .query("SELECT 1 FROM approval_request WHERE repo_id = ? AND issue = ? LIMIT 1")
        .get(this.repoId, issue) !== null
    );
  }

  isAuthorized(event: number): boolean {
    return (
      this.hasHandoff(event) ||
      this.db
        .query("SELECT 1 FROM approval_parking WHERE repo_id = ? AND event = ? AND authorized = 1")
        .get(this.repoId, event) !== null
    );
  }

  observeOrphan(slot: number, now: number): void {
    this.db
      .query("INSERT OR IGNORE INTO launch_orphan (repo_id, slot, observed_at) VALUES (?, ?, ?)")
      .run(this.repoId, slot, now);
  }

  orphan(slot: number): { observedAt: number; reported: number } | null {
    if (this.db.query("SELECT 1 FROM sqlite_schema WHERE name = 'launch_orphan'").get() === null)
      return null;
    return this.db
      .query<{ observedAt: number; reported: number }, [number, number]>(
        "SELECT observed_at AS observedAt, reported FROM launch_orphan WHERE repo_id = ? AND slot = ?",
      )
      .get(this.repoId, slot);
  }

  reportOrphan(slot: number): void {
    this.db
      .query("UPDATE launch_orphan SET reported = 1 WHERE repo_id = ? AND slot = ?")
      .run(this.repoId, slot);
  }

  saveApprovalRequest(event: number, issue: number): void {
    this.db
      .query("INSERT OR IGNORE INTO approval_request VALUES (?, ?, ?)")
      .run(this.repoId, event, issue);
  }

  approvalIssue(event: number): number | undefined {
    return this.db
      .query<{ issue: number }, [number, number]>(
        "SELECT issue FROM approval_request WHERE repo_id = ? AND event = ?",
      )
      .get(this.repoId, event)?.issue;
  }

  pendingClaimCleanups(): Array<{ number: number }> {
    return this.db
      .query<{ number: number }, [number]>(
        "SELECT issue AS number FROM claim_cleanup WHERE repo_id = ? ORDER BY issue",
      )
      .all(this.repoId);
  }

  requireClaimCleanup(issue: number): void {
    this.db.query("INSERT OR IGNORE INTO claim_cleanup VALUES (?, ?)").run(this.repoId, issue);
  }

  finishClaimCleanup(issue: number): void {
    this.db
      .transaction(() => {
        this.db
          .query("DELETE FROM assignment WHERE repo_id = ? AND issue = ? AND phase = 'claiming'")
          .run(this.repoId, issue);
        this.db
          .query("DELETE FROM claim_cleanup WHERE repo_id = ? AND issue = ?")
          .run(this.repoId, issue);
      })
      .immediate();
  }

  reserveStart(issue: number): boolean {
    return (
      this.db
        .query(
          "UPDATE assignment SET phase = 'starting' WHERE repo_id = ? AND issue = ? AND phase = 'claiming'",
        )
        .run(this.repoId, issue).changes === 1
    );
  }

  hasWorkerBinding(issue: number, threadId: string): boolean {
    const bindings = this.db
      .query<{ repoId: number; issue: number }, [string]>(
        "SELECT repo_id AS repoId, issue FROM assignment WHERE thread_id = ?",
      )
      .all(threadId);
    const [binding] = bindings;
    if (!(binding !== undefined)) return false;
    if (bindings.length !== 1 || binding.repoId !== this.repoId || binding.issue !== issue) {
      throw PoolError.make({
        message: `T3 worker for issue ${issue} has a conflicting saved assignment`,
      });
    }
    return true;
  }

  recordThread(issue: number, threadId: string, approvalIssue?: number): void {
    this.db
      .transaction(() => {
        this.hasWorkerBinding(issue, threadId);
        if (issue < 0 && approvalIssue !== undefined)
          this.saveApprovalRequest(-issue, approvalIssue);
        this.db
          .query(`
          INSERT INTO assignment (repo_id, issue, phase, thread_id) VALUES (?, ?, 'assigned', ?)
          ON CONFLICT (repo_id, issue) DO UPDATE SET phase = 'assigned', thread_id = excluded.thread_id
          WHERE assignment.phase != 'assigned'
        `)
          .run(this.repoId, issue, threadId);
        if (this.assignment(issue)?.threadId !== threadId) {
          throw PoolError.make({ message: `Issue ${issue} has a different saved T3 worker` });
        }
      })
      .immediate();
  }
}

interface PassResult {
  orphanedLaunches: {
    issue: number;
    slot: number;
    capacityReclaimed: boolean;
    branchExists: boolean;
  }[];
  plannedAssignments: number[];
  started: number[];
  adopted: number[];
  failures: { issue: number; operation: "assignment"; reason: string }[];
}

function failureReason(cause: unknown): string {
  return Schema.is(PoolError)(cause) ? cause.message : "Unexpected response or local state error";
}

export class PoolError extends Schema.TaggedError<PoolError, { readonly brand: unique symbol }>()(
  "PoolError",
  { message: Schema.String },
) {}

interface PassOptions {
  apply: boolean;
  maxWorkers: number;
  pool: IssuePool;
  runner: WorkerRunner;
  tracker: IssueTracker;
  admit(
    number: number,
    attempts: number,
    startedThreads: ReadonlySet<string>,
  ): Effect.Effect<boolean, PoolError>;
  fetchMain(): Effect.Effect<void, PoolError>;
}

export const runIssuePool = Effect.fn("IssuePool.runPass")(function* ({
  apply,
  maxWorkers,
  pool,
  runner,
  tracker,
  fetchMain,
  admit,
}: PassOptions) {
  const result: PassResult = {
    orphanedLaunches: [],
    plannedAssignments: [],
    started: [],
    adopted: [],
    failures: [],
  };
  const fetched = yield* Effect.cached(fetchMain());
  let attempts = 0;
  const startedThreads = new Set<string>();
  const attempt = (number: number, operation: Effect.Effect<void, PoolError>) =>
    operation.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          result.failures.push({
            issue: number,
            operation: "assignment",
            reason: failureReason(error),
          });
        }),
      ),
      Effect.catchDefect((defect) =>
        Effect.sync(() => {
          result.failures.push({
            issue: number,
            operation: "assignment",
            reason: failureReason(defect),
          });
        }),
      ),
    );
  const cleanClaim = Effect.fn("IssuePool.cleanClaim")(function* (number: number) {
    yield* tracker.releaseClaim(number);
    pool.finishClaimCleanup(number);
  });
  const cleanups = apply ? pool.pendingClaimCleanups() : [];
  const cleaning = new Set(Arr.map(cleanups, ({ number }) => number));
  for (const { number } of cleanups) {
    yield* attempt(
      number,
      cleanClaim(number).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            cleaning.delete(number);
          }),
        ),
      ),
    );
  }
  const listed = yield* tracker.list;
  const issues = new Map(Arr.map(listed, (issue) => [issue.number, issue] as const));
  const pending = pool.pendingAssignments();
  const reclaimed = new Set<number>();
  const admitLaunch = (number: number) => {
    const unconfirmed = Arr.filter(
      pending,
      ({ number: slot, phase }) =>
        phase === "starting" && !reclaimed.has(slot) && pool.assignment(slot)?.phase === "starting",
    ).length;
    return admit(number, attempts + unconfirmed, startedThreads);
  };
  const numbers = new Set([
    ...Arr.map(
      Arr.filter(pending, ({ number }) => number > 0),
      ({ number }) => number,
    ),
    ...Arr.sort(
      Arr.map(
        Arr.filter(listed, ({ priority }) => priority),
        ({ number }) => number,
      ),
      Order.Number,
    ),
    ...Arr.sort(issues.keys(), Order.Number),
  ]);
  const parkApproval = Effect.fn("IssuePool.parkApproval")(function* (
    number: number,
    event: number,
  ) {
    pool.requestParking(event);
    const outcome = yield* tracker.parkApproval(number, event);
    if (outcome === "parked") pool.finishParking(event);
    if (outcome === "superseded") pool.removePendingParking(event);
  });
  const parking = apply ? pool.pendingParking() : [];
  for (const { number, event } of parking) {
    yield* attempt(number, parkApproval(number, event));
  }
  const recoverApproval = Effect.fn("IssuePool.recoverApproval")(function* (
    number: number,
    event: number,
    threadId: string,
  ) {
    if (!(yield* runner.approvalFinished(threadId))) return;
    if (!(yield* tracker.isAvailable(number, true))) return;
    if ((yield* tracker.approvalRequest(number)) !== event) return;
    const evidence = yield* runner.approvalEvidence(threadId, number, event);
    if (evidence?.kind === "council") {
      if (!pool.hasHandoff(event)) {
        const marker = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
          event,
          verdict: "resolved",
          consensus: true,
          taskId: evidence.taskId,
        }).pipe(Effect.mapError(() => PoolError.make({ message: "Invalid Council evidence" })));
        yield* tracker.comment(
          number,
          `<!-- issue-pool-council ${marker} -->\n\n${evidence.decision}`,
        );
        pool.recordHandoff(event);
      }
      yield* tracker.releaseApproval(number, event);
      return;
    }
    if (evidence?.kind === "human") {
      yield* parkApproval(number, event);
      return;
    }
    if (pool.approvalRetriesExhausted(event)) {
      yield* tracker.comment(
        number,
        `The approval worker finished without handing off this decision after two retries. Filip, please review the classification in T3 thread ${threadId}. The pool is parking the issue under awaiting-approval. Approve or decline in that thread; the pool releases the issue once the worker records your approval.`,
      );
      yield* parkApproval(number, event);
      return;
    }
    if (!((yield* admitLaunch(number)) && pool.reserveApprovalRetry(event))) return;
    attempts += 1;
    yield* runner.retryApproval(threadId, number, event);
    startedThreads.add(threadId);
  });
  // Filip approves by replying in the brief thread; the pool releases the labels.
  const releaseHumanApproval = Effect.fn("IssuePool.releaseHumanApproval")(function* (
    number: number,
    approval: number | null,
  ) {
    if (approval === null) {
      // A release removed approval-needed but stopped before awaiting-approval.
      if (!pool.tracksApproval(number)) return;
      const latest = yield* tracker.approvalRequest(number);
      if (pool.isAuthorized(latest)) yield* tracker.clearParking(number);
      return;
    }
    if (pool.approvalIssue(approval) !== number || !pool.isParking(approval)) return;
    if (!pool.isAuthorized(approval)) {
      const threadId = pool.assignment(-approval)?.threadId;
      if (threadId === undefined || threadId === null || threadId === "") return;
      if (!(yield* runner.approvalFinished(threadId))) return;
      const approved = yield* runner.humanApproval(threadId, number, approval);
      if (approved === null) return;
      const marker = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
        event: approval,
        verdict: "approved",
        approver: "human",
        threadId,
      }).pipe(Effect.mapError(() => PoolError.make({ message: "Invalid human approval" })));
      yield* tracker.comment(number, `<!-- issue-pool-human ${marker} -->\n\n${approved.decision}`);
      if (!pool.authorizeParking(approval)) return;
    }
    yield* tracker.releaseApproval(number, approval, true);
    yield* tracker.clearParking(number);
  });
  const processIssue = Effect.fn("IssuePool.processIssue")(function* (number: number) {
    if (cleaning.has(number)) return;
    const issue = issues.get(number);
    // Approval briefs and implementation have independent, durable assignments.
    const approval = issue?.approval === true ? yield* tracker.approvalRequest(number) : null;
    if (issue?.parked === true) {
      if (
        apply &&
        approval !== null &&
        pool.approvalIssue(approval) === number &&
        pool.assignment(-approval)?.phase === "assigned" &&
        !pool.isParking(approval)
      ) {
        pool.requestParking(approval);
        pool.finishParking(approval);
      }
      if (apply) yield* releaseHumanApproval(number, approval);
      return;
    }
    if (apply && approval !== null) {
      pool.saveApprovalRequest(approval, number);
      if (pool.isParking(approval)) return;
    }
    if (apply && issue !== undefined && approval === null && pool.tracksApproval(number)) {
      const latestRequest = yield* tracker.approvalRequest(number);
      if (!pool.isAuthorized(latestRequest)) {
        return yield* PoolError.make({
          message: "Approval label removed without a verified handoff",
        });
      }
    }
    const slot = approval === null ? number : -approval;
    const assignment = pool.assignment(slot);
    if (
      assignment?.threadId !== undefined &&
      assignment?.threadId !== null &&
      assignment?.threadId !== ""
    ) {
      pool.hasWorkerBinding(slot, assignment.threadId);
      if (apply && approval !== null) {
        yield* recoverApproval(number, approval, assignment.threadId);
      }
      return;
    }
    const threadId = yield* runner.find(number, approval, assignment?.phase === "starting");
    if (threadId !== null && threadId !== "") {
      if (apply) {
        pool.recordThread(slot, threadId, number);
        result.adopted.push(number);
      }
      return;
    }
    if (assignment?.phase === "starting") {
      // A failed acknowledgment can follow an accepted start. Only adopt an
      // existing worker in this case, even if nobody can find it yet.
      return yield* PoolError.make({ message: "T3 has not confirmed the reserved worker" });
    }
    if (!(issue !== undefined) || issue.claimed) {
      if (assignment !== null)
        return yield* PoolError.make({ message: "GitHub has not confirmed the reserved claim" });
      return;
    }
    if (attempts >= maxWorkers && !apply) return;
    if (!(yield* tracker.isAvailable(number, approval !== null))) {
      if (assignment !== null)
        return yield* PoolError.make({ message: "GitHub has not confirmed the reserved claim" });
      return;
    }

    if (!apply) {
      result.plannedAssignments.push(number);
      attempts += 1;
      return;
    }

    yield* fetched;
    if (approval === null) yield* tracker.ensureClaimLabel;
    if (!(yield* tracker.isAvailable(number, approval !== null))) {
      if (assignment !== null)
        return yield* PoolError.make({ message: "GitHub has not confirmed the reserved claim" });
      return;
    }
    if (!(yield* admitLaunch(number))) return;
    result.plannedAssignments.push(number);
    if (!(assignment !== null || pool.reserveAssignment(slot))) return;
    // Retrying an unconfirmed, still-unlabeled claim can add the same label
    // again. Only the claimant that wins the next transition can start T3.
    if (approval === null && !(yield* tracker.claim(number))) {
      pool.requireClaimCleanup(number);
      yield* cleanClaim(number);
      return;
    }
    if (!pool.reserveStart(slot)) return;
    attempts += 1;
    const started = yield* runner.start(number, approval);
    startedThreads.add(started);
    pool.recordThread(slot, started, number);
    result.started.push(number);
  });
  const reconcile = Effect.fn("IssuePool.reconcile")(function* (slot: number, number: number) {
    const threadId = yield* runner.find(number, slot < 0 ? -slot : null, true);
    if (threadId !== null) {
      if (apply) {
        pool.recordThread(slot, threadId, number);
        result.adopted.push(number);
      }
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    if (apply) pool.observeOrphan(slot, now);
    const observation = pool.orphan(slot);
    // Keep the reservation as a tombstone. If T3 eventually starts the worker,
    // a later pass can adopt it without sending a second start.
    const mature = observation !== null && now - observation.observedAt >= 600_000;
    const branchExists = mature && (yield* runner.hasLocalBranch(number, slot < 0 ? -slot : null));
    const eligible = mature && !branchExists && reclaimed.size === 0;
    const status = { issue: number, slot, capacityReclaimed: false, branchExists };
    result.orphanedLaunches.push(status);
    if (apply && mature && observation?.reported !== 1) {
      yield* runner.notifyOrphan(number, slot);
      pool.reportOrphan(slot);
    }
    if (!eligible) return;
    reclaimed.add(slot);
    status.capacityReclaimed = true;
  });
  for (const { number: slot, phase } of pending) {
    if (phase !== "starting") continue;
    const number = slot < 0 ? pool.approvalIssue(-slot) : slot;
    if (number === undefined) continue;
    yield* attempt(number, reconcile(slot, number));
  }
  for (const number of numbers) {
    yield* attempt(number, processIssue(number));
  }
  return result;
});
