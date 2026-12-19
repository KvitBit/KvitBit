/**
 * Web PWA `LocalPersistence`: re-exports the IndexedDB adapter (`kvitbit-pwa:*` databases)
 * so Metro resolves `./persistence` to IndexedDB on web and SQLite/memory on native.
 */
import { layer } from "./idb/persistence.web";

export {
  browserIdbEnvironment,
  type IdbEnvironment,
  layer,
  parseScope,
} from "./idb/persistence.web";
export const defaultLayer = layer();
