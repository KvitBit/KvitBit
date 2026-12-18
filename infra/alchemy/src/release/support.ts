import * as Arr from "effect/Array";
import type * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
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
const outputTail = 60;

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

interface Drained {
  readonly text: string;
  readonly tail: ReadonlyArray<string>;
}

// A diagnostic line is redacted, copied to this process's stderr, and kept in the failure tail.
const diagnose = (tail: ReadonlyArray<string>, line: string) => {
  process.stderr.write(`${line}\n`);
  return Arr.takeRight([...tail, line], outputTail);
};

const drain = (
  stream: ReadableStream<Uint8Array>,
  redact: (line: string) => string,
  options: { readonly name: string; readonly diagnostic: boolean; readonly keep: boolean },
) =>
  Stream.fromReadableStream({
    evaluate: () => stream,
    onError: () => failure(`Could not read ${options.name}`),
  }).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runFoldEffect(
      (): Drained => ({ text: "", tail: [] }),
      (drained, line) =>
        Effect.sync(() => ({
          text: options.keep ? `${drained.text}${line}\n` : "",
          tail: options.diagnostic ? diagnose(drained.tail, redact(line)) : drained.tail,
        })),
    ),
  );

const tailSection = (stream: string, lines: ReadonlyArray<string>) =>
  lines.length === 0 ? [] : [`last ${stream} lines:\n${Arr.join(lines, "\n")}`];

const failureDetail = (code: number, stdout: Drained, stderr: Drained) =>
  Arr.join(
    [
      `exit code ${code}`,
      ...tailSection("stdout", stdout.tail),
      ...tailSection("stderr", stderr.tail),
    ],
    "\n",
  );

/**
 * Runs a subprocess and returns its trimmed stdout, with `\r\n` and lone `\r` read as line ends.
 * Stderr is redacted, copied to this process's stderr while it runs, and its tail is included in
 * the failure. `diagnosticStdout` treats stdout the same way, for callers whose stdout is logs
 * (Alchemy and Effect's logger write there) rather than data such as tokens or JSON.
 */
const buildChildEnv = (
  unsetEnv: ReadonlySet<string> | undefined,
  envOverrides: Readonly<Record<string, string>> | undefined,
): Record<string, string | undefined> | undefined => {
  if (unsetEnv === undefined && envOverrides === undefined) return undefined;
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Record.toEntries(Bun.env)) {
    if (!(unsetEnv?.has(key) === true) && value !== undefined) {
      next[key] = value;
    }
  }
  if (envOverrides !== undefined) {
    for (const [key, value] of Record.toEntries(envOverrides)) {
      next[key] = value;
    }
  }
  return next;
};

export const command = Effect.fn(function* (
  args: readonly [string, ...string[]],
  options?: {
    readonly cwd?: string;
    readonly unsetEnv?: ReadonlySet<string>;
    readonly envOverrides?: Readonly<Record<string, string>>;
    readonly label?: string;
    readonly allowExitCode?: number;
    readonly diagnosticStdout?: boolean;
  },
) {
  const label = options?.label ?? args[0];
  const redact = yield* makeRedactor(args);
  const env = buildChildEnv(options?.unsetEnv, options?.envOverrides);
  const child = yield* Effect.try({
    try: () =>
      Bun.spawn([...args], {
        cwd: options?.cwd ?? process.cwd(),
        ...(env !== undefined && { env }),
        stdout: "pipe",
        stderr: "pipe",
      }),
    catch: () => failure(`${label} could not start`),
  });
  const [code, stdout, stderr] = yield* Effect.all(
    [
      Effect.promise(() => child.exited),
      drain(child.stdout, redact, {
        name: `${label} output`,
        diagnostic: options?.diagnosticStdout === true,
        keep: true,
      }),
      drain(child.stderr, redact, { name: `${label} errors`, diagnostic: true, keep: false }),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.onInterrupt(() => Effect.sync(() => child.kill())));
  if (code !== 0 && code !== options?.allowExitCode) {
    return yield* failure(`${label} failed with ${failureDetail(code, stdout, stderr)}`);
  }
  return Str.trim(stdout.text);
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
