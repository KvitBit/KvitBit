import { describe, expect, test } from "bun:test";
import * as Option from "effect/Option";
import { isPublicAddress, PublicAddress, parsePublicAddress } from "../../src/egress/address";

describe("isPublicAddress", () => {
  test.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe",
    "64:ff9b::a9fe:a9fe",
    "2001:db8::1",
    "2002:c000:0204::1",
    "2001:0:4136:e378::1",
    "not-an-ip",
  ])("%s is denied", (ip) => expect(isPublicAddress(ip)).toBe(false));

  test.each([
    "1.1.1.1",
    "93.184.216.34",
    "100.63.255.255",
    "100.128.0.0",
    "172.32.0.1",
    "2606:4700:4700::1111",
    "2a00:1450:4001:80b::200e",
    "::ffff:1.1.1.1",
    "64:ff9b::101:101",
  ])("%s is allowed", (ip) => expect(isPublicAddress(ip)).toBe(true));

  test("parsePublicAddress trims and brands public addresses only", () => {
    expect(parsePublicAddress(" 1.1.1.1 ")).toEqual(Option.some(PublicAddress.make("1.1.1.1")));
    expect(parsePublicAddress(" 127.0.0.1 ")).toEqual(Option.none());
  });
});
