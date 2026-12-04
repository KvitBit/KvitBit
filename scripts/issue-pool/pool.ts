import { Database } from "bun:sqlite";
import * as Arr from "effect/Array";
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
export const claimedLabel = "visual-feedback:claimed";

interface Issue {
  number: number;
  claimed: boolean;
  priority: boolean;
  approval: boolean;
}

export interface IssueTracker {
  readonly list: Effect.Effect<ReadonlyArray<Issue>, PoolError>;
  isAvailable(number: number, approval: boolean): Effect.Effect<boolean, PoolError>;
  readonly ensureClaimLabel: Effect.Effect<void, PoolError>;
  approvalRequest(number: number): Effect.Effect<number, PoolError>;
  claim(number: number): Effect.Effect<boolean, PoolError>;
  releaseClaim(number: number): Effect.Effect<void, PoolError>;
}

export interface WorkerRunner {
  find(number: number, approval: number | null): Effect.Effect<string | null, PoolError>;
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

  recordThread(issue: number, threadId: string): void {
    this.db
      .transaction(() => {
        this.hasWorkerBinding(issue, threadId);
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
  const processIssue = Effect.fn("IssuePool.processIssue")(function* (number: number) {
    if (cleaning.has(number)) return;
    const issue = issues.get(number);
    // Approval briefs and implementation have independent, durable assignments.
    const approval = issue?.approval === true ? yield* tracker.approvalRequest(number) : null;
    const slot = approval === null ? number : -approval;
    const assignment = pool.assignment(slot);
    if (
      assignment?.threadId !== undefined &&
      assignment?.threadId !== null &&
      assignment?.threadId !== ""
    ) {
      pool.hasWorkerBinding(slot, assignment.threadId);
      return;
    }
    const threadId = yield* runner.find(number, approval);
    if (threadId !== null && threadId !== "") {
      if (apply) {
        pool.recordThread(slot, threadId);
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
    const unconfirmed = Arr.filter(
      pending,
      ({ number: pendingSlot, phase }) =>
        phase === "starting" && pool.assignment(pendingSlot)?.phase === "starting",
    ).length;
    if (!(yield* admit(number, attempts + unconfirmed, startedThreads))) return;
    result.plannedAssignments.push(number);
    if (approval !== null) pool.saveApprovalRequest(approval, number);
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
    pool.recordThread(slot, started);
    result.started.push(number);
  });
  const reconcile = Effect.fn("IssuePool.reconcile")(function* (slot: number, number: number) {
    const threadId = yield* runner.find(number, slot < 0 ? -slot : null);
    if (threadId !== null && apply) {
      pool.recordThread(slot, threadId);
      result.adopted.push(number);
    }
  });
  for (const { number: slot, phase } of pending) {
    if (phase !== "starting") continue;
    const number = slot < 0 ? pool.approvalIssue(-slot) : slot;
    if (number === undefined) continue;
    const current = issues.get(number);
    if (slot > 0 && current?.approval !== true) continue;
    yield* attempt(number, reconcile(slot, number));
  }
  for (const number of numbers) {
    yield* attempt(number, processIssue(number));
  }
  return result;
});
