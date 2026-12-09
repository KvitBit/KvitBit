import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fetchSession, SessionState } from "../../src/app/session";
import { testLocalStore } from "../support/local-store";

const USER = { id: "u1", email: "ada@example.com", name: "Ada", emailVerified: true };

const sessionFrom = (body: {
  readonly user: typeof USER;
  readonly sharedDevice?: unknown;
}): Promise<SessionState> => {
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: Parameters<typeof fetch>[0]) =>
        Promise.resolve(
          new URL(String(input)).pathname === "/api/auth/get-session"
            ? Response.json(body)
            : Response.json([]),
        ),
      { preconnect: () => undefined },
    ),
  );
  return Effect.runPromise(fetchSession.pipe(Effect.provide(testLocalStore())));
};

const sharedDeviceOf = (state: SessionState) =>
  state._tag === "SignedIn" ? state.sharedDevice : `not signed in: ${state._tag}`;

afterEach(() => {
  mock.restore();
});

describe("session: shared device", () => {
  test("get-session's top-level sharedDevice reaches the signed-in state", async () => {
    expect(sharedDeviceOf(await sessionFrom({ user: USER, sharedDevice: true }))).toBe(true);
  });

  test("an absent or malformed flag is a kept-offline session, still signed in", async () => {
    expect(sharedDeviceOf(await sessionFrom({ user: USER }))).toBe(false);
    expect(sharedDeviceOf(await sessionFrom({ user: USER, sharedDevice: "yes" }))).toBe(false);
    expect(sharedDeviceOf(await sessionFrom({ user: USER, sharedDevice: false }))).toBe(false);
  });

  test("the server-rendered session state keeps the flag through hydration", () => {
    const hydrated = (extra: { readonly sharedDevice?: boolean }) =>
      Effect.runSync(
        Schema.decodeEffect(SessionState)({
          _tag: "SignedIn",
          user: { ...USER, feedbackEnabled: false },
          workspaces: [],
          ...extra,
        }),
      );
    expect(sharedDeviceOf(hydrated({ sharedDevice: true }))).toBe(true);
    expect(sharedDeviceOf(hydrated({}))).toBeUndefined();
  });
});
