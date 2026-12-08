/**
 * A boot stage (src/entry.ts): evaluates the API contract's endpoints in a task of their own,
 * before the client wiring. It re-exports only `Api`, so the stage keeps no other export alive.
 */
export { Api } from "@kvitbit/api-contract";
