/**
 * L1 compile-time guard: every schema exported from `@kvitbit/domain` (contract and ports)
 * must have a closed wire (`Encoded`) type — no `unknown`, `any`, or `Record<string, unknown>`.
 * Typed dictionaries (`Issue.params`, `TaxProfile.years`) and explicit `Schema.Json`
 * (`AuditEntry.changes[].before/after`, `MaterialThemeBuilder.json`) are allowed.
 *
 * Included by `packages/domain/tsconfig.json`, so `bun run typecheck` enforces it automatically.
 */
import type * as Schema from "effect/Schema";
import type * as Contract from "../src/contract";
import type * as Ports from "../src/ports";

type IsAny<T> = 0 extends 1 & T ? true : false;
type IsUnknown<T> = IsAny<T> extends true ? false : [unknown] extends [T] ? true : false;
type IsExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** Recognizes explicit `Schema.Json` (and its `JsonObject` / `JsonArray` constituents). */
type IsAllowedJson<T> =
  IsExact<T, Schema.Json> extends true
    ? true
    : IsExact<T, Schema.JsonObject> extends true
      ? true
      : IsExact<T, Schema.JsonArray> extends true
        ? true
        : false;

type Primitive = string | number | boolean | bigint | symbol | null | undefined;

type KeyLabel<K> = K extends string
  ? string extends K
    ? "[string]"
    : K
  : K extends number
    ? number extends K
      ? "[number]"
      : `[${K}]`
    : never;

type JoinPath<Base extends string, K> =
  KeyLabel<K> extends never ? never : `${Base}.${KeyLabel<K>}`;

type CheckClosed<
  T,
  Path extends string,
  Depth extends ReadonlyArray<unknown> = [],
> = Depth["length"] extends 12
  ? never
  : IsAny<T> extends true
    ? `${Path}: contains any`
    : IsUnknown<T> extends true
      ? `${Path}: contains unknown`
      : [T] extends [undefined]
        ? never
        : IsAllowedJson<Exclude<T, undefined>> extends true
          ? never
          : CheckMember<Exclude<T, undefined>, Path, [...Depth, unknown]>;

type CheckMember<T, Path extends string, Depth extends ReadonlyArray<unknown>> =
  IsAllowedJson<T> extends true
    ? never
    : T extends Primitive
      ? never
      : T extends Uint8Array | Date
        ? never
        : T extends ReadonlyArray<infer E>
          ? CheckClosed<E, `${Path}[]`, Depth>
          : T extends object
            ? {
                [K in keyof T]-?: K extends symbol
                  ? never
                  : CheckClosed<T[K], JoinPath<Path, K>, Depth>;
              }[keyof T]
            : never;

type SchemaEncodedOf<V> = V extends Schema.Top ? V["Encoded"] : never;

type CheckNamespace<NS> = {
  [K in keyof NS & string]: NS[K] extends Schema.Top
    ? CheckClosed<SchemaEncodedOf<NS[K]>, K>
    : never;
}[keyof NS & string];

type ContractViolations = CheckNamespace<typeof Contract>;
type PortsViolations = CheckNamespace<typeof Ports>;

type AssertNever<T extends never> = T;
type AssertViolation<T extends string> = [T] extends [never] ? false : true;
type AssertTrue<T extends true> = T;

// Compile-time assertions: fail `typecheck` if any violation string is produced.
type _ContractMustBeClosed = AssertNever<ContractViolations>;
type _PortsMustBeClosed = AssertNever<PortsViolations>;

// Self-tests proving the guard actually inspects exported schemas and rejects open types.
type _ContactViewIsChecked = AssertNever<
  typeof Contract.ContactView extends Schema.Top ? never : "ContactView must match Schema.Top"
>;
type _TaggedErrorIsChecked = AssertNever<
  typeof Contract.Invalid extends Schema.Top ? never : "Invalid must match Schema.Top"
>;
type _RejectsUnknown = AssertTrue<AssertViolation<CheckClosed<unknown, "Probe">>>;
type _RejectsAny = AssertTrue<AssertViolation<CheckClosed<Schema.Any["Encoded"], "Probe">>>;
type OpenDictEncoded = ReturnType<
  typeof Schema.Record<typeof Schema.String, typeof Schema.Unknown>
>["Encoded"];
type _RejectsOpenRecord = AssertTrue<AssertViolation<CheckClosed<OpenDictEncoded, "Probe">>>;
type _RejectsNestedOpenRecord = AssertTrue<
  AssertViolation<CheckClosed<{ readonly nested: OpenDictEncoded }, "Probe">>
>;
type _RejectsUnknownArray = AssertTrue<
  AssertViolation<CheckClosed<ReadonlyArray<unknown>, "Probe">>
>;
type _AllowsJson = AssertNever<CheckClosed<Schema.Json, "Json">>;
type _AllowsTypedRecord = AssertNever<CheckClosed<Readonly<Record<string, string>>, "Params">>;

// Keep every assertion referenced for `noUnusedLocals` without exporting from this entry file.
((
  _?: [
    _ContractMustBeClosed,
    _PortsMustBeClosed,
    _ContactViewIsChecked,
    _TaggedErrorIsChecked,
    _RejectsUnknown,
    _RejectsAny,
    _RejectsOpenRecord,
    _RejectsNestedOpenRecord,
    _RejectsUnknownArray,
    _AllowsJson,
    _AllowsTypedRecord,
  ],
) => undefined)();
