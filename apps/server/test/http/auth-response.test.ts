import { expect, test } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Exercise the production Node HTTP server.
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import { fromWebResponse } from "../../src/auth/routes";

test("Node sends the Google session cookie separately from the OAuth state cookie", async () => {
  const headers = new Headers({ location: "/onboarding" });
  headers.append("set-cookie", "__Secure-kvitbit.state=; Max-Age=0; Path=/; Secure");
  headers.append(
    "set-cookie",
    "__Secure-kvitbit.session_token=fixture; Path=/; HttpOnly; Secure; SameSite=Lax",
  );
  const routes = HttpRouter.use((router) =>
    router.add(
      "GET",
      "/api/auth/callback/google",
      fromWebResponse(new Response(null, { status: 302, headers })),
    ),
  );
  const server = HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const services = yield* Layer.build(server);
      yield* HttpServer.addressFormattedWith((address) =>
        Effect.promise(async () => {
          // @effect-diagnostics-next-line globalFetchInEffect:off -- Inspect individual wire cookies before following the redirect.
          const response = await fetch(`${address}/api/auth/callback/google`, {
            redirect: "manual",
          });
          expect(response.status).toBe(302);
          expect(response.headers.get("location")).toBe("/onboarding");
          expect(response.headers.getSetCookie()).toEqual(headers.getSetCookie());
        }),
      ).pipe(Effect.provideContext(services));
    }).pipe(Effect.scoped),
  );
});
