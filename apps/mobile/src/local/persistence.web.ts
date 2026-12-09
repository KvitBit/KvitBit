/**
 * Web PWA `LocalPersistence`: re-exports the IndexedDB adapter (`kvitbit-pwa:*` databases)
 * so Metro resolves `./persistence` to IndexedDB on web and AsyncStorage on native.
 */
export * from "./idb/persistence.web";

import { layer } from "./idb/persistence.web";
export const defaultLayer = layer();
