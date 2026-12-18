import type { APIRequestContext, APIResponse } from "@playwright/test";
import { type Challenge, solveChallenge } from "altcha-lib";
import { deriveKey as deriveArgon2id } from "altcha-lib/algorithms/argon2id";
import { deriveKey as derivePbkdf2 } from "altcha-lib/algorithms/pbkdf2";
import * as Schema from "effect/Schema";
import { decodeJson } from "./decode";

export type BotScope =
  | "sign_up"
  | "sign_in"
  | "magic_link"
  | "password_reset"
  | "invitation_accept";

const ChallengeSchema = Schema.Struct({
  parameters: Schema.Struct({
    algorithm: Schema.String,
    nonce: Schema.String,
    salt: Schema.String,
    cost: Schema.Finite,
    keyLength: Schema.Finite,
    keyPrefix: Schema.String,
    memoryCost: Schema.optionalKey(Schema.Finite),
    parallelism: Schema.optionalKey(Schema.Finite),
    expiresAt: Schema.optionalKey(Schema.Finite),
    data: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
      ),
    ),
  }),
  signature: Schema.optionalKey(Schema.String),
});

// Preserve the exact signed challenge object (including parameters.data) so the server's HMAC check passes.
const RawChallengeSchema = Schema.Unknown.pipe(Schema.refine(Schema.is(ChallengeSchema)));

/**
 * Fetches and solves a live ALTCHA PoW challenge from the preview server using the exact
 * same `altcha-lib` KDFs the server verifies, returning `{ "x-altcha": base64Payload }`
 * (or `{}` when the server responds `204` indicating no challenge is required).
 */
export const retryRateLimited = async (send: () => Promise<APIResponse>): Promise<APIResponse> => {
  const response = await send();
  if (response.status() !== 429) return response;
  const seconds = Number(response.headers()["retry-after"] ?? 2);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 15) return response;
  await response.dispose();
  await new Promise<void>((resolve) => setTimeout(resolve, seconds * 1_000));
  return send();
};

export const solveAltchaHeader = async (
  request: APIRequestContext,
  scope: BotScope,
): Promise<Record<string, string>> => {
  const res = await retryRateLimited(() =>
    request.get(`/api/v1/bot-protection/challenges/${scope}`),
  );
  if (!res.ok()) {
    throw new Error(`ALTCHA challenge fetch failed for ${scope}: HTTP ${res.status()}`);
  }
  const challenge: Challenge = await decodeJson(res, RawChallengeSchema);

  if (challenge.signature === undefined || challenge.signature === "")
    throw new Error(`Unsigned ALTCHA challenge for scope ${scope}`);

  const algorithm = challenge.parameters.algorithm.toUpperCase();
  const deriveKey = algorithm.includes("ARGON2") ? deriveArgon2id : derivePbkdf2;
  const solution = await solveChallenge({ challenge, deriveKey });
  if (solution === null) {
    throw new Error(`Failed to solve ALTCHA challenge for scope ${scope}`);
  }
  const payload = Buffer.from(JSON.stringify({ challenge, solution })).toString("base64");
  return { "x-altcha": payload };
};
