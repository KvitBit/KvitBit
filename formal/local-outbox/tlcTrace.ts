/**
 * TLC witness traces for the local-outbox replays. A witness is a state predicate `W`: TLC checks
 * the base model against the invariant `~W`, and its breadth-first search returns the shortest
 * behaviour that reaches `W`. The replay drives the real engine along that behaviour step by
 * step, so every replayed path is one TLC generated from the current spec.
 *
 * The parser reads the values TLC 1.7.4 prints in an error trace: integers, strings, booleans,
 * model values, tuples, sets and records (functions over strings print as records too).
 */

import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CACHE_DIR, ensureToolchain, ToolchainServicesLive } from "../toolchain/toolchain";

export type TlaValue =
  | { readonly _tag: "Int"; readonly value: number }
  | { readonly _tag: "Str"; readonly value: string }
  | { readonly _tag: "Bool"; readonly value: boolean }
  | { readonly _tag: "Model"; readonly value: string }
  | { readonly _tag: "Seq"; readonly items: ReadonlyArray<TlaValue> }
  | { readonly _tag: "Set"; readonly items: ReadonlyArray<TlaValue> }
  | { readonly _tag: "Rec"; readonly fields: ReadonlyMap<string, TlaValue> };

export interface TraceState {
  /** The action TLC names for the step into this state (`Initial predicate` first). */
  readonly label: string;
  readonly vars: ReadonlyMap<string, TlaValue>;
}

class TraceError extends Schema.TaggedError<TraceError, { readonly brand: unique symbol }>()(
  "TraceError",
  { message: Schema.String },
) {}

const TOKEN = /\s*(<<|>>|\|->|"(?:[^"\\]|\\.)*"|-?\d+|[A-Za-z_][A-Za-z0-9_]*|[[\]{},])/y;
const INTEGER = /^-?\d+$/;
const STATE_HEADER = /^State \d+: <(.*?)(?: line \d+, col.*)?>$/;
const TRACE_START = "The behavior up to this point is:";

const tokenize = (source: string): ReadonlyArray<string> => {
  const tokens: Array<string> = [];
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(source); match?.[1] !== undefined; match = TOKEN.exec(source)) {
    tokens.push(match[1]);
  }
  return tokens;
};

interface Cursor {
  readonly tokens: ReadonlyArray<string>;
  at: number;
}

const peek = (c: Cursor): string => c.tokens[c.at] ?? "";
const take = (c: Cursor): string => c.tokens[c.at++] ?? "";

const listUntil = (c: Cursor, close: string): ReadonlyArray<TlaValue> => {
  const values: Array<TlaValue> = [];
  while (peek(c) !== close && peek(c) !== "") {
    values.push(parseValue(c));
    if (peek(c) === ",") take(c);
  }
  take(c);
  return values;
};

const parseRecord = (c: Cursor): TlaValue => {
  const fields = new Map<string, TlaValue>();
  while (peek(c) !== "]" && peek(c) !== "") {
    const raw = take(c);
    take(c); // |->
    fields.set(raw.startsWith('"') ? raw.slice(1, -1) : raw, parseValue(c));
    if (peek(c) === ",") take(c);
  }
  take(c);
  return { _tag: "Rec", fields };
};

const parseAtom = (token: string): TlaValue => {
  if (token === "TRUE" || token === "FALSE") return { _tag: "Bool", value: token === "TRUE" };
  if (token.startsWith('"')) return { _tag: "Str", value: token.slice(1, -1) };
  if (INTEGER.test(token)) return { _tag: "Int", value: Number(token) };
  return { _tag: "Model", value: token };
};

function parseValue(c: Cursor): TlaValue {
  const token = take(c);
  if (token === "<<") return { _tag: "Seq", items: listUntil(c, ">>") };
  if (token === "{") return { _tag: "Set", items: listUntil(c, "}") };
  if (token === "[") return parseRecord(c);
  return parseAtom(token);
}

/** Parses one TLA+ value as TLC prints it. */
export const parseTla = (source: string): TlaValue =>
  parseValue({ tokens: tokenize(source), at: 0 });

/** Joins each `/\ name = value` entry with its continuation lines. */
const entries = (lines: ReadonlyArray<string>): ReadonlyMap<string, TlaValue> => {
  const joined: Array<string> = [];
  for (const line of lines) {
    if (line.startsWith("/\\ ")) joined.push(line.slice(3));
    else if (joined.length > 0) joined[joined.length - 1] += ` ${line.trim()}`;
  }
  const vars = new Map<string, TlaValue>();
  for (const entry of joined) {
    const eq = entry.indexOf(" = ");
    vars.set(entry.slice(0, eq).trim(), parseTla(entry.slice(eq + 3)));
  }
  return vars;
};

