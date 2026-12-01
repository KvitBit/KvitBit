/**
 * SSRF guard for Workspace webhooks (ADR-0011): addresses a webhook may never reach.
 * IPv4-mapped and NAT64 IPv6 forms are checked as the IPv4 they embed.
 */

import { BlockList, isIP } from "node:net";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";

const IPV4_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const IPV6_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
];

const blocked = new BlockList();
Arr.forEach(IPV4_BLOCKED, ([net, bits]) => blocked.addSubnet(net, bits, "ipv4"));
Arr.forEach(IPV6_BLOCKED, ([net, bits]) => blocked.addSubnet(net, bits, "ipv6"));

const EMBEDDED_V4 = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/i;
const EMBEDDED_HEX = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

const hexToV4 = (hi: string, lo: string): string => {
  const a = Number.parseInt(hi, 16);
  const b = Number.parseInt(lo, 16);
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
};

/** The IPv4 address an IPv4-mapped (`::ffff:`) or NAT64 (`64:ff9b::`) IPv6 address embeds. */
const embeddedV4 = (ip: string): Option.Option<string> => {
  const dotted = EMBEDDED_V4.exec(ip);
  if (dotted?.[1] !== undefined) return Option.some(dotted[1]);
  const hex = EMBEDDED_HEX.exec(ip);
  return hex?.[1] !== undefined && hex[2] !== undefined
    ? Option.some(hexToV4(hex[1], hex[2]))
    : Option.none();
};

/** True for loopback, private, link-local, CGNAT, documentation, multicast, reserved or non-IP input. */
export const isForbiddenAddress = (raw: string): boolean => {
  const ip = Str.toLowerCase(Str.trim(raw));
  const family = isIP(ip);
  if (family === 4) return blocked.check(ip, "ipv4");
  if (family !== 6) return true;
  return Option.match(embeddedV4(ip), {
    onNone: () => blocked.check(ip, "ipv6"),
    onSome: (v4) => blocked.check(v4, "ipv4"),
  });
};
