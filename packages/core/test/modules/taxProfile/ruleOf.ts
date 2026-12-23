import type { Issue } from "@kvitbit/domain/contract";
import * as Str from "effect/String";

const PREFIX = "tax_profile.";

/** The rule suffix of a typed `tax_profile.*` validation IssueCode (no `params.rule` tunneling). */
export const ruleOf = (issue: Issue): string | undefined =>
  Str.startsWith(PREFIX)(issue.code) && issue.params === undefined
    ? Str.slice(PREFIX.length)(issue.code)
    : undefined;
