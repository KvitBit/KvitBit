/**
 * Audit changes of a Tax Profile save. The profile holds birth numbers, family and health
 * facts, so an entry names the changed field paths and never their values.
 */
import type { AuditEntry, TaxProfile } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";

type Leaf = string | number | boolean | null | undefined;
interface Tree {
  readonly [key: string | symbol]: Node;
}
type Node = Leaf | ReadonlyArray<Node> | Tree;

const isList = (node: Node): node is ReadonlyArray<Node> => EffectArray.isArray(node);
const isTree = (node: Node): node is Tree => Predicate.isObject(node) && !isList(node);

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));
const sameJson = (a: Node, b: Node) =>
  Option.getOrUndefined(encodeJson(a)) === Option.getOrUndefined(encodeJson(b));

const idOf = (node: Node): string | undefined => {
  if (!isTree(node)) return undefined;
  const { id } = node;
  return Predicate.isString(id) ? id : undefined;
};

/** Children are keyed by their id, so reordering them changes nothing. */
const keyed = (node: Node): Node => {
  if (!isList(node)) return node;
  const tree: Record<string, Node> = {};
  for (const item of node) {
    const id = idOf(item);
    if (id === undefined) return node;
    tree[id] = item;
  }
  return tree;
};

/** Dotted paths of the leaves (or whole added and removed objects) that differ. */
const changedPaths = (before: Node, after: Node, path: string): ReadonlyArray<string> => {
  const was = keyed(before);
  const is = keyed(after);
  if (isTree(was) && isTree(is)) {
    const keys = new Set([...EffectRecord.keys(was), ...EffectRecord.keys(is)]);
    return EffectArray.flatMap([...keys], (key) =>
      changedPaths(was[key], is[key], `${path}.${key}`),
    );
  }
  return sameJson(was, is) ? [] : [path];
};

/** `taxProfile.<path>` changes with null before and after; none when nothing changed. */
export const taxProfileChanges: {
  (after: TaxProfile): (before: TaxProfile | null) => AuditEntry["changes"];
  (before: TaxProfile | null, after: TaxProfile): AuditEntry["changes"];
} = Fn.dual(2, (before: TaxProfile | null, after: TaxProfile): AuditEntry["changes"] =>
  EffectArray.map(changedPaths(before ?? {}, after, "taxProfile"), (path) => ({
    path,
    before: null,
    after: null,
  })),
);
