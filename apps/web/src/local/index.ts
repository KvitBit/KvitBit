/**
 * The web's local-first store (ADR-0014): the only web module that binds IndexedDB, Web Locks,
 * BroadcastChannel, Web Storage and the transport together. Each layer provides
 * `LocalStore | LocalSession` and needs the typed client (`ShellTransportLive` or
 * `makeShellTransport(...)`); only ui-port types leave this directory.
 */

import { type LocalLayer, LocalLayers } from "./layers";

export { makeShellTransport, ShellTransportLive } from "./transport";

/** The browser app: IndexedDB persistence, Web Locks drain, BroadcastChannel notices. */
export const LocalLive: LocalLayer = LocalLayers.live();

/** Demo mode: memory storage over the demo Effect `HttpClient` layer; preferences in Web Storage. */
export const LocalDemo: LocalLayer = LocalLayers.demo();

/** Server rendering: read-through with memory storage; nothing is queued. */
export const LocalServer: LocalLayer = LocalLayers.server();
