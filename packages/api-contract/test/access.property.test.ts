/**
 * Exhaustive checks of the scope helpers in src/access.ts over the twenty-four core scopes (12
 * areas, extended by ADR-0016), against an independent bitmask oracle written from
 * http-mcp-contracts sections 2.2 and 6.3: write adds read, one canonical order, no unknown
 * scopes, and a lossless OAuth wire round trip. Every domain is enumerated in full and its size
 * is asserted. Guarded by .agents/skills/verify-money-access.
 */

import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import type { OAuthScopeToken } from "../src/index";
import {
  ALL_SCOPES,
  accessFromOAuthScopes,
  expandAccess,
  GrantedAccess,
  normalizeScopes,
  OAUTH_SCOPES_SUPPORTED,
  oauthScopesForGrant,
  READ_SCOPES,
  Scope,
  ScopeFromOAuth,
} from "../src/index";

// The twelve areas in the order of http-mcp-contracts.md:95 + ADR-0016, written out here
// independently of src/access.ts; per area read is bit 2i and write bit 2i + 1, so ascending bit
// order is the canonical order (read before write).
const AREAS = [
  "workspace",
  "members",
  "contacts",
  "catalog",
  "documents",
  "payments",
  "expenses",
  "templates",
  "reports",
  "share",
  "notifications",
  "webhooks",
] as const;
const AREA_COUNT = AREAS.length;
const ORACLE_SCOPES: ReadonlyArray<Scope> = Arr.flatMap(AREAS, (area) => [
  `${area}:read` as const,
  `${area}:write` as const,
]);
const SCOPE_COUNT = ORACLE_SCOPES.length;
const ALL_BITS = (1 << SCOPE_COUNT) - 1;
const READ_BITS = Arr.reduce(
  Arr.makeBy(AREA_COUNT, (i) => 1 << (2 * i)),
  0,
  (acc, bit) => acc | bit,
);
const WRITE_BITS = READ_BITS << 1;
const INDEX = new Map<string, number>(Arr.map(ORACLE_SCOPES, (scope, i) => [scope, i]));

/** Write adds read (http-mcp-contracts.md:89, :1277). */
const closure = (mask: number): number => mask | ((mask & WRITE_BITS) >>> 1);
const listOf = (mask: number): Array<Scope> => {
  const scopes: Array<Scope> = [];
  let bit = 1;
  for (const scope of ORACLE_SCOPES) {
    if ((mask & bit) !== 0) scopes.push(scope);
    bit <<= 1;
  }
  return scopes;
};
/** The mask of a list, or -1 when it has an unknown scope, a duplicate, or is out of order. */
const canonicalMask = (list: ReadonlyArray<string>): number => {
  let mask = 0;
  let last = -1;
  for (const scope of list) {
    const i = INDEX.get(scope);
    if (i === undefined || i <= last) return -1;
    last = i;
    mask |= 1 << i;
  }
  return mask;
};

/** Every closed set (each area none, read, or read and write): all 3^12 = 531,441 closed sets. */
const CLOSED: ReadonlyArray<number> = Array.from({ length: 3 ** AREA_COUNT }, (_, g) => {
  let mask = 0;
  let rest = g;
  for (let area = 0; area < AREA_COUNT; area++) {
    const digit = rest % 3;
    rest = (rest - digit) / 3;
    if (digit >= 1) mask |= 1 << (2 * area);
    if (digit === 2) mask |= 1 << (2 * area + 1);
  }
  return mask;
});
const HALF_AREAS = AREA_COUNT / 2;
const HALF_SCOPES = HALF_AREAS * 2;
/** Every raw subset (write-only included) of the first six areas, and of the last six (8,191). */
const HALVES: ReadonlyArray<number> = [
  ...Array.from({ length: 2 ** HALF_SCOPES }, (_, m) => m),
  ...Array.from({ length: 2 ** HALF_SCOPES - 1 }, (_, m) => (m + 1) << HALF_SCOPES),
];
/** Every cross-half pair of areas (i < 6 <= j) × every non-empty 2-bit state (3 × 3 = 9): 324. */
const CROSS_PAIRS: ReadonlyArray<number> = Arr.flatMap(
  Arr.makeBy(HALF_AREAS, (i) => i),
  (i) =>
    Arr.flatMap(
      Arr.makeBy(AREA_COUNT - HALF_AREAS, (offset) => HALF_AREAS + offset),
      (j) =>
        Arr.flatMap([1, 2, 3] as const, (si) =>
          Arr.map([1, 2, 3] as const, (sj) => (si << (2 * i)) | (sj << (2 * j))),
        ),
    ),
);
/** Single-area perturbations from ALL_BITS (each area set to none, read-only, or write-only): 36. */
const FULL_PERTURBATIONS: ReadonlyArray<number> = Arr.flatMap(
  Arr.makeBy(AREA_COUNT, (area) => area),
  (area) => {
    const cleared = ALL_BITS & ~(0b11 << (2 * area));
    return [cleared, cleared | (0b01 << (2 * area)), cleared | (0b10 << (2 * area))];
  },
);

