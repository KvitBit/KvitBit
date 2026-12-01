/** Shared HTTP outcome mapping for the FCM and Web Push transports. */
import { PushNotAccepted, PushTokenInvalid } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

export type PushSendError = PushTokenInvalid | PushNotAccepted;

/**
 * A transport failure keeps only its reason tag and description, never the request (it
 * carries the Authorization header and the device token).
 */
export const transportFailure = (error: HttpClientError.HttpClientError): PushNotAccepted =>
  PushNotAccepted.make({
    cause: {
      reason: error.reason._tag,
      ...("description" in error.reason &&
        error.reason.description !== undefined && { description: error.reason.description }),
    },
  });

/** Reads a non-2xx body as text for classification; an unreadable body is empty. */
export const responseText = (
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<string> => Effect.orElseSucceed(response.text, () => "");

export interface HttpOutcome {
  readonly status: number;
  readonly detail?: string | undefined;
}

const outcomeCause = ({ status, detail }: HttpOutcome) => ({
  status,
  ...(detail !== undefined && { detail }),
});

export const tokenInvalid = (outcome: HttpOutcome): PushTokenInvalid =>
  PushTokenInvalid.make({ cause: outcomeCause(outcome) });

export const notAccepted = (outcome: HttpOutcome): PushNotAccepted =>
  PushNotAccepted.make({ cause: outcomeCause(outcome) });
