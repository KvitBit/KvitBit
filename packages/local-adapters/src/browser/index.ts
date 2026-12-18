/**
 * Shared browser local adapters (IndexedDB, Web Locks, BroadcastChannel, Web Storage) for
 * web (`WEB_NAMESPACE`) and mobile PWA (`PWA_NAMESPACE`).
 */

export { readBrowser } from "./browser";
export {
  browserCoordinationEnvironment,
  type ConnectivityTarget,
  type CoordinationEnvironment,
  coordinationLayer,
  type LockRequester,
  type NoticeChannel,
} from "./coordination";
export { Bodies } from "./idb/bodies";
export { type Connection, makeConnection } from "./idb/connection";
export { classify } from "./idb/errors";
export {
  browserIdbEnvironment,
  type IdbEnvironment,
  parseScope,
  persistenceLayer,
} from "./idb/persistence";
export type { TxBody, TxSpec } from "./idb/request";
export { SCOPE_VERSION } from "./idb/schema";
export { scopeStorage } from "./idb/scope-storage";
export {
  browserKeyValueEnvironment,
  type KeyValueEnvironment,
  keyValueLayer,
} from "./key-value";
export {
  type BrowserNamespace,
  databaseNameFor,
  keyForPwa,
  PWA_NAMESPACE,
  WEB_NAMESPACE,
} from "./namespace";