/** Splits TLC's "The behavior up to this point is" block into states. */
export const parseTrace = (output: string): ReadonlyArray<TraceState> => {
  const start = output.indexOf(TRACE_START);
  if (start < 0) return [];
  const states: Array<TraceState> = [];
  let label: string | null = null;
  let lines: Array<string> = [];
  const flush = () => {
    if (label !== null) states.push({ label, vars: entries(lines) });
    label = null;
    lines = [];
  };
  for (const line of output.slice(start + TRACE_START.length).split("\n")) {
    const header = STATE_HEADER.exec(line);
    if (header?.[1] !== undefined) {
      flush();
      label = header[1];
    } else if (line.trim() === "") flush();
    else lines.push(line);
  }
  flush();
  return states;
};

const runTlc = Effect.fn("Formal.witnessTlc")(function* (
  java: string,
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(ChildProcess.make(java, args, { cwd, stdin: "ignore" }));
  const output = yield* child.all.pipe(Stream.decodeText, Stream.mkString, Effect.forkScoped);
  yield* child.exitCode;
  return yield* Fiber.join(output);
}, Effect.scoped);

/**
 * Runs TLC on `spec` with `config` plus the invariant `invariant` (a negated witness), and
 * returns the trace to the first state that violates it. Fails when TLC finds no such state.
 */
export const witnessTrace = Effect.fn("Formal.witnessTrace")(
  function* (spec: string, config: string, invariant: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tools = yield* ensureToolchain();
    const name = path.basename(spec);
    const key = `${path.basename(spec, ".tla")}-${invariant}.${process.pid}`;
    // TLC 1.7.4 reads -config relative to the spec's directory, so both go into one work dir,
    // apart from the metadir whose parent -cleanup empties.
    const dirs = {
      work: path.join(CACHE_DIR, "witness", key),
      meta: path.join(CACHE_DIR, "tlc", key),
      tmp: path.join(CACHE_DIR, "tmp", key),
    };
    const clear = Effect.forEach(Object.values(dirs), (dir) =>
      fs.remove(dir, { recursive: true, force: true }),
    );
    yield* clear;
    yield* fs.makeDirectory(dirs.work, { recursive: true });
    yield* fs.makeDirectory(dirs.tmp, { recursive: true });
    yield* fs.copyFile(spec, path.join(dirs.work, name));
    const base = yield* fs.readFileString(config);
    yield* fs.writeFileString(
      path.join(dirs.work, "witness.cfg"),
      `${base}\nINVARIANT ${invariant}\n`,
    );
    const output = yield* runTlc(
      tools.java,
      [
        "-XX:+UseParallelGC",
        `-Djava.io.tmpdir=${dirs.tmp}`,
        "-cp",
        tools.jar,
        "tlc2.TLC",
        "-workers",
        "1",
        "-fp",
        "0",
        "-cleanup",
        "-metadir",
        dirs.meta,
        "-config",
        "witness.cfg",
        name,
      ],
      dirs.work,
    );
    yield* clear;
    if (!output.includes(`Error: Invariant ${invariant} is violated`))
      return yield* TraceError.make({
        message: `TLC reached no witness for ${invariant}:\n${output.slice(-1500)}`,
      });
    return parseTrace(output);
  },
  (effect) => Effect.provide(effect, ToolchainServicesLive),
);

/** A record field, or `undefined` when `value` is no record or lacks it (the replay then fails). */
export const field = (value: TlaValue | undefined, name: string): TlaValue | undefined =>
  value?._tag === "Rec" ? value.fields.get(name) : undefined;

/** An integer's value, or `undefined`. */
export const int = (value: TlaValue | undefined): number | undefined =>
  value?._tag === "Int" ? value.value : undefined;

/** A string's or model value's text, or `undefined`. */
export const text = (value: TlaValue | undefined): string | undefined =>
  value?._tag === "Str" || value?._tag === "Model" ? value.value : undefined;

/** A boolean's value, or `undefined`. */
export const bool = (value: TlaValue | undefined): boolean | undefined =>
  value?._tag === "Bool" ? value.value : undefined;

/** A tuple's or set's items (empty for anything else). */
export const items = (value: TlaValue | undefined): ReadonlyArray<TlaValue> =>
  value?._tag === "Seq" || value?._tag === "Set" ? value.items : [];
