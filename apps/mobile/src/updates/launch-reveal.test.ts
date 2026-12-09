import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  hidesNativeSplash,
  initialLaunchReveal,
  type LaunchReveal,
  type LaunchRevealEvent,
  launchLayers,
  nextLaunchReveal,
} from "./launch-reveal";
import type { LaunchGate } from "./launch-update";

const gate = (g: LaunchGate, platform = "android"): LaunchRevealEvent => ({
  kind: "gate",
  gate: g,
  platform,
});

const run = (events: readonly LaunchRevealEvent[], from: LaunchReveal = initialLaunchReveal) =>
  Arr.reduce(events, from, (state, event) => nextLaunchReveal({ state, event }));

describe("launch reveal state machine", () => {
  test("checking → ready plays the splash reveal, then unmounts it", () => {
    const revealing = run([gate("checking"), gate("restoring"), gate("ready")]);
    expect(revealing).toEqual({ kind: "revealing", entry: "splash" });
    expect(launchLayers({ gate: "ready", reveal: revealing })).toEqual({
      base: "routes",
      overlay: "reveal-splash",
    });
    const done = run([{ kind: "revealed" }], revealing);
    expect(done).toEqual({ kind: "done" });
    expect(launchLayers({ gate: "ready", reveal: done })).toEqual({
      base: "routes",
      overlay: "none",
    });
  });

  test("updating → ready settles the loader over the app, then reveals from it", () => {
    const settling = run([gate("checking"), gate("updating"), gate("ready")]);
    expect(settling).toEqual({ kind: "settling" });
    expect(launchLayers({ gate: "ready", reveal: settling })).toEqual({
      base: "routes",
      overlay: "settling",
    });
    const revealing = run([{ kind: "settled" }], settling);
    expect(revealing).toEqual({ kind: "revealing", entry: "updating" });
    expect(launchLayers({ gate: "ready", reveal: revealing }).overlay).toBe("reveal-updating");
    expect(run([{ kind: "revealed" }], revealing)).toEqual({ kind: "done" });
  });

  test("the loader keeps its slot while the session restores after an update", () => {
    const updating = run([gate("updating"), gate("restoring")]);
    expect(updating).toEqual({ kind: "updating" });
    expect(launchLayers({ gate: "restoring", reveal: updating })).toEqual({
      base: "none",
      overlay: "loader",
    });
    expect(launchLayers({ gate: "updating", reveal: updating })).toEqual({
      base: "none",
      overlay: "loader",
    });
  });

  test("a required update skips every reveal", () => {
    for (const from of [
      initialLaunchReveal,
      run([gate("updating")]),
      run([gate("updating"), gate("ready")]),
      run([gate("ready")]),
    ]) {
      const state = run([gate("required"), gate("ready")], from);
      expect(state).toEqual({ kind: "done" });
    }
    expect(launchLayers({ gate: "required", reveal: run([gate("ready")]) })).toEqual({
      base: "required",
      overlay: "none",
    });
  });

  test("web has no native splash to reveal", () => {
    expect(run([gate("checking", "web"), gate("ready", "web")])).toEqual({ kind: "done" });
  });

  test("OTA-reloaded launches skip the splash reveal after restoring", () => {
    expect(
      run([
        { kind: "gate", gate: "restoring", platform: "android", restarted: true },
        { kind: "gate", gate: "ready", platform: "android", restarted: true },
      ]),
    ).toEqual({ kind: "done" });
  });

  test("gates are idempotent and stray events are ignored", () => {
    for (const state of [
      initialLaunchReveal,
      run([gate("updating")]),
      run([gate("updating"), gate("ready")]),
      run([gate("ready")]),
      run([gate("ready"), { kind: "revealed" }]),
    ]) {
      for (const g of ["required", "updating", "checking", "restoring", "ready"] as const) {
        const once = run([gate(g)], state);
        expect(run([gate(g)], once)).toBe(once);
      }
    }
    expect(run([{ kind: "settled" }, { kind: "revealed" }])).toEqual(initialLaunchReveal);
  });

  test("the native splash stays up until a matching surface is on screen", () => {
    const visible = (g: LaunchGate, reveal: LaunchReveal) =>
      hidesNativeSplash(launchLayers({ gate: g, reveal }));
    expect(visible("checking", initialLaunchReveal)).toBe(false);
    expect(visible("restoring", initialLaunchReveal)).toBe(false);
    // The splash reveal overlay hides it from its own first frame.
    expect(visible("ready", run([gate("ready")]))).toBe(false);
    expect(visible("updating", run([gate("updating")]))).toBe(true);
    expect(visible("required", run([gate("required")]))).toBe(true);
    expect(visible("ready", run([gate("ready", "web")]))).toBe(true);
  });
});
