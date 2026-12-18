/**
 * Origin-isolation namespaces for browser local adapters (ADR-0014 invariant 5).
 * Web (`kvitbit-web:`) and the mobile PWA (`kvitbit-pwa:`) share an origin and must never
 * list, lock, notify or drop each other's databases or cleanup keys. Every browser adapter
 * takes a required `BrowserNamespace` with no default so callers choose explicitly.
 */

import { DATABASE_PREFIX, type StorageScope } from "@kvitbit/ui-port/local";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

export interface BrowserNamespace {
  readonly databasePrefix: string;
  readonly registryName: string;
  readonly noticeChannel: string;
  readonly lockName: (database: string) => string;
  readonly key: (key: string) => string;
}

export const WEB_NAMESPACE: BrowserNamespace = {
  databasePrefix: DATABASE_PREFIX,
  registryName: "kvitbit-web-registry",
  noticeChannel: "kvitbit-web:store-notices",
  lockName: (database) => database,
  key: (key) => key,
};

// Web and PWA share session epochs but clean up different IndexedDB databases.
export const keyForPwa = (key: string): string =>
  Str.startsWith("kvitbit.cleanup:")(key) || Str.startsWith("kvitbit.redact:")(key)
    ? `kvitbit-pwa:${key}`
    : key;

export const PWA_NAMESPACE: BrowserNamespace = {
  databasePrefix: "kvitbit-pwa:",
  registryName: "kvitbit-pwa-registry",
  noticeChannel: "kvitbit-pwa:store-notices",
  lockName: (database) => `kvitbit-pwa:lock:${database}`,
  key: keyForPwa,
};

const databaseNameForImpl = (namespace: BrowserNamespace, scope: StorageScope): string =>
  scope._tag === "Account"
    ? `${namespace.databasePrefix}${scope.userId}:account`
    : `${namespace.databasePrefix}${scope.userId}:${scope.workspaceId}`;

export const databaseNameFor: {
  (scope: StorageScope): (namespace: BrowserNamespace) => string;
  (namespace: BrowserNamespace, scope: StorageScope): string;
} = Fn.dual(2, databaseNameForImpl);
