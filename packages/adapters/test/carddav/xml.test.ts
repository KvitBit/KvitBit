import { describe, expect, test } from "bun:test";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import { parseMultistatus } from "../../src/carddav/xml";

const ok = (xml: string) => Result.getOrThrow(parseMultistatus(xml));

describe("parseMultistatus", () => {
  test("reads href, propstat status, etag, CDATA address-data and collection flag", () => {
    const [self, card] = ok(
      `<?xml version="1.0"?><!-- c --><D:multistatus xmlns:D="DAV:"><D:response><D:href>/b/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response><D:response><D:href>/b/a&amp;b.vcf</D:href><D:propstat><D:prop><D:getetag>"1"</D:getetag><C:address-data><![CDATA[BEGIN:VCARD<x>]]></C:address-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat><D:propstat><D:prop><D:x/></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat></D:response></D:multistatus>`,
    );
    expect(self).toMatchObject({ href: "/b/", collection: true });
    expect(card).toEqual({
      href: "/b/a&b.vcf",
      status: 200,
      etag: '"1"',
      addressData: "BEGIN:VCARD<x>",
      collection: false,
    });
  });

  test("a response-level 404 status is kept", () => {
    const [r] = ok(
      "<multistatus><response><href>/x</href><status>HTTP/1.1 404 Not Found</status></response></multistatus>",
    );
    expect(r?.status).toBe(404);
  });

  test("out-of-range character references stay verbatim instead of throwing", () => {
    const [r] = ok(
      "<multistatus><response><href>&#99999999;&#x41;</href></response></multistatus>",
    );
    expect(r?.href).toBe("&#99999999;A");
  });

  test.each([
    ['<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><multistatus/>', "DTD"],
    ["<multistatus><![CDATA[never closed", "unterminated CDATA"],
    ["<multistatus><response", "unterminated tag"],
    ["<other/>", "not a multistatus"],
  ])("%s fails", (xml, reason) => {
    const failure = Result.match(parseMultistatus(xml), {
      onSuccess: () => "",
      onFailure: (f) => f,
    });
    expect(failure).toContain(reason);
  });

  test("hostile unclosed elements parse in linear time", () => {
    const xml = `<multistatus>${Str.repeat(200_000)("<response><propstat><href>")}</multistatus>`;
    const started = performance.now();
    const parsed = parseMultistatus(xml);
    expect(Result.isSuccess(parsed)).toBe(true);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
