import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { failure } from "./support";

const logPrefix = String.raw`(?:\[\d{2}:\d{2}:\d{2}(?:\.\d{3})?\] INFO: )?`;
const summary = new RegExp(`^${logPrefix}Plan: ([^\\r\\n]+)\\r?$`, "gm");
const resource = new RegExp(`^${logPrefix}\\[([^\\]\\r\\n]+)\\] (replace|delete)\\b`, "gm");
const safeAction = /^\d+ (?:to (?:create|update|adopted)|binding changes|tasks)$/;
const destructiveAction = /^(\d+) to (?:replace|delete)$/;
const replaceableResource = /(?:^|\/)(?:KvitbitRunner\d+|KvitbitMailIngress)$/;

const planSummary = Effect.fn(function* (plan: string) {
  const [first, ...others] = Str.matchAll(plan, summary);
  const actions = first?.[1];
  if (actions === undefined || others.length > 0) {
    return yield* failure("Expected one Alchemy plan summary");
  }
  return actions === "no changes" || actions === "no resources" ? [] : Str.split(actions, ", ");
});

export const gateAdoptionPlan = Effect.fn(function* (output: string) {
  const actions = yield* planSummary(Bun.stripANSI(output));
  if (!Arr.every(actions, (action) => safeAction.test(action))) {
    return yield* failure(
      "Adoption requires an Alchemy plan without resource removals or replacements",
    );
  }
});

export const gateDeploymentPlan = Effect.fn(function* (output: string) {
  const plan = Bun.stripANSI(output);
  const actions = yield* planSummary(plan);
  let destructive = 0;
  for (const action of actions) {
    if (safeAction.test(action)) continue;
    const count = destructiveAction.exec(action)?.[1];
    if (count === undefined) return yield* failure("Unrecognized or unsafe Alchemy plan action");
    destructive += Number(count);
  }

  const affected = [...Str.matchAll(plan, resource)];
  if (
    affected.length !== destructive ||
    !Arr.every(affected, (row) => replaceableResource.test(row[1] ?? ""))
  ) {
    return yield* failure(
      "Alchemy plans to remove or replace a protected or unrecognized resource",
    );
  }
});
