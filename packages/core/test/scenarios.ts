/**
 * Cross-workspace test fixtures and scenario helpers exported for external package tests
 * (such as `@kvitbit/adapters` importers and `@kvitbit/ui-port` recurring detach tests).
 */
export { fixing, onboard, registry } from "./e2e/documents-fixtures";
export { account, asCaller, member, runCore, WORKSPACE_A } from "./helpers";
export {
  as,
  DocumentsStub,
  job,
  ok,
  scenario,
  templateInput,
  templateView,
} from "./modules/recurring/fixtures";
