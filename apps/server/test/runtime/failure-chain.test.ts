import { describe, expect, test } from "bun:test";
import { StoreUnavailable } from "@kvitbit/core/ports";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as SqlError from "effect/sql/SqlError";
import { failureChain } from "../../src/logging/failure";
import { makeServerLogger } from "../../src/logging/logger";
import { unavailable, writeErrors } from "../../src/persistence/errors";

const PRIVATE = "private-value@example.test";

const driverError = (code: string) =>
  Object.assign(new Error(`terminating connection for ${PRIVATE}`), {
    name: "error",
    code,
    severity: "FATAL",
  });

const sqlFailure = (reason: SqlError.SqlErrorReason) => SqlError.SqlError.make({ reason });

describe("failureChain", () => {
  test("names tags, error names and SQLSTATE codes without message text", () => {
    const sql = sqlFailure(
      SqlError.ConnectionError.make({ cause: driverError("57P01"), message: PRIVATE }),
    );
    const chain = StoreUnavailable.make({ cause: sql }).pipe(Cause.fail, failureChain);
    expect(chain).toBe("Fail > StoreUnavailable > SqlError > ConnectionError > error(57P01)");
    expect(chain).not.toContain(PRIVATE);
  });

  test("keeps Node system codes and drops unsafe labels and codes", () => {
    const system = Object.assign(new Error(PRIVATE), { code: "ECONNRESET" });
    expect(failureChain(new Error("outer", { cause: system }))).toBe("Error > Error(ECONNRESET)");
    expect(failureChain({ _tag: PRIVATE, code: PRIVATE })).toBe("Object");
    expect(failureChain(PRIVATE)).toBe("String");
    expect(failureChain(Cause.die(42))).toBe("Die > Value");
    expect(failureChain(Cause.interrupt())).toBe("Interrupt");
  });

  test("stops at six links on a cyclic chain and survives throwing getters", () => {
    const cyclic = { _tag: "Loop" };
    Object.assign(cyclic, { cause: cyclic });
    expect(failureChain(cyclic)).toBe("Loop > Loop > Loop > Loop > Loop > Loop");
    const hostile = Object.defineProperty({}, "_tag", {
      get: () => {
        throw new Error(PRIVATE);
      },
    });
    expect(failureChain(hostile)).toBe("UnreadableFailure");
  });
});

const captured = <A, E>(effect: Effect.Effect<A, E>) => {
  const lines: Array<string> = [];
  const layer = Logger.layer([
    makeServerLogger({ format: "json", write: (line) => lines.push(line) }),
  ]);
  return Effect.runPromise(effect.pipe(Effect.ignore, Effect.provide(layer))).then(() => lines);
};

describe("database failure logging", () => {
  test("logs the SQL reason chain once when a failure becomes StoreUnavailable", async () => {
    const failure = sqlFailure(SqlError.UnknownError.make({ cause: driverError("42P01") }));
    const lines = await failure.pipe(Effect.fail, unavailable, captured);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"failure":"SqlError > UnknownError > error(42P01)"');
    expect(lines[0]).toContain('"event":"database_operation_failed"');
    expect(lines[0]).not.toContain(PRIVATE);
  });

  test("stays quiet for retried lock conflicts and handled unique violations", async () => {
    const deadlock = sqlFailure(SqlError.DeadlockError.make({ cause: driverError("40P01") }));
    expect(await deadlock.pipe(Effect.fail, unavailable, captured)).toEqual([]);
    const unique = sqlFailure(
      SqlError.UniqueViolation.make({ cause: driverError("23505"), constraint: "contacts_pkey" }),
    );
    expect(await unique.pipe(Effect.fail, writeErrors("contacts"), captured)).toEqual([]);
    const other = sqlFailure(SqlError.ConstraintError.make({ cause: driverError("23503") }));
    expect(await other.pipe(Effect.fail, writeErrors("contacts"), captured)).toHaveLength(1);
  });
});
