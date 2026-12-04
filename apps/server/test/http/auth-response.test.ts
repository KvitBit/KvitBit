import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { fromWebResponse } from "../../src/auth/routes";

test("the Google callback sets the session separately from clearing OAuth state", async () => {
  const headers = new Headers({ location: "/onboarding" });
  headers.append("set-cookie", "__Secure-kvitbit.state=; Max-Age=0; Path=/; Secure");
  headers.append(
    "set-cookie",
    "__Secure-kvitbit.session_token=fixture; Path=/; HttpOnly; Secure; SameSite=Lax",
  );
  const adapted = await Effect.runPromise(
    fromWebResponse(new Response(null, { status: 302, headers })),
  );
  const response = HttpServerResponse.toWeb(adapted);
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/onboarding");
  expect(response.headers.getSetCookie()).toEqual(headers.getSetCookie());
});
