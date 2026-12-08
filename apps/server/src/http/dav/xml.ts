/**
 * WebDAV/CardDAV XML for the read-only /dav server. Request bodies are scanned, never parsed
 * with a DTD-aware parser, so external entities cannot be resolved.
 */
import { CARDDAV_REPORTS } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

export const escapeXml = (text: string): string =>
  Fn.pipe(
    text,
    Str.replace(XML_INVALID, ""),
    Str.replaceAll("&", "&amp;"),
    Str.replaceAll("<", "&lt;"),
    Str.replaceAll(">", "&gt;"),
    Str.replaceAll('"', "&quot;"),
    Str.replaceAll("'", "&apos;"),
  );

// `&amp;` goes last so `&amp;lt;` decodes to the text `&lt;`.
const unescapeXml = (text: string): string =>
  Fn.pipe(
    text,
    Str.replaceAll("&lt;", "<"),
    Str.replaceAll("&gt;", ">"),
    Str.replaceAll("&quot;", '"'),
    Str.replaceAll("&apos;", "'"),
    Str.replaceAll("&amp;", "&"),
  );

// The REPORT's root element under any namespace prefix.
const REPORTS = Arr.map(
  CARDDAV_REPORTS,
  (name) => new RegExp(`<(?:[\\w.-]+:)?${name}[\\s/>]`, "u"),
);
const DOCTYPE = /<!DOCTYPE/iu;
const HREF = /<((?:[\w.-]+:)?)href\b[^<>]*>([^<]*)<\/\1href\s*>/gu;
// XML 1.0 forbids these code points even when escaped.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const XML_INVALID = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu;

/** True when the body is a supported REPORT (`addressbook-multiget`) under any namespace prefix. */
export const isSupportedReport = (body: string): boolean =>
  Arr.some(REPORTS, (report) => report.test(body));

/** True when the body declares a DOCTYPE; such bodies are refused outright. */
export const hasDoctype = (body: string): boolean => DOCTYPE.test(body);

/** The text of every `href` element (any namespace prefix), entity-decoded and trimmed. */
export const extractHrefs = (body: string): ReadonlyArray<string> =>
  Arr.map(Array.from(Str.matchAll(HREF)(body)), (match) => Str.trim(unescapeXml(match[2] ?? "")));

export const NAMESPACES =
  'xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"';

/** One `<d:response>` with a 200 propstat of already-serialized property elements. */
export const davResponse: {
  (props: ReadonlyArray<string>): (href: string) => string;
  (href: string, props: ReadonlyArray<string>): string;
} = Fn.dual(
  2,
  (href: string, props: ReadonlyArray<string>): string =>
    `<d:response><d:href>${escapeXml(href)}</d:href><d:propstat><d:prop>${Arr.join(props, "")}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
);

export const davNotFound = (href: string): string =>
  `<d:response><d:href>${escapeXml(href)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;

export const multistatus = (responses: ReadonlyArray<string>): string =>
  `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus ${NAMESPACES}>${Arr.join(responses, "")}</d:multistatus>`;

export const hrefProp: {
  (href: string): (name: string) => string;
  (name: string, href: string): string;
} = Fn.dual(
  2,
  (name: string, href: string): string => `<${name}><d:href>${escapeXml(href)}</d:href></${name}>`,
);

export const textProp: {
  (value: string): (name: string) => string;
  (name: string, value: string): string;
} = Fn.dual(2, (name: string, value: string): string => `<${name}>${escapeXml(value)}</${name}>`);
