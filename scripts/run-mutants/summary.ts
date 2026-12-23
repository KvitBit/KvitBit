import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Str from "effect/String";

export const appendStepSummary = Effect.fn("RunMutants.appendStepSummary")(function* (params: {
  readonly summaryPath: string;
  readonly stepSummaryPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(params.summaryPath);
  if (!exists) return;
  const content = yield* fs.readFileString(params.summaryPath);
  if (content === "") return;
  const payload = Str.endsWith("\n")(content) ? content : `${content}\n`;
  yield* fs.writeFileString(params.stepSummaryPath, payload, { flag: "a" });
});
