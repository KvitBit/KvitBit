import {
  type EmailNotAccepted,
  EmailOutcomeUnknown,
  EmailSender,
  type OutboundEmail,
} from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import type { EmailSenderService } from "./shared";

export interface FallbackOptions {
  /**
   * How long a delivered key stays pinned to the provider that accepted it, so retries within
   * this window never reach the other provider, however many other messages are sent. Keys
   * whose outcome is still unknown are never forgotten. Defaults to 7 days; set it to at least
   * the caller's retry window.
   */
  readonly deliveredRetention?: Duration.Input;
  /** Provider name matching `primary` for durable `pinnedProvider` routing (L-12). */
  readonly primaryName?: string;
  /** Provider name matching `secondary` for durable `pinnedProvider` routing (L-12). */
  readonly secondaryName?: string;
}

type Provider = "primary" | "secondary";

/**
 * Where a key's message may already be:
 * - `unknown`: a send to `provider` may have taken it (unknown outcome or interrupted);
 * - `delivered`: `provider` accepted it.
 * A key with no entry is held by no provider, so either may be tried.
 */
interface Holder {
  readonly provider: Provider;
  readonly state: "unknown" | "delivered";
  readonly at: number;
}

export type FallbackSendOptions = Parameters<EmailSenderService["send"]>[1];

const resolvePinned = (
  pinnedProvider: string | undefined,
  primaryName: string,
  secondaryName: string,
): Provider | undefined => {
  if (pinnedProvider === undefined) return undefined;
  if (pinnedProvider === "primary" || pinnedProvider === primaryName) return "primary";
  if (pinnedProvider === "secondary" || pinnedProvider === secondaryName) return "secondary";
  return undefined;
};

/**
 * Sends through `primary` and fails over to `secondary`, with the same idempotency key, only
 * when `primary` certainly did not take the message (EmailNotAccepted). EmailOutcomeUnknown
 * and EmailRejected pass through.
 *
 * When the caller passes `pinnedProvider` (persisted on `deliveries.attempted_provider`), the
 * send routes directly to that provider without consulting process-local memory. Otherwise,
 * process-local pinning keeps retries on the provider that may hold the message.
 */
export interface FallbackEmailSenderService extends EmailSenderService {
  readonly send: (
    message: OutboundEmail,
    opts: FallbackSendOptions,
  ) => ReturnType<EmailSenderService["send"]>;
}

export function makeFallbackEmailSender({
  primary,
  secondary,
  deliveredRetention = Duration.days(7),
  primaryName = "resend",
  secondaryName = "smtp",
}: FallbackOptions & {
  readonly primary: EmailSenderService;
  readonly secondary: EmailSenderService;
}): FallbackEmailSenderService {
  const { holderFor, record } = makeHolderStore(deliveredRetention);
  const serialized = makeKeyLocks();

  const nameOf = (provider: Provider): string =>
    provider === "primary" ? primaryName : secondaryName;

  /** One send to `provider`, recording what its outcome says about where the message is. */
  const attempt = (provider: Provider, message: OutboundEmail, opts: FallbackSendOptions) =>
    (provider === "primary" ? primary : secondary).send(message, opts).pipe(
      Effect.catchTag("EmailOutcomeUnknown", (error) =>
        Effect.fail(
          error.provider !== undefined
            ? error
            : EmailOutcomeUnknown.make({ cause: error.cause, provider: nameOf(provider) }),
        ),
      ),
      Effect.onExit((exit) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          Effect.sync(() => {
            const key = opts.idempotencyKey;
            const state = holderState(exit);
            if (state !== undefined) record(key, { provider, state, at });
          }),
        ),
      ),
    );

  const stillUnknown = (provider: Provider, cause: EmailNotAccepted) =>
    EmailOutcomeUnknown.make({
      cause: { retryRefused: cause, earlierAttemptMayHaveSent: true },
      provider: nameOf(provider),
    });

  const sendPinned = (provider: Provider, message: OutboundEmail, opts: FallbackSendOptions) =>
    attempt(provider, message, opts).pipe(
      Effect.catchTag("EmailNotAccepted", (error) => Effect.fail(stillUnknown(provider, error))),
      Effect.tapErrorTag("EmailOutcomeUnknown", () =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((at) =>
            Effect.sync(() =>
              record(opts.idempotencyKey, {
                provider,
                state: "unknown",
                at,
              }),
            ),
          ),
        ),
      ),
    );

  return EmailSender.of({
    send: Effect.fn("FallbackEmailSender.send")(
      (message: OutboundEmail, opts: FallbackSendOptions) =>
        serialized(
          opts.idempotencyKey,
          Effect.suspend(() => {
            const pinned = resolvePinned(opts.pinnedProvider, primaryName, secondaryName);
            if (pinned !== undefined) {
              return sendPinned(pinned, message, opts);
            }
            const held = holderFor(opts.idempotencyKey);
            if (held !== undefined) {
              return sendPinned(held.provider, message, opts);
            }
            return attempt("primary", message, opts).pipe(
              Effect.catchTag("EmailNotAccepted", () => attempt("secondary", message, opts)),
            );
          }),
        ),
    ),
  });
}

const mayHaveSent = new Set(["EmailOutcomeUnknown", "Interrupt", "Die"]);

/** Definite refusals leave an earlier holder in place. */
const holderState = (
  exit: Exit.Exit<unknown, { readonly _tag: string }>,
): Holder["state"] | undefined => {
  if (Exit.isSuccess(exit)) return "delivered";

  const tags = Arr.map(exit.cause.reasons, (reason) =>
    "error" in reason ? reason.error._tag : reason._tag,
  );
  return Arr.some(tags, (tag) => mayHaveSent.has(tag)) ? "unknown" : undefined;
};

const makeHolderStore = (deliveredRetention: Duration.Input) => {
  const retentionMillis = Duration.toMillis(Duration.fromInputUnsafe(deliveredRetention));
  const holders = new Map<string, Holder>();

  /**
   * Sets a key's holder and forgets delivered keys older than the retention. Entries are kept
   * in the order they were recorded, so the sweep stops at the first delivered key that is
   * still fresh; unknown keys are skipped, never removed.
   */
  const record = (key: string, holder: Holder) => {
    holders.delete(key);
    holders.set(key, holder);
    for (const [oldKey, entry] of holders) {
      if (entry.state !== "delivered") continue;
      if (holder.at - entry.at < retentionMillis) break;
      holders.delete(oldKey);
    }
  };
  return { holderFor: (key: string) => holders.get(key), record };
};

const makeKeyLocks = () => {
  const locks = new Map<string, { readonly semaphore: Semaphore.Semaphore; users: number }>();

  /** Runs `effect` holding the key's lock; the lock is dropped once no send uses it. */
  return <A, E>(key: string, effect: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const lock = locks.get(key) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
        lock.users++;
        locks.set(key, lock);
        return lock;
      }),
      (lock) => Semaphore.withPermit(lock.semaphore, effect),
      (lock) =>
        Effect.sync(() => {
          lock.users--;
          if (lock.users === 0) locks.delete(key);
        }),
    );
};
