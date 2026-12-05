import type { APIRequestContext } from "@playwright/test";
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
    salt: Schema.optional(Schema.String),
    cost: Schema.optional(Schema.Number),
    keyLength: Schema.optional(Schema.Number),
    keyPrefix: Schema.optional(Schema.String),
    memoryCost: Schema.optional(Schema.Number),
    parallelism: Schema.optional(Schema.Number),
    expiresAt: Schema.optional(Schema.Number),
  }),
  signature: Schema.optional(Schema.String),
});

/**
 * Fetches and solves a live ALTCHA PoW challenge from the preview server using the exact
 * same `altcha-lib` KDFs the server verifies, returning `{ "x-altcha": base64Payload }`
 * (or `{}` when the server responds `204` indicating no challenge is required).
 */
export const solveAltchaHeader = async (
  request: APIRequestContext,
  scope: BotScope,
): Promise<Record<string, string>> => {
  const res = await request.get(`/api/v1/bot-protection/challenges/${scope}`);
  if (res.status() === 204) return {};
  if (!res.ok()) {
    throw new Error(`ALTCHA challenge fetch failed for ${scope}: HTTP ${res.status()}`);
  }
  const decoded = await decodeJson(res, ChallengeSchema);
  const parameters: Challenge["parameters"] = {
    algorithm: decoded.parameters.algorithm,
    nonce: decoded.parameters.nonce,
    salt: decoded.parameters.salt ?? "",
    cost: decoded.parameters.cost ?? 1,
    keyLength: decoded.parameters.keyLength ?? 32,
    keyPrefix: decoded.parameters.keyPrefix ?? "0",
  };
  if (decoded.parameters.memoryCost !== undefined) {
    parameters.memoryCost = decoded.parameters.memoryCost;
  }
  if (decoded.parameters.parallelism !== undefined) {
    parameters.parallelism = decoded.parameters.parallelism;
  }
  if (decoded.parameters.expiresAt !== undefined) {
    parameters.expiresAt = decoded.parameters.expiresAt;
  }
  const challenge: Challenge = { parameters };
  if (decoded.signature !== undefined) challenge.signature = decoded.signature;

  const algorithm = challenge.parameters.algorithm.toUpperCase();
  const deriveKey = algorithm.includes("ARGON2") ? deriveArgon2id : derivePbkdf2;
  const solution = await solveChallenge({ challenge, deriveKey });
  if (solution === null) {
    throw new Error(`Failed to solve ALTCHA challenge for scope ${scope}`);
  }
  const payload = Buffer.from(JSON.stringify({ challenge, solution })).toString("base64");
  return { "x-altcha": payload };
};
