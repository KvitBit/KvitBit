/**
 * Shared SSRF egress address policy: allow-list of publicly routable IPv4/IPv6 literals
 * for outbound user-supplied URLs (webhooks and CardDAV).
 */
import { isIPv4, isIPv6 } from "node:net";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/** A resolved IPv4 or IPv6 literal vetted as publicly routable. */
export const PublicAddress = Schema.String.pipe(Schema.brand("PublicAddress"));
export type PublicAddress = typeof PublicAddress.Type;

const IPV4_TAIL = /(\d+\.\d+\.\d+\.\d+)$/;
const ZONE_ID = /%.*$/;

type Range4 = readonly [base: number, bits: number];

const v4 = (a: number, b: number, c: number, d: number): number =>
  ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;

/** Non-public IPv4 ranges (IANA special-purpose registry plus multicast and reserved). */
const DENIED_V4: readonly Range4[] = [
  [v4(0, 0, 0, 0), 8],
  [v4(10, 0, 0, 0), 8],
  [v4(100, 64, 0, 0), 10],
  [v4(127, 0, 0, 0), 8],
  [v4(169, 254, 0, 0), 16],
  [v4(172, 16, 0, 0), 12],
  [v4(192, 0, 0, 0), 24],
  [v4(192, 0, 2, 0), 24],
  [v4(192, 88, 99, 0), 24],
  [v4(192, 168, 0, 0), 16],
  [v4(198, 18, 0, 0), 15],
  [v4(198, 51, 100, 0), 24],
  [v4(203, 0, 113, 0), 24],
  [v4(224, 0, 0, 0), 4],
  [v4(240, 0, 0, 0), 4],
];

const inRange =
  (ip: number) =>
  ([base, bits]: Range4): boolean =>
    (ip & ((0xffffffff << (32 - bits)) >>> 0)) >>> 0 === base;

const parseV4 = (text: string): number => {
  const [a = 0, b = 0, c = 0, d = 0] = Arr.map(Str.split(text, "."), Number);
  return v4(a, b, c, d);
};

const isPublicV4 = (text: string): boolean => !Arr.some(DENIED_V4, inRange(parseV4(text)));

const hextets = (part: string): number[] =>
  part === "" ? [] : Arr.map(Str.split(part, ":"), (g) => Number.parseInt(g, 16));

/** Expands an IPv6 literal (optionally with an embedded IPv4 tail) to eight 16-bit groups. */
const expandV6 = (text: string): readonly number[] => {
  const tail = Fn.pipe(
    text,
    Str.match(IPV4_TAIL),
    Option.flatMap((m) => Option.fromNullishOr(m[1])),
  );
  const head = Option.match(tail, {
    onNone: () => text,
    onSome: (t) => `${Str.slice(0, -t.length)(text)}0:0`,
  });
  const [left = "", right] = Str.split(head, "::");
  const l = hextets(left);
  const r = right === undefined ? [] : hextets(right);
  const full = [...l, ...Arr.replicate(0, Math.max(0, 8 - l.length - r.length)), ...r];
  return Option.match(tail, {
    onNone: () => full,
    onSome: (t) => {
      const n = parseV4(t);
      return [...Arr.take(full, 6), n >>> 16, n & 0xffff];
    },
  });
};

const embeddedV4 = (g: readonly number[]): string => {
  const [hi = 0, lo = 0] = Arr.drop(g, 6);
  return Arr.join(Arr.map([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff], String), ".");
};

const allZero = (groups: readonly number[]): boolean => Arr.every(groups, (x) => x === 0);

const isPublicV6 = (text: string): boolean => {
  const g = expandV6(text);
  const [g0 = 0, g1 = 0, , , , g5 = 0] = g;
  // v4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::/96) carry an IPv4 that must pass too.
  if (allZero(Arr.take(g, 5)) && g5 === 0xffff) return isPublicV4(embeddedV4(g));
  if (g0 === 0x64 && g1 === 0xff9b && allZero(Arr.take(Arr.drop(g, 2), 4)))
    return isPublicV4(embeddedV4(g));
  // Only 2000::/3 is global unicast; drop documentation, Teredo and 6to4 inside it.
  if ((g0 & 0xe000) !== 0x2000) return false;
  if (g0 === 0x2001 && (g1 === 0x0db8 || g1 === 0)) return false;
  return g0 !== 0x2002;
};

/** True when `ip` (a resolved address literal) is publicly routable. */
export const isPublicAddress = (ip: string): ip is PublicAddress => {
  if (isIPv4(ip)) return isPublicV4(ip);
  if (isIPv6(ip)) return isPublicV6(Str.replace(ZONE_ID, "")(ip));
  return false;
};

/** Parses and brands a trimmed IP literal when publicly routable. */
export const parsePublicAddress = (raw: string): Option.Option<PublicAddress> => {
  const ip = Str.trim(raw);
  return isPublicAddress(ip) ? Option.some(PublicAddress.make(ip)) : Option.none();
};