const isGranted = Schema.is(GrantedAccess);
const isScope = Schema.is(Scope);
const decodeWire = Fn.flow(Schema.decodeUnknownEffect(ScopeFromOAuth), Effect.runSync);
const encodeWire = Fn.flow(Schema.encodeEffect(ScopeFromOAuth), Effect.runSync);

describe("scope set: 12 areas / 24 scopes", () => {
  test("the domain has the expected size and the code's scope list is the spec's", () => {
    expect(AREA_COUNT).toBe(12);
    expect(SCOPE_COUNT).toBe(24);
    expect(READ_BITS).toBe(0b010101010101010101010101);
    expect(ALL_BITS).toBe((1 << 24) - 1);
    expect(CLOSED.length).toBe(531_441);
    expect(HALVES.length).toBe(8_191);
    expect(CROSS_PAIRS.length).toBe(324);
    expect(FULL_PERTURBATIONS.length).toBe(36);
    expect(ALL_SCOPES).toEqual(ORACLE_SCOPES);
    expect(READ_SCOPES).toEqual(listOf(READ_BITS));
  });

  test("normalizeScopes: write adds read, canonical order, no unknown scope, idempotent", () => {
    // Exhaustive over all 3^12 closed sets (531,441), all 6+6 half raw subsets (8,191), all
    // cross-half area pairs (324), and all single-area perturbations of ALL_BITS (36).
    const masks = [...CLOSED, ...HALVES, ...CROSS_PAIRS, ...FULL_PERTURBATIONS];
    let checked = 0;
    const wrong: Array<string> = [];
    for (const mask of masks) {
      checked++;
      if (canonicalMask(normalizeScopes(listOf(mask))) !== closure(mask)) {
        wrong.push(Arr.join(listOf(mask), ","));
        if (wrong.length >= 5) break;
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBe(3 ** 12 + (2 * 2 ** 12 - 1) + 324 + 36);
  }, 30_000);

  test("normalizeScopes ignores input order and duplicates", () => {
    let checked = 0;
    const wrong: Array<string> = [];
    for (const mask of [...HALVES, ...CROSS_PAIRS]) {
      checked++;
      const list = listOf(mask);
      const out = Arr.join(normalizeScopes(list), ",");
      if (Arr.join(normalizeScopes([...list].reverse().concat(list)), ",") !== out)
        wrong.push(Arr.join(list, ","));
      if (Arr.join(normalizeScopes(new Set(list)), ",") !== out)
        wrong.push(`set ${Arr.join(list, ",")}`);
    }
    expect(wrong).toEqual([]);
    expect(checked).toBe(2 * 2 ** 12 - 1 + 324);
  });

  test("expandAccess and GrantedAccess: custom stores the closure; only normalized lists are consistent", () => {
    let checked = 0;
    const wrong: Array<string> = [];
    for (const mask of [...HALVES, ...CROSS_PAIRS, ...FULL_PERTURBATIONS]) {
      if (mask === 0) continue;
      checked++;
      const list = listOf(mask);
      if (!Arr.isArrayNonEmpty(list)) throw new Error(`no scopes for nonzero mask ${mask}`);
      const granted = expandAccess({ access: "custom", scopes: list });
      if (granted.access !== "custom" || canonicalMask(granted.scopes) !== closure(mask)) {
        wrong.push(`expand ${Arr.join(list, ",")}`);
      }
      // A stored custom list is consistent exactly when it is already closed under write ⇒ read.
      if (isGranted({ access: "custom", scopes: list }) !== (closure(mask) === mask)) {
        wrong.push(`consistent ${Arr.join(list, ",")}`);
      }
      if (wrong.length >= 5) break;
    }
    // Also check every non-empty closed set (all 531,440 storable custom grants) for expandAccess.
    for (const mask of CLOSED) {
      if (mask === 0) continue;
      checked++;
      const list = listOf(mask);
      if (!Arr.isArrayNonEmpty(list)) throw new Error(`no scopes for nonzero mask ${mask}`);
      const granted = expandAccess({ access: "custom", scopes: list });
      if (granted.access !== "custom" || canonicalMask(granted.scopes) !== mask) {
        wrong.push(`closed expand ${Arr.join(list, ",")}`);
        if (wrong.length >= 5) break;
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBe(2 * 2 ** 12 - 2 + 324 + 36 + (3 ** 12 - 1));
    expect(isGranted({ access: "custom", scopes: [] })).toBe(false);
    expect(expandAccess({ access: "read" })).toEqual({ access: "read", scopes: listOf(READ_BITS) });
    expect(expandAccess({ access: "read_write" })).toEqual({
      access: "read_write",
      scopes: ORACLE_SCOPES,
    });
  }, 30_000);
});

describe("OAuth wire form (http-mcp-contracts 6.3)", () => {
  test("every core scope encodes to kvitbit:<scope> and decodes back; nothing else is a scope", () => {
    for (const scope of ORACLE_SCOPES) {
      expect(encodeWire(scope)).toBe(`kvitbit:${scope}`);
      expect(decodeWire(`kvitbit:${scope}`)).toBe(scope);
    }
    for (const area of [...AREAS, "invoices", ""]) {
      for (const level of ["read", "write", "admin", ""]) {
        const known =
          Arr.some(AREAS, (candidate) => candidate === area) &&
          (level === "read" || level === "write");
        expect(isScope(`${area}:${level}`)).toBe(known);
      }
    }
    expect<ReadonlyArray<string>>(OAUTH_SCOPES_SUPPORTED).toEqual([
      "kvitbit:read",
      "kvitbit:write",
      ...Arr.map(ORACLE_SCOPES, (s) => `kvitbit:${s}`),
      "offline_access",
    ]);
  });

  test("every half-subset and cross-pair × presets × offline_access parses per 6.3; every closed grant emits exact wire scopes and round-trips", () => {
    let checked = 0;
    const wrong: Array<string> = [];
    for (const mask of [...HALVES, ...CROSS_PAIRS]) {
      const area = Arr.map(listOf(mask), (s): OAuthScopeToken => `kvitbit:${s}`);
      for (let c = 0; c < 8; c++) {
        checked++;
        const wantsRead = (c & 1) !== 0;
        const wantsWrite = (c & 2) !== 0;
        const offline = (c & 4) !== 0;
        const tokens: Array<OAuthScopeToken> = [
          ...(wantsWrite ? (["kvitbit:write"] as const) : []),
          ...area,
          ...(wantsRead ? (["kvitbit:read"] as const) : []),
          ...(offline ? (["offline_access"] as const) : []),
        ];
        const got = accessFromOAuthScopes(tokens);
        // 6.3: write wins; any per-area scope is custom (on top of the reads with kvitbit:read);
        // kvitbit:read alone is read; no Kvitbit scope is no request.
        const expected = (() => {
          if (wantsWrite) return { access: "read_write", mask: ALL_BITS };
          if (mask !== 0) {
            return { access: "custom", mask: closure(wantsRead ? mask | READ_BITS : mask) };
          }
          if (wantsRead) return { access: "read", mask: READ_BITS };
          return undefined;
        })();
        if (expected === undefined) {
          if (got !== undefined) wrong.push(`undefined expected for ${Arr.join(tokens, " ")}`);
        } else if (
          got === undefined ||
          got.offlineAccess !== offline ||
          got.access.access !== expected.access ||
          canonicalMask(got.access.scopes) !== expected.mask ||
          !isGranted(got.access)
        ) {
          wrong.push(`parse ${Arr.join(tokens, " ")}`);
        }
      }
      if (wrong.length >= 5) break;
    }
    // Every storable custom grant (all 3^12 - 1 = 531,440): oauthScopesForGrant emits kvitbit:<scope>
    // in canonical order.
    let closedEmitted = 0;
    for (const mask of CLOSED) {
      if (mask === 0) continue;
      closedEmitted++;
      const grant = { access: "custom" as const, scopes: listOf(mask) };
      const wire = oauthScopesForGrant(grant);
      if (
        wire.length !== grant.scopes.length ||
        !Arr.every(wire, (token, i) => token === `kvitbit:${grant.scopes[i]}`)
      ) {
        wrong.push(`token scopes ${Arr.join(grant.scopes, ",")}`);
        if (wrong.length >= 5) break;
      }
    }
    // Full round-trip (oauthScopesForGrant -> accessFromOAuthScopes) on every closed half-subset,
    // every closed cross-half pair, every closed single-area perturbation of ALL_BITS, plus ALL_BITS & READ_BITS.
    const roundTripMasks = Arr.filter(
      [...HALVES, ...CROSS_PAIRS, ...FULL_PERTURBATIONS, ALL_BITS, READ_BITS],
      (mask) => mask !== 0 && closure(mask) === mask,
    );
    let roundTripped = 0;
    for (const mask of roundTripMasks) {
      roundTripped++;
      const grant = { access: "custom" as const, scopes: listOf(mask) };
      const wire = oauthScopesForGrant(grant);
      const back = accessFromOAuthScopes(wire);
      if (
        back?.access.access !== "custom" ||
        Arr.join(back.access.scopes, ",") !== Arr.join(grant.scopes, ",")
      ) {
        wrong.push(`round trip ${Arr.join(grant.scopes, ",")}`);
        if (wrong.length >= 5) break;
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBe(8 * (2 * 2 ** 12 - 1 + 324));
    expect(closedEmitted).toBe(3 ** 12 - 1);
    expect(roundTripped).toBe(2 * (3 ** 6 - 1) + 144 + 24 + 2);
    expect(oauthScopesForGrant({ access: "read", scopes: listOf(READ_BITS) })).toEqual([
      "kvitbit:read",
    ]);
    expect(oauthScopesForGrant({ access: "read_write", scopes: ORACLE_SCOPES })).toEqual([
      "kvitbit:write",
    ]);
  }, 30_000);
});
