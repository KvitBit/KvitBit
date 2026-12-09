import { expect, test } from "bun:test";
import { UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import { NativeModules } from "react-native";
import { credentialsFor, makeApiRunner } from "./api-client-runtime";

test("disposing a session runtime resolves an in-flight call as cancelled", async () => {
  const runtime = makeApiRunner("https://kvitbit.test", credentialsFor(null), () => "en");
  const started = Promise.withResolvers<void>();
  const pending = runtime.run(() =>
    Effect.sync(started.resolve).pipe(Effect.andThen(Effect.never)),
  );
  await started.promise;
  await runtime.dispose();
  expect(await pending).toEqual({ _tag: "Err", error: UiError.cancelled });
});

test("the session API sends the app version with existing auth and locale headers", async () => {
  const received = Promise.withResolvers<Headers>();
  using server = Bun.serve({
    port: 0,
    fetch: (request) => {
      received.resolve(request.headers);
      return Response.json({ _tag: "Unavailable" }, { status: 503 });
    },
  });
  const runtime = makeApiRunner(server.url.origin, credentialsFor("token"), () => "en");
  const appInfoModule = "KvitbitAppInfo";
  const initialAppInfo = NativeModules[appInfoModule];
  NativeModules[appInfoModule] = { versionCode: "15" };
  try {
    await runtime.run((api) => api.config.getConfig());
    const headers = await received.promise;
    expect(headers.get("x-kvitbit-app-version")).toBe("15/5");
    expect(headers.get("authorization")).toBe("Bearer token");
    expect(headers.get("accept-language")).toBe("en");
  } finally {
    NativeModules[appInfoModule] = initialAppInfo;
    await runtime.dispose();
  }
});
