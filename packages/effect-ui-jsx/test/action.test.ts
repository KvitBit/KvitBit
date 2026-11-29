import { expect, test } from "bun:test";
import { assertActionOwner, createSend } from "../src/runtime";

test("send preserves a frozen message and records its owner", () => {
  const owner = Symbol("owner");
  const foreignOwner = Symbol("foreign");
  const message = Object.freeze({ _tag: "Clicked" });
  const send = createSend<typeof message>(owner);

  expect(Object.is(send(message), message)).toBe(true);
  expect(() => assertActionOwner(owner, message)).not.toThrow();
  expect(() => assertActionOwner(foreignOwner, message)).toThrow(
    "Action belongs to a different component",
  );
});

test("update accepts unstamped messages", () => {
  expect(() => assertActionOwner(Symbol("owner"), { _tag: "Loaded" })).not.toThrow();
});
