import type { Issue } from "@kvitbit/domain/contract";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";

/** The `rule` param of a Tax Profile validation issue. */
export const ruleOf = (issue: Issue) =>
  Option.getOrUndefined(EffectRecord.get(issue.params ?? {}, "rule"));
