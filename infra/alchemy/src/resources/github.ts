import * as GitHub from "@alchemy.run/github";
import type { Input } from "alchemy/Input";
import { retain } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import type * as Redacted from "effect/Redacted";

export const declareGitHubRepoSettings = Effect.fn("KvitbitStack.declareGitHubRepoSettings")(
  function* (
    target: { readonly owner: string; readonly repository: string },
    variables: Readonly<Record<string, Input<string>>>,
    secrets: Readonly<Record<string, Input<Redacted.Redacted<string>>>>,
  ) {
    for (const [name, value] of Rec.toEntries(variables)) {
      yield* GitHub.Variable(`GitHubVariable-${name}`, { ...target, name, value }).pipe(retain());
    }
    for (const [name, value] of Rec.toEntries(secrets)) {
      yield* GitHub.Secret(`GitHubSecret-${name}`, { ...target, name, value }).pipe(retain());
    }
  },
);
