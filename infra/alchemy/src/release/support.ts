import * as Arr from "effect/Array";
import type * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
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

const secretName = /TOKEN|SECRET|PASSPHRASE|KEY|PASSWORD/i;
// Credentials the environment walk cannot see: authorization headers, URL userinfo, and
// Google access tokens minted inside the child.
const credentialPatterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[^\s"',]+/gi, "$1 [redacted]"],
  [/\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@"],
  [/\bya29\.[\w.-]+/g, "[redacted]"],
];
// Config's provider sizes an array node by its largest numeric name segment.
const maxArrayKeys = 256;
// Shorter values ("true", "1") are flags, and redacting them would mangle every line.
const minSecretLength = 8;
const stderrTail = 60;

const secretLines = (name: string, value: string | undefined) =>
  value !== undefined && secretName.test(name)
    ? Arr.filter(
        Arr.map(Str.split(value, "\n"), Str.trim),
        (line) => line.length >= minSecretLength,
      )
    : [];

const childKeys = (node: ConfigProvider.Node | undefined): ReadonlyArray<string> => {
  if (node?._tag === "Record") return [...node.keys];
  return node?._tag === "Array" ? Arr.makeBy(Math.min(node.length, maxArrayKeys), String) : [];
};

// Walks the environment through Config's provider, which splits names on "_".
const environmentSecrets = (
  provider: ConfigProvider.ConfigProvider,
  path: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>> =>
  provider.load(path).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.flatMap((node) =>
      Effect.forEach(childKeys(node), (key) => environmentSecrets(provider, [...path, key]), {
        concurrency: "unbounded",
      }).pipe(
        Effect.map((nested) => [
          ...secretLines(Arr.join(path, "_"), path.length === 0 ? undefined : node?.value),
          ...Arr.flatten(nested),
        ]),
      ),
    ),
  );

const assignment = /^([^=]+)=([\s\S]*)$/;
const argumentSecrets = (args: ReadonlyArray<string>) =>
  Arr.flatMap(args, (arg) => {
    const fields = assignment.exec(arg);
    return fields === null ? [] : secretLines(fields[1] ?? "", fields[2]);
  });

/** Redacts secret environment and `NAME=value` argument values, and inline credentials. */
export const makeRedactor = Effect.fn(function* (args: ReadonlyArray<string>) {
  const provider = yield* ConfigProvider.ConfigProvider;
  const secrets = Arr.sort(
    [...new Set([...(yield* environmentSecrets(provider, [])), ...argumentSecrets(args)])],
    Order.mapInput(Order.Number, (value: string) => -value.length),
  );
  return (line: string) =>
    Arr.reduce(
      credentialPatterns,
      Arr.reduce(secrets, line, (text, secret) => Str.replaceAll(text, secret, "[redacted]")),
      (text, [pattern, replacement]) => Str.replace(pattern, replacement)(text),
    );
});

const drainStderr = (
  stderr: ReadableStream<Uint8Array>,
  redact: (line: string) => string,
  label: string,
) =>
  Stream.fromReadableStream({
    evaluate: () => stderr,
    onError: () => failure(`Could not read ${label} errors`),
  }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map(redact),
    Stream.tap((line) => Effect.sync(() => process.stderr.write(`${line}\n`))),
    Stream.runFold(
      (): ReadonlyArray<string> => [],
      (lines, line) => Arr.takeRight([...lines, line], stderrTail),
    ),
  );

const failureDetail = (code: number, lines: ReadonlyArray<string>) =>
  `exit code ${code}${lines.length === 0 ? "" : `; last stderr lines:\n${Arr.join(lines, "\n")}`}`;

/**
 * Runs a subprocess and returns its trimmed stdout. Its stderr is redacted, copied to this
 * process's stderr while it runs, and its tail is included in the failure.
 */
export const command = Effect.fn(function* (
  args: readonly [string, ...string[]],
  options?: { readonly cwd: string; readonly label?: string; readonly allowExitCode?: number },
) {
  const label = options?.label ?? args[0];
  const redact = yield* makeRedactor(args);
  const child = yield* Effect.try({
    try: () =>
      Bun.spawn([...args], {
        cwd: options?.cwd ?? process.cwd(),
        stdout: "pipe",
        stderr: "pipe",
      }),
    catch: () => failure(`${label} could not start`),
  });
  const [code, stdout, stderr] = yield* Effect.all(
    [
      Effect.promise(() => child.exited),
      Effect.tryPromise({
        try: () => new Response(child.stdout).text(),
        catch: () => failure(`Could not read ${label} output`),
      }),
      drainStderr(child.stderr, redact, label),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.onInterrupt(() => Effect.sync(() => child.kill())));
  if (code !== 0 && code !== options?.allowExitCode) {
    return yield* failure(`${label} failed with ${failureDetail(code, stderr)}`);
  }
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
