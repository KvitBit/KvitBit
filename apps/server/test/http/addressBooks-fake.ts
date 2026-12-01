/** A fake `AddressBooks` for HTTP tests; unset methods die (the core service is tested in core). */
import { AddressBooks } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

type Service = AddressBooks["Service"];

const unwired = Effect.die("AddressBooks fake: method not set");

export const fakeAddressBooks = (overrides: Partial<Service> = {}) =>
  Layer.succeed(AddressBooks, {
    list: () => unwired,
    get: () => unwired,
    create: () => unwired,
    update: () => unwired,
    remove: () => unwired,
    getBackend: () => unwired,
    setBackend: () => unwired,
    browse: () => unwired,
    adopt: () => unwired,
    refresh: () => unwired,
    ...overrides,
  });
