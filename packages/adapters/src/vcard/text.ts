/** vCard text primitives: escaping, component splitting, line folding and content lines. */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";
import type { VCardProperty } from "./types";

const LEADING_BOM = /^﻿/;
const FOLD = /(?:\r\n|\n|\r)[ \t]/g;
const LINE_BREAK = /\r\n|\n|\r/;
const NEEDS_QUOTES = /[:;"]/;
const ENCLOSING_QUOTES = /^"([\s\S]*)"$/;
const GROUP_PREFIX = /^.*\./;
const NAME_SUFFIX = /\.?[^.]*$/;
const ENCODER = new TextEncoder();

/** RFC 6350 3.4 / RFC 2426 5: escape backslash, comma, semicolon and newlines in TEXT. */
export const escapeText = (value: string): string =>
  Fn.pipe(
    value,
    Str.replace(/\r\n|\r/g, "\n"),
    Str.replace(/\\/g, "\\\\"),
    Str.replace(/[,;]/g, "\\$&"),
    Str.replace(/\n/g, "\\n"),
  );

/** Undo `escapeText`; `\n` and `\N` become newlines, any other `\x` becomes `x`. */
export const unescapeText = (value: string): string => {
  let out = "";
  let escaped = false;
  for (const ch of value) {
    if (escaped) {
      out += ch === "n" || ch === "N" ? "\n" : ch;
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else {
      out += ch;
    }
  }
  return escaped ? `${out}\\` : out;
};

const splitUnescaped = (raw: string, sep: string): ReadonlyArray<string> => {
  const parts: Array<string> = [];
  let current = "";
  let escaped = false;
  for (const ch of raw) {
    if (!escaped && ch === sep) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
    escaped = !escaped && ch === "\\";
  }
  parts.push(current);
  return parts;
};

/** Split a structured value (N, ADR, ORG) on unescaped `;`; parts stay escaped. */
export const splitComponents = (raw: string): ReadonlyArray<string> => splitUnescaped(raw, ";");

/** Split a list value (X-KVITBIT-ROLES) on unescaped `,`; parts stay escaped. */
export const splitList = (raw: string): ReadonlyArray<string> => splitUnescaped(raw, ",");

/** Fold at 75 octets; continuation lines start with one space. Never splits a code point. */
export const foldLine = (line: string): string => {
  const chunks: Array<string> = [];
  let current = "";
  let size = 0;
  let limit = 75;
  for (const ch of line) {
    const width = ENCODER.encode(ch).length;
    if (size + width > limit) {
      chunks.push(current);
      current = "";
      size = 0;
      limit = 74;
    }
    current += ch;
    size += width;
  }
  chunks.push(current);
  return Arr.join(chunks, "\r\n ");
};

/** Unfold (CRLF, LF or CR followed by space or tab) and split into logical lines. */
export const unfoldLines = (text: string): ReadonlyArray<string> =>
  Fn.pipe(text, Str.replace(LEADING_BOM, ""), Str.replace(FOLD, ""), Str.split(LINE_BREAK));

// A v2.1/v3 bare parameter (`;WORK`) is shorthand for TYPE=WORK.
const parseParam = (raw: string): readonly [string, string] => {
  const [key, ...rest] = Str.split(raw, "=");
  return rest.length === 0
    ? ["TYPE", key]
    : [key, Fn.pipe(Arr.join(rest, "="), Str.replace(ENCLOSING_QUOTES, "$1"))];
};

/** Split `head:value` at the first colon outside quotes; head is split on `;` outside quotes. */
const splitLine = (
  line: string,
): { readonly head: ReadonlyArray<string>; readonly value: string | undefined } => {
  const head: Array<string> = [];
  let current = "";
  let quoted = false;
  let value: string | undefined;
  for (const ch of line) {
    if (value !== undefined) value += ch;
    else if (!quoted && (ch === ":" || ch === ";")) {
      head.push(current);
      current = "";
      if (ch === ":") value = "";
    } else {
      if (ch === '"') quoted = !quoted;
      current += ch;
    }
  }
  return { head, value };
};

/** Parse one unfolded content line; undefined when it has no name or colon. */
export const parseContentLine = (line: string): VCardProperty | undefined => {
  const { head, value } = splitLine(line);
  const [name = "", ...params] = head;
  if (value === undefined || name === "") return undefined;
  return { name, params: Arr.map(params, parseParam), value };
};

const formatParam = ([key, value]: readonly [string, string]): string =>
  NEEDS_QUOTES.test(value) ? `;${key}="${Str.replace(/"/g, "'")(value)}"` : `;${key}=${value}`;

/** Format a property as an unfolded content line (value is written raw). */
export const formatContentLine = (property: VCardProperty): string =>
  `${property.name}${Arr.join(Arr.map(property.params, formatParam), "")}:${property.value}`;

/** Upper-case property name without its `group.` prefix. */
export const baseName = (name: string): string =>
  Fn.pipe(name, Str.replace(GROUP_PREFIX, ""), Str.toUpperCase);

/** The `group` of `group.NAME`, upper-cased, or "" when ungrouped. */
export const groupOf = (name: string): string =>
  Fn.pipe(name, Str.replace(NAME_SUFFIX, ""), Str.toUpperCase);
