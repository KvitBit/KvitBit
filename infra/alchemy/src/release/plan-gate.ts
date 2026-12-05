import type { StackPlan } from "alchemy/Alchemist";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import { failure } from "./support";

type DeploymentPlan = StackPlan["native"];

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

const isReplaceableInstance = (fqn: string, type: string) =>
  type === "GCP.Compute.Instance" && replaceableResource.test(fqn);

export const gateNativeDeploymentPlan = Effect.fn(function* (plan: DeploymentPlan) {
  for (const [fqn, node] of Record.toEntries(plan.resources)) {
    if (
      (node.action === "replace" || node.state?.status === "replaced") &&
      !isReplaceableInstance(fqn, node.resource.Type)
    ) {
      return yield* failure("Alchemy plans to replace a protected or unrecognized resource");
    }
  }
  for (const [fqn, node] of Record.toEntries(plan.deletions)) {
    if (node !== undefined && !isReplaceableInstance(fqn, node.resource.Type)) {
      return yield* failure("Alchemy plans to remove a protected or unrecognized resource");
    }
  }
});

const hasDeletion = <A>(nodes: Record.ReadonlyRecord<string, A | undefined>) =>
  Arr.some(Record.values(nodes), (node) => node !== undefined);

export const gateNativeAdoptionPlan = Effect.fn(function* (plan: DeploymentPlan) {
  const replacing = Arr.some(
    Record.values(plan.resources),
    (node) => node.action === "replace" || node.state?.status === "replaced",
  );
  if (replacing || hasDeletion(plan.deletions) || hasDeletion(plan.actionDeletions)) {
    return yield* failure(
      "Adoption requires an Alchemy plan without resource removals or replacements",
    );
  }
});
