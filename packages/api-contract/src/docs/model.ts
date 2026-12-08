/**
 * Typed blocks for the public developer docs. One page value renders to Effect UI HTML in
 * `apps/web` and to Markdown in `apps/server`, so the two forms cannot drift. Inline text uses
 * a small Markdown subset (`code`, **strong**, [text](href)) parsed by `parseInline`.
 */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

export type DocInline =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Code"; readonly text: string }
  | { readonly _tag: "Strong"; readonly text: string }
  | { readonly _tag: "Link"; readonly href: string; readonly text: string };

export type DocBlock =
  | { readonly _tag: "Paragraph"; readonly text: string }
  | { readonly _tag: "List"; readonly ordered: boolean; readonly items: ReadonlyArray<string> }
  | {
      readonly _tag: "Table";
      readonly columns: ReadonlyArray<string>;
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    }
  | {
      readonly _tag: "Code";
      readonly language: string;
      readonly code: string;
      readonly caption?: string;
    }
  | { readonly _tag: "Callout"; readonly tone: "note" | "warning"; readonly text: string }
  | DocSection;

export interface DocSection {
  readonly _tag: "Section";
  /** In-page anchor: the GitHub-style slug of `title`. */
  readonly id: string;
  readonly title: string;
  readonly blocks: ReadonlyArray<DocBlock>;
}

export type DocPageId =
  | "developers"
  | "api"
  | "auth"
  | "mcp"
  | "webhooks"
  | "cli"
  | "carddav"
  | "webmcp";

export interface DocPage {
  readonly id: DocPageId;
  readonly path: `/${string}`;
  readonly mirror: `/${string}.md`;
  /** Sidebar label. */
  readonly navTitle: string;
  readonly title: string;
  readonly description: string;
  readonly blocks: ReadonlyArray<DocBlock>;
}

/** GitHub-style heading slug: lowercase, punctuation dropped, spaces to hyphens. */
export const slugify = (title: string): string =>
  Fn.pipe(
    Str.toLowerCase(title),
    Str.replace(/[^\p{L}\p{N}\s-]/gu, ""),
    Str.trim,
    Str.replace(/\s+/g, "-"),
  );

export const p = (text: string): DocBlock => ({ _tag: "Paragraph", text });
export const list = (items: ReadonlyArray<string>): DocBlock => ({
  _tag: "List",
  ordered: false,
  items,
});
export const steps = (items: ReadonlyArray<string>): DocBlock => ({
  _tag: "List",
  ordered: true,
  items,
});
export const table: {
  (rows: ReadonlyArray<ReadonlyArray<string>>): (columns: ReadonlyArray<string>) => DocBlock;
  (columns: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>): DocBlock;
} = Fn.dual(
  2,
  (columns: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>): DocBlock => ({
    _tag: "Table",
    columns,
    rows,
  }),
);
export const code: {
  (source: string): (language: string) => DocBlock;
  (language: string, source: string): DocBlock;
} = Fn.dual(
  2,
  (language: string, source: string): DocBlock => ({ _tag: "Code", language, code: source }),
);
export const note = (text: string): DocBlock => ({ _tag: "Callout", tone: "note", text });
export const warning = (text: string): DocBlock => ({ _tag: "Callout", tone: "warning", text });
/** A titled section; its anchor is the GitHub-style slug of the title. */
export const section: {
  (blocks: ReadonlyArray<DocBlock>): (title: string) => DocSection;
  (title: string, blocks: ReadonlyArray<DocBlock>): DocSection;
} = Fn.dual(
  2,
  (title: string, blocks: ReadonlyArray<DocBlock>): DocSection => ({
    _tag: "Section",
    id: slugify(title),
    title,
    blocks,
  }),
);

/** Inline code span: wraps `text` in backticks for use inside block text. */
export const c = (text: string): string => `\`${text}\``;

const inlinePattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

const textPart = (text: string): ReadonlyArray<DocInline> =>
  text === "" ? [] : [{ _tag: "Text", text }];

const matchPart = (match: RegExpMatchArray): DocInline => {
  const [, codeText, strong, linkText, href] = match;
  if (codeText !== undefined) return { _tag: "Code", text: codeText };
  if (strong !== undefined) return { _tag: "Strong", text: strong };
  return { _tag: "Link", text: linkText ?? "", href: href ?? "" };
};

/** Splits block text into inline spans. Unmatched markers stay literal text. */
export const parseInline = (text: string): ReadonlyArray<DocInline> => {
  const parts: Array<DocInline> = [];
  let last = 0;
  for (const match of Str.matchAll(inlinePattern)(text)) {
    const index = match.index ?? 0;
    parts.push(...textPart(Str.slice(last, index)(text)), matchPart(match));
    last = index + match[0].length;
  }
  parts.push(...textPart(Str.slice(last)(text)));
  return parts;
};

/** Top-level sections of a page, for the sidebar's in-page links. */
export const pageSections = (page: DocPage): ReadonlyArray<DocSection> =>
  Arr.filter(page.blocks, (block): block is DocSection => block._tag === "Section");
