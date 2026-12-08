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
  readonly [key: string]: Node;
}
type Node = Leaf | ReadonlyArray<Node> | Tree;

/** Members of an object or of a list keyed by id, as own entries only. */
type Members = ReadonlyMap<string, Node | undefined>;

const isList = (node: Node): node is ReadonlyArray<Node> => EffectArray.isArray(node);
const isTree = (node: Node): node is Tree => Predicate.isObject(node) && !isList(node);

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));
const sameJson = (a: Node | undefined, b: Node | undefined) =>
  Option.getOrUndefined(encodeJson(a)) === Option.getOrUndefined(encodeJson(b));

const idOf = (node: Node): string | undefined => {
  if (!isTree(node)) return undefined;
  const { id } = node;
  return Predicate.isString(id) ? id : undefined;
};

/**
 * Children are keyed by their id, so reordering them changes nothing. Members sit in a Map
 * built from own keys: an id such as `constructor` or `__proto__` is then a plain key, never
 * a prototype member of `{}`. Undefined for a list without ids.
 */
const membersOf = (node: Node): Members | undefined => {
  if (isList(node)) {
    const members = new Map<string, Node>();
    for (const item of node) {
      const id = idOf(item);
      if (id === undefined) return undefined;
      members.set(id, item);
    }
    return members;
  }
  if (isTree(node)) return new Map(EffectRecord.toEntries(node));
  return undefined;
};

/** Dotted paths of the leaves (or whole added and removed objects) that differ. */
const changedPaths = (
  before: Node | undefined,
  after: Node | undefined,
  path: string,
): ReadonlyArray<string> => {
  const was = before === undefined ? undefined : membersOf(before);
  const is = after === undefined ? undefined : membersOf(after);
  if (was !== undefined && is !== undefined) {
    const keys = new Set([...was.keys(), ...is.keys()]);
    return EffectArray.flatMap([...keys], (key) =>
      changedPaths(was.get(key), is.get(key), `${path}.${key}`),
    );
  }
  return sameJson(before, after) ? [] : [path];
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
