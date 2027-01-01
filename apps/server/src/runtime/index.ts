import * as Layer from "effect/Layer";
import { ImportSessionWorkflowLive } from "./importSessionWorkflow";
import { WorkflowHandlersLive as CoreWorkflowsLive } from "./workflows";

export { CronsLive } from "./crons";
export {
  ClusterClientRuntimeLive,
  ClusterWorkerRuntimeLive,
  SingleRunnerRuntimeLive,
} from "./runner";

/** Every workflow handler the worker registers. */
export const WorkflowHandlersLive = Layer.mergeAll(CoreWorkflowsLive, ImportSessionWorkflowLive);
