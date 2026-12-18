import {
  type EmailNotAccepted,
  EmailOutcomeUnknown,
  EmailSender,
  type OutboundEmail,
} from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { EmailSenderService } from "./shared";

export interface FallbackOptions {
  /** Provider name matching `primary` for durable `pinnedProvider` routing (L-12). */
  readonly primaryName?: string;
  /** Provider name matching `secondary` for durable `pinnedProvider` routing (L-12). */
  readonly secondaryName?: string;
}

type Provider = "primary" | "secondary";

export type FallbackSendOptions = Parameters<EmailSenderService["send"]>[1];

const resolvePinned = (
  pinnedProvider: string | null | undefined,
  primaryName: string,
  secondaryName: string,
): Provider | undefined => {
  if (pinnedProvider === undefined || pinnedProvider === null) return undefined;
  if (pinnedProvider === "primary" || pinnedProvider === primaryName) return "primary";
  if (pinnedProvider === "secondary" || pinnedProvider === secondaryName) return "secondary";
  return undefined;
};

/**
 * Sends through `primary` and fails over to `secondary`, with the same idempotency key, only
 * when `primary` certainly did not take the message (`EmailNotAccepted`). `EmailOutcomeUnknown`
 * carries the provider name so the caller persists `attemptedProvider` durably in Postgres and
 * passes `pinnedProvider` on retries (L-12); no process-local provider affinity map is kept.
 */
export type FallbackEmailSenderService = EmailSenderService;

export function makeFallbackEmailSender({
  primary,
  secondary,
  primaryName = "resend",
  secondaryName = "smtp",
}: FallbackOptions & {
  readonly primary: EmailSenderService;
  readonly secondary: EmailSenderService;
}): FallbackEmailSenderService {
  const serialized = makeKeyLocks();
  const providerName = (provider: Provider) =>
    provider === "primary" ? primaryName : secondaryName;

  const attempt = (provider: Provider, message: OutboundEmail, opts: FallbackSendOptions) =>
    (provider === "primary" ? primary : secondary)
      .send(message, opts)
      .pipe(
        Effect.catchTag("EmailOutcomeUnknown", (error) =>
          Effect.fail(
            error.provider !== undefined
              ? error
              : error.cause !== undefined
                ? EmailOutcomeUnknown.make({ provider: providerName(provider), cause: error.cause })
                : EmailOutcomeUnknown.make({ provider: providerName(provider) }),
          ),
        ),
      );

  const stillUnknown = (provider: Provider, cause: EmailNotAccepted) =>
    EmailOutcomeUnknown.make({
      provider: providerName(provider),
      cause: { retryRefused: cause, earlierAttemptMayHaveSent: true },
    });

  const sendPinned = (provider: Provider, message: OutboundEmail, opts: FallbackSendOptions) =>
    attempt(provider, message, opts).pipe(
      Effect.catchTag("EmailNotAccepted", (error) => Effect.fail(stillUnknown(provider, error))),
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
            return attempt("primary", message, opts).pipe(
              Effect.catchTag("EmailNotAccepted", () => attempt("secondary", message, opts)),
            );
          }),
        ),
    ),
  });
}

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
