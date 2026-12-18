import { expect, test } from "bun:test";
import {
  ActionEnvelope,
  assertActionOwner,
  createSend,
  unwrapAction,
  unwrapActionFor,
} from "../src/runtime";

test("wraps frozen singletons in per-owner envelopes without mutating or colliding", () => {
  const ownerA = Symbol("ownerA");
  const ownerB = Symbol("ownerB");
  const ping = Object.freeze({ _tag: "Ping" });
  const sendA = createSend<typeof ping>(ownerA);
  const sendB = createSend<typeof ping>(ownerB);

  const actionA = sendA(ping);
  const actionB = sendB(ping);

  expect(actionA[ActionEnvelope]).toBe(true);
  expect(actionA.owner).toBe(ownerA);
  expect(Object.is(actionA.message, ping)).toBe(true);
  expect(actionB.owner).toBe(ownerB);
  expect(Object.is(actionB.message, ping)).toBe(true);

  expect(Object.is(unwrapAction(actionA), ping)).toBe(true);
  expect(Object.is(unwrapActionFor(ownerA, actionA), ping)).toBe(true);
  expect(Object.is(unwrapActionFor(ownerB, actionB), ping)).toBe(true);
  expect(() => assertActionOwner(ownerA, actionA)).not.toThrow();
  expect(() => assertActionOwner(ownerB, actionA)).toThrow(
    "Action belongs to a different component",
  );
  expect(() => unwrapActionFor(ownerB, actionA)).toThrow("Action belongs to a different component");
});

test("safely owns primitive, null, and undefined messages", () => {
  const owner = Symbol("owner");
  const foreignOwner = Symbol("foreign");
  const send = createSend<string | number | null | undefined>(owner);

  for (const message of ["click", 42, null, undefined] as const) {
    const action = send(message);
    expect(action[ActionEnvelope]).toBe(true);
    expect(action.owner).toBe(owner);
    expect(unwrapAction(action)).toBe(message);
    expect(unwrapActionFor(owner, action)).toBe(message);
    expect(() => assertActionOwner(owner, action)).not.toThrow();
    expect(() => assertActionOwner(foreignOwner, action)).toThrow(
      "Action belongs to a different component",
    );
    expect(() => unwrapActionFor(foreignOwner, action)).toThrow(
      "Action belongs to a different component",
    );
  }
});

test("update boundaries accept unstamped command and subscription messages unchanged", () => {
  const owner = Symbol("owner");
  const commandMessage = { _tag: "Loaded" };

  expect(() => assertActionOwner(owner, commandMessage)).not.toThrow();
  expect(Object.is(unwrapAction(commandMessage), commandMessage)).toBe(true);
  expect(Object.is(unwrapActionFor(owner, commandMessage), commandMessage)).toBe(true);
  expect(unwrapActionFor(owner, "plain-command")).toBe("plain-command");
  expect(unwrapActionFor(owner, null)).toBeNull();
});
