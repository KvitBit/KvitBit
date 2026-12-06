import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { ReleaseError } from "./ledger";

export const failure = (message: string) => ReleaseError.make({ message });
export const config = <A>(value: Config.Config<A>) =>
  Effect.mapError(value, () => failure("Missing or invalid release configuration"));
// @effect-diagnostics-next-line missingPipeableSignature:off -- Construct a decoder at the I/O boundary.
export function decode<S extends Schema.Decoder<unknown, never>>(schema: S, message: string) {
  const parse = Schema.decodeUnknownEffect(schema);
  return (value: Parameters<typeof parse>[0]) =>
    Effect.mapError(parse(value), () => failure(message));
}
export const json = decode(Schema.fromJsonString(Schema.Unknown), "Invalid JSON");

export const command = Effect.fn(function* (
  args: readonly [string, ...string[]],
  options?: { readonly cwd: string; readonly label?: string; readonly allowExitCode?: number },
) {
  const label = options?.label ?? args[0];
  const child = yield* Effect.try({
    try: () =>
      Bun.spawn([...args], {
        cwd: options?.cwd ?? process.cwd(),
        stdout: "pipe",
        stderr: "ignore",
      }),
    catch: () => failure(`${label} could not start`),
  });
  const [code, stdout] = yield* Effect.all(
    [
      Effect.promise(() => child.exited),
      Effect.tryPromise({
        try: () => new Response(child.stdout).text(),
        catch: () => failure(`Could not read ${label} output`),
      }),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.onInterrupt(() => Effect.sync(() => child.kill())));
  if (code !== 0 && code !== options?.allowExitCode) return yield* failure(`${label} failed`);
  return Str.trim(stdout);
});

export const request = Effect.fn(function* (
  url: string,
  init: RequestInit,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const response = yield* Effect.tryPromise<Response, ReleaseError>({
    try: (signal) =>
      fetcher(url, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        redirect: "error",
      }),
    catch: () => failure("Release HTTP request failed"),
  });
  if (!response.ok) return yield* failure(`Release HTTP request returned ${response.status}`);
  return response;
});

export const responseJson = (response: Response) =>
  Effect.tryPromise({
    try: () => response.text(),
    catch: () => failure("Could not read release HTTP response"),
  }).pipe(Effect.flatMap(json));
