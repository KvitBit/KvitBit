/**
 * Pure, injectable BotProof controller (agreement #922/#925).
 * Manages fetch + solve lifecycle, AbortController per run, progress updates, and local expiry
 * checking without importing platform internals outside the frozen `fetchChallenge`/`solveChallenge`
 * seam.
 */
import type { BotScope } from "@kvitbit/api-contract";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  BotProofState,
  FetchedChallenge,
  solveChallenge,
} from "../../platform/altcha/bot-proof";
import { runFeatureEffect } from "../shared/ui-effect";

export interface BotProofDeps {
  readonly fetchChallenge: (origin: string, scope: BotScope) => Promise<FetchedChallenge>;
  readonly solveChallenge: typeof solveChallenge;
  readonly origin: string;
  readonly scope: BotScope;
  readonly onState: (state: BotProofState) => void;
  readonly now?: () => number;
  readonly marginMs?: number;
}

export interface BotProofController {
  readonly start: () => Promise<BotProofState>;
  readonly restart: () => Promise<BotProofState>;
  readonly cancel: () => void;
  readonly getState: () => BotProofState;
  readonly isExpired: () => boolean;
  /** Returns current solved payload if still fresh, or re-fetches/re-solves when expired/idle. */
  readonly ensureFresh: () => Promise<BotProofState>;
}

const DEFAULT_MARGIN_MS = 10_000;

const expiredAt = (expiresAt: string | null, now: number, marginMs: number): boolean => {
  if (expiresAt === null) return false;
  const ms = Date.parse(expiresAt);
  return !Number.isFinite(ms) || ms - marginMs <= now;
};

const runChallenge = Effect.fnUntraced(function* (
  deps: BotProofDeps,
  run: {
    readonly signal: AbortSignal;
    readonly isCurrent: () => boolean;
    readonly getState: () => BotProofState;
    readonly setState: (state: BotProofState) => BotProofState;
    readonly finish: () => void;
  },
) {
  const fetched = yield* Effect.promise(() => deps.fetchChallenge(deps.origin, deps.scope));
  if (!run.isCurrent()) return run.getState();

  if (fetched._tag === "NotRequired") {
    run.finish();
    return run.setState({ _tag: "NotRequired" });
  }
  if (fetched._tag === "Err") {
    run.finish();
    return run.setState({ _tag: "Failed", error: fetched.error });
  }

  run.setState({ _tag: "Solving", progress: 0 });
  const solved = yield* Effect.promise(() =>
    deps.solveChallenge({
      challenge: fetched.challenge,
      signal: run.signal,
      onProgress: (progress) => {
        if (run.isCurrent()) run.setState({ _tag: "Solving", progress });
      },
    }),
  );
  if (!run.isCurrent()) return run.getState();

  run.finish();
  if (solved._tag === "Aborted") return run.getState();
  if (solved._tag === "Err") {
    return run.setState({ _tag: "Failed", error: solved.error });
  }
  return run.setState({
    _tag: "Solved",
    payload: solved.payload,
    expiresAt: solved.expiresAt,
  });
});

export const makeBotProof = (deps: BotProofDeps): BotProofController => {
  const now = deps.now ?? (() => DateTime.toEpochMillis(DateTime.nowUnsafe()));
  const marginMs = deps.marginMs ?? DEFAULT_MARGIN_MS;

  let state: BotProofState = { _tag: "NotRequired" };
  let activeController: AbortController | null = null;
  let activeRun: Promise<BotProofState> | null = null;
  let runSeq = 0;

  const setState = (next: BotProofState): BotProofState => {
    state = next;
    deps.onState(next);
    return next;
  };
  const getState = () => state;

  const finish = (): void => {
    activeController = null;
    activeRun = null;
  };

  const cancel = (): void => {
    runSeq += 1;
    activeController?.abort();
    finish();
  };

  const run = (): Promise<BotProofState> => {
    cancel();
    const mySeq = runSeq;
    const controller = new AbortController();
    activeController = controller;
    setState({ _tag: "Fetching" });

    const promise = runFeatureEffect(
      runChallenge(deps, {
        signal: controller.signal,
        isCurrent: () => mySeq === runSeq && !controller.signal.aborted,
        getState,
        setState,
        finish,
      }),
    );

    activeRun = promise;
    return promise;
  };

  const checkExpired = (): boolean =>
    state._tag === "Solved" && expiredAt(state.expiresAt, now(), marginMs);

  const freshProof = () =>
    state._tag === "Solved" && !checkExpired() ? runFeatureEffect(Effect.succeed(state)) : null;

  return {
    start: () => activeRun ?? freshProof() ?? run(),
    restart: run,
    cancel,
    getState,
    isExpired: checkExpired,
    ensureFresh: () => freshProof() ?? activeRun ?? run(),
  };
};
