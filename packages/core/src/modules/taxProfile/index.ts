/** Tax Profile module: the Workspace's optional DPFDP7 taxpayer facts. */
export { makeTaxProfiles, TaxProfilesLive } from "./layer";
export type { TaxProfileRow } from "./repo";
export {
  TaxProfilesRepo,
  TaxProfilesRepoMemory,
} from "./repo";
export { type TaxProfileRule, taxProfileIssues } from "./validate";
