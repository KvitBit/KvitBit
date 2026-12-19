/**
 * Remote data with sequence guards (ui-port-contracts 2.4, ADR-0005 Tier 2).
 * Kept separate from `@kvitbit/ui-port/api`'s `Remote` because web models need `seq` guards
 * and a Schema-encoded hydration shape (`remoteSchema`).
 *
 * Every load bumps `seq` in the Model and stamps the Command with it; a reply whose `seq` is not the
 * current one is stale (superseded by a newer load, a route change or a refresh) and is dropped, so
 * an out-of-order response can never overwrite newer data.
 */
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { Failure } from "./api";

export const Seq = Schema.Int;
export type Seq = number;

export const remoteSchema = <A extends Schema.Top>(data: A) =>
  Schema.Union([
    Schema.TaggedStruct("Idle", {}),
    Schema.TaggedStruct("Loading", { seq: Seq }),
    Schema.TaggedStruct("Loaded", { seq: Seq, data }),
    Schema.TaggedStruct("Refreshing", { seq: Seq, data }),
    Schema.TaggedStruct("Failed", { seq: Seq, failure: Failure }),
  ]);

export type Remote<A> =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Loading"; readonly seq: Seq }
  | { readonly _tag: "Loaded"; readonly seq: Seq; readonly data: A }
  | { readonly _tag: "Refreshing"; readonly seq: Seq; readonly data: A }
  | { readonly _tag: "Failed"; readonly seq: Seq; readonly failure: Failure };

export const idle: Remote<never> = { _tag: "Idle" };

export const loaded = <A>(data: A): Remote<A> => ({ _tag: "Loaded", seq: 1, data });

export const seqOf = (r: Remote<unknown>): Seq => (r._tag === "Idle" ? 0 : r.seq);

/** Next load: keeps shown data while refreshing (zero-CLS), else shows the skeleton. */
export const load = <A>(r: Remote<A>): Remote<A> => {
  const seq = seqOf(r) + 1;
  return r._tag === "Loaded" || r._tag === "Refreshing"
    ? { _tag: "Refreshing", seq, data: r.data }
    : { _tag: "Loading", seq };
};

const isCurrent = (r: Remote<unknown>, seq: Seq): boolean =>
  (r._tag === "Loading" || r._tag === "Refreshing") && r.seq === seq;

/** Applies a success reply only when it answers the in-flight load. */
const succeedImpl = <A>(r: Remote<A>, seq: Seq, data: A): Remote<A> =>
  isCurrent(r, seq) ? { _tag: "Loaded", seq, data } : r;

export const succeed: {
  <A>(seq: Seq, data: A): (r: Remote<A>) => Remote<A>;
  <A>(r: Remote<A>, seq: Seq, data: A): Remote<A>;
} = Fn.dual(3, succeedImpl);

/** Applies a failure reply only when it answers the in-flight load. */
const failImpl = <A>(r: Remote<A>, seq: Seq, failure: Failure): Remote<A> =>
  isCurrent(r, seq) ? { _tag: "Failed", seq, failure } : r;

export const fail: {
  <A>(seq: Seq, failure: Failure): (r: Remote<A>) => Remote<A>;
  <A>(r: Remote<A>, seq: Seq, failure: Failure): Remote<A>;
} = Fn.dual(3, failImpl);

export const dataOf = <A>(r: Remote<A>): A | undefined =>
  r._tag === "Loaded" || r._tag === "Refreshing" ? r.data : undefined;

export const isPending = (r: Remote<unknown>): boolean =>
  r._tag === "Loading" || r._tag === "Refreshing";
