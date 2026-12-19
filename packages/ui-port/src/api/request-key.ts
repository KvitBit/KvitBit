/**
 * Write headers (ui-port-contracts section 2.3, AG-UI-1): UUIDv7 `Idempotency-Key` generation and
 * `Idempotency-Key` / `If-Match` header builders.
 */

import { type EntityTag, entityTag, type IdempotencyKey } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Random from "effect/Random";
import * as Str from "effect/String";

const hex = (n: number, width: number): string => Fn.pipe(n.toString(16), Str.padStart(width, "0"));

/** RFC 9562 UUIDv7 from the Effect Clock and Random (deterministic under TestClock/seeded Random). */
export const uuidV7: Effect.Effect<string> = Effect.gen(function* () {
  const millis = yield* Clock.currentTimeMillis;
  const bytes: Array<number> = [];
  for (let i = 0; i < 10; i++) {
    const byte = yield* Random.nextIntBetween(0, 255);
    bytes.push(byte);
  }
  const at = (i: number): number => bytes[i] ?? 0;
  const time = hex(Math.floor(millis) % 2 ** 48, 12);
  const randA = hex(0x7000 | (((at(0) << 8) | at(1)) & 0x0fff), 4);
  const randB = hex(0x8000 | (((at(2) << 8) | at(3)) & 0x3fff), 4);
  const tail = Arr.join(
    Arr.map(bytes.slice(4), (b) => hex(b, 2)),
    "",
  );
  return `${Fn.pipe(time, Str.slice(0, 8))}-${Fn.pipe(time, Str.slice(8))}-${randA}-${randB}-${tail}`;
});

export const idempotencyHeaders = (
  key: IdempotencyKey,
): { readonly "idempotency-key": IdempotencyKey } => ({ "idempotency-key": key });

export const ifMatchHeaders = (revision: number): { readonly "if-match": EntityTag } => ({
  "if-match": entityTag(revision),
});
