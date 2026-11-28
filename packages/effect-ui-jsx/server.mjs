import { runContentMapper } from "ts-content-mapper";
import { transformEtsx } from "./transform.mjs";

runContentMapper({
  diagnosticSource: "effect-ui-jsx",
  transform(params, context) {
    return transformEtsx(params.content, {
      ...context.openProjectParams.options,
      fileName: params.fileName,
      positionEncoding: context.positionEncoding,
    });
  },
});
