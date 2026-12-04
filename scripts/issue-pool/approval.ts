import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const DecisionInput = Schema.Union([
  Schema.Tuple([Schema.Literal("human-required")]),
  Schema.Tuple([Schema.Literal("agent-decision")]),
  Schema.Tuple([
    Schema.Literal("agent-decision"),
    Schema.Literals(["resolved", "needs-human", "inconclusive"]),
  ]),
]);

export const approvalAction = (input: typeof DecisionInput.Type) => {
  const [classification, councilVerdict] = input;
  if (classification === "human-required") return "park-for-human";
  if (councilVerdict === undefined) return "consult-council";
  return councilVerdict === "resolved" ? "release-to-planned" : "park-for-human";
};

if (import.meta.main) {
  const decoded = Schema.decodeUnknownResult(DecisionInput)(process.argv.slice(2));
  if (Result.isFailure(decoded)) {
    process.stderr.write(
      "Expected human-required or agent-decision [resolved|needs-human|inconclusive]\n",
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${approvalAction(decoded.success)}\n`);
  }
}
