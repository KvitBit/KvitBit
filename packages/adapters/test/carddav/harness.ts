/** Local TLS server, pinned-egress policy and failure rendering shared by the CardDAV tests. */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  type CarddavError,
  CarddavRefused,
  CarddavUnavailable,
  type EgressPolicy,
} from "../../src/carddav";
import { CA, CERT, KEY } from "./fixtures";

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly host: string | null;
  readonly authorization: string | null;
  readonly ifNoneMatch: string | null;
  readonly body: string;
}

const record = (req: Request) =>
  Effect.promise(() => req.text()).pipe(
    Effect.map(
      (body): Seen => ({
        method: req.method,
        path: new URL(req.url).pathname,
        host: req.headers.get("host"),
        authorization: req.headers.get("authorization"),
        ifNoneMatch: req.headers.get("if-none-match"),
        body,
      }),
    ),
  );

/** HTTPS server on 127.0.0.1 with a cert for `carddav.test` and `other.test`. */
const serve = (
  handler: (seen: Seen) => Effect.Effect<Response>,
  /** Serve certificates only for these SNI names, so a missing SNI fails the handshake. */
  sniOnly?: readonly string[],
) => {
  const seen: Seen[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls:
      sniOnly === undefined
        ? { cert: CERT, key: KEY }
        : Arr.map(sniOnly, (serverName) => ({ serverName, cert: CERT, key: KEY })),
    fetch: (req) =>
      Effect.runPromise(
        record(req).pipe(
          Effect.tap((entry) => Effect.sync(() => seen.push(entry))),
          Effect.flatMap(handler),
        ),
      ),
  });
  return { server, seen, port: server.port ?? 0 };
};

/** Test policy resolving from `table`; loopback passes only when `allowLoopback`. */
export const testPolicy = (options: {
  readonly port: number;
  readonly table: Readonly<Record<string, readonly string[]>>;
  readonly allowLoopback?: boolean;
}): { policy: Partial<EgressPolicy>; lookups: string[] } => {
  const lookups: string[] = [];
  return {
    lookups,
    policy: {
      resolve: (host) =>
        Effect.sync(() => {
          lookups.push(host);
          return options.table[host] ?? [];
        }),
      ca: CA,
      allowedPorts: new Set([options.port]),
      isAllowedAddress: (ip) => (options.allowLoopback ?? true) && ip === "127.0.0.1",
    },
  };
};

const render = (error: CarddavError): string => {
  if (Schema.is(CarddavUnavailable)(error)) {
    return `CarddavUnavailable ${error.reason} ${error.detail}`;
  }
  if (Schema.is(CarddavRefused)(error)) {
    return `CarddavRefused ${error.detail}`;
  }
  return "unknown";
};

/** Runs `effect` and returns "success" or `Tag reason detail` of its failure. */
export const outcome = (effect: Effect.Effect<unknown, CarddavError>): Promise<string> =>
  Effect.runPromise(effect.pipe(Effect.match({ onSuccess: () => "success", onFailure: render })));

export const startServer = (handler: (seen: Seen) => Effect.Effect<Response>) => serve(handler);

/** A server holding certificates only for `names`; a connect without matching SNI fails. */
export const startSniServer = (names: readonly string[]) =>
  serve(() => Effect.succeed(new Response("ok")), names);
