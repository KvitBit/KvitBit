import { describe, expect, test } from "bun:test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { loadSystemNotice, resolveSystemNotice } from "../../src/config-contract";

const load = (env: Record<string, string>) =>
  Effect.runSyncExit(
    loadSystemNotice.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))),
  );

describe("system notice config", () => {
  test("absent env yields no notice", () => {
    expect(resolveSystemNotice({})).toEqual({ ok: true, value: undefined });
    expect(resolveSystemNotice({ cs: "  ", en: "" })).toEqual({ ok: true, value: undefined });
    expect(load({})).toEqual(Exit.succeed(Option.none()));
  });

  test("both languages yield a notice with default info severity", () => {
    expect(
      load({ KVITBIT_SYSTEM_NOTICE_CS: " Údržba ", KVITBIT_SYSTEM_NOTICE_EN: "Maintenance" }),
    ).toEqual(
      Exit.succeed(Option.some({ severity: "info", text: { cs: "Údržba", en: "Maintenance" } })),
    );
  });

  test("explicit severity is kept", () => {
    const result = resolveSystemNotice({ cs: "a", en: "b", severity: "critical" });
    expect(result).toEqual({
      ok: true,
      value: { severity: "critical", text: { cs: "a", en: "b" } },
    });
  });

  test.each([
    [{ cs: "a" }, "KVITBIT_SYSTEM_NOTICE_EN"],
    [{ en: "b" }, "KVITBIT_SYSTEM_NOTICE_CS"],
    [{ severity: "info" }, "KVITBIT_SYSTEM_NOTICE_SEVERITY"],
    [{ cs: "a", en: "b", severity: "urgent" }, "KVITBIT_SYSTEM_NOTICE_SEVERITY"],
  ])("rejects %o", (raw, field) => {
    expect(resolveSystemNotice(raw)).toMatchObject({ ok: false, error: { field } });
  });

  test("loader fails on a half notice", () => {
    const exit = load({ KVITBIT_SYSTEM_NOTICE_CS: "a" });
    expect(Exit.isFailure(exit)).toBe(true);
  });
});
