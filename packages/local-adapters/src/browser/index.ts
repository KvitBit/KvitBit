/**
 * Shared browser local adapters (IndexedDB, Web Locks, BroadcastChannel, Web Storage) for
 * web (`WEB_NAMESPACE`) and mobile PWA (`PWA_NAMESPACE`).
 */

export {
  type CoordinationEnvironment,
  coordinationLayer,
  type LockRequester,
  type NoticeChannel,
} from "./coordination";
export { Bodies } from "./idb/bodies";
export { type Connection, makeConnection } from "./idb/connection";
export { classify } from "./idb/errors";
export { type IdbEnvironment, parseScope, persistenceLayer } from "./idb/persistence";
export type { TxBody, TxSpec } from "./idb/request";
export { SCOPE_VERSION } from "./idb/schema";
export { scopeStorage } from "./idb/scope-storage";
export { type KeyValueEnvironment, keyValueLayer, makeKeyValue } from "./key-value";
export { databaseNameFor, PWA_NAMESPACE, WEB_NAMESPACE } from "./namespace";
