/**
 * IndexedDB failures mapped onto the ui-port storage errors (ADR-0014 placement: no DOM error
 * type leaves `@kvitbit/local-adapters`). `ConnectionLost` stays inside `idb/`: the connection turns
 * it into a reopen, and into `StorageUnavailable` once the reopens run out.
 */

import {
  StorageAborted,
  type StorageError,
  StorageQuota,
  StorageUnavailable,
  StorageVersionChanged,
} from "@kvitbit/ui-port/local";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

/** The connection closed under a request (`InvalidStateError`, Safari's `UnknownError`). */
export class ConnectionLost extends Schema.TaggedError<
  ConnectionLost,
  { readonly brand: unique symbol }
>()("ConnectionLost", { reason: Schema.String }) {}

export type IdbError = StorageError | ConnectionLost;

const field = (cause: unknown, key: "name" | "message"): string => {
  if (!Predicate.hasProperty(cause, key)) return "";
  const value = cause[key];
  return Predicate.isString(value) ? value : "";
};

export const describe = (cause: unknown): string => {
  const name = field(cause, "name");
  const message = field(cause, "message");
  const label = name === "" ? "Error" : name;
  return message === "" ? label : `${label}: ${message}`;
};

/** Maps a `DOMException` (or anything a DOM call threw) by its `name`. */
export const classify = (cause: unknown): IdbError => {
  switch (field(cause, "name")) {
    case "QuotaExceededError":
      return StorageQuota.make({});
    case "VersionError":
      return StorageVersionChanged.make({ readOnly: true });
    case "InvalidStateError":
    case "UnknownError":
      return ConnectionLost.make({ reason: describe(cause) });
    default:
      return StorageAborted.make({ reason: describe(cause) });
  }
};

export const isConnectionLost = (error: IdbError): error is ConnectionLost =>
  error._tag === "ConnectionLost";

export const unavailable = (reason: string): StorageUnavailable =>
  StorageUnavailable.make({ reason });
