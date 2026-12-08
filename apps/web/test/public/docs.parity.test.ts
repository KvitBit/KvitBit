/**
 * HTML/Markdown parity for the developer docs: the server's Markdown mirrors render the same
 * `@kvitbit/api-contract` blocks, so every text the blocks carry must reach the SSR HTML.
 */

import { describe, expect, test } from "bun:test";
import {
  API_REFERENCE_PATH,
  DEVELOPER_DOCS,
  type DocBlock,
  type DocInline,
  type DocPage,
  parseInline,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { href, routeFromPath } from "../../src/app/routing";
import { anonymous, renderPath } from "../support";

const plain = (text: string): string =>
  Arr.join(
    Arr.map(parseInline(text), (part) => part.text),
    "",
  );

const links = (text: string): ReadonlyArray<string> =>
  Arr.flatMap(parseInline(text), (part: DocInline) => (part._tag === "Link" ? [part.href] : []));

/** Every block text of the page, in source order, with its inline markup. */
const blockTexts = (blocks: ReadonlyArray<DocBlock>): ReadonlyArray<string> =>
  Arr.flatMap(blocks, (block): ReadonlyArray<string> => {
    switch (block._tag) {
      case "Paragraph":
      case "Callout":
        return [block.text];
      case "List":
        return block.items;
      case "Table":
        return [...block.columns, ...Arr.flatten(block.rows)];
      case "Code":
        return block.caption === undefined ? [block.code] : [block.caption, block.code];
      case "Section":
        return [block.title, ...blockTexts(block.blocks)];
    }
  });

const sectionIds = (blocks: ReadonlyArray<DocBlock>): ReadonlyArray<string> =>
  Arr.flatMap(blocks, (block) =>
    block._tag === "Section" ? [block.id, ...sectionIds(block.blocks)] : [],
  );

const articleOpen = /<article\b[^>]*>/;
const anyTag = /<[^>]*>/g;
const whitespace = /\s+/g;
// `&amp;` last, so an escaped entity such as `&amp;lt;` decodes once.
const entities: ReadonlyArray<readonly [string, string]> = [
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&#x27;", "'"],
  ["&amp;", "&"],
];

const squash = (text: string): string => Str.trim(Str.replace(whitespace, " ")(text));

/** Visible text of the doc `<article>` (no sidebar): tags dropped, entities decoded. */
const articleText = (html: string): string => {
  const [, afterOpen = ""] = Str.split(html, articleOpen);
  const [article = ""] = Str.split(afterOpen, "</article>");
  const text = Str.replace(anyTag, "")(article);
  return squash(
    Arr.reduce(entities, text, (decoded, [entity, char]) => Str.replaceAll(entity, char)(decoded)),
  );
};

const sidebarOf = (html: string): string => {
  const [, afterOpen = ""] = Str.split(html, '<nav aria-label="Developer docs"');
  return Str.split(afterOpen, "</nav>")[0] ?? "";
};

const render = (page: DocPage) => renderPath(page.path, { locale: "en", session: anonymous });

describe("developer docs parity", () => {
  test("every registry page has one canonical route", () => {
    for (const page of DEVELOPER_DOCS) {
      const route = routeFromPath(page.path);
      expect(route).toEqual({ _tag: "DeveloperDocs", page: page.id });
      expect(href(route)).toBe(page.path);
    }
  });

  for (const page of DEVELOPER_DOCS) {
    test(`${page.path} renders every block text, anchor and link of the page`, async () => {
      const { html, title } = await render(page);
      const text = articleText(html);
      expect(title).toContain(page.title);
      expect(html).toContain(`>${Bun.escapeHTML(page.title)}</h1>`);
      // Source order: a dropped block cannot hide behind the same text elsewhere on the page.
      let from = 0;
      for (const source of [page.description, ...blockTexts(page.blocks)]) {
        const at = Str.indexOf(squash(plain(source)))(Str.slice(from)(text));
        expect({ source, found: Option.isSome(at) }).toEqual({ source, found: true });
        from += Option.getOrElse(at, () => 0);
        for (const target of links(source)) {
          expect(html).toContain(`href="${Bun.escapeHTML(target)}"`);
        }
      }
      for (const id of sectionIds(page.blocks)) {
        expect(html).toContain(`id="${id}"`);
        expect(html).toContain(`href="#${id}"`);
      }
      expect(html).toMatch(new RegExp(`<a [^>]*href="${page.mirror}"[^>]*>View as Markdown</a>`));
    });

    test(`${page.path} sidebar links every doc page and the API reference`, async () => {
      const sidebar = sidebarOf((await render(page)).html);
      for (const other of DEVELOPER_DOCS) {
        expect(sidebar).toContain(`href="${other.path}"`);
      }
      expect(sidebar).toContain(`href="${API_REFERENCE_PATH}"`);
      expect(Str.split(sidebar, 'aria-current="page"')).toHaveLength(2);
      expect(sidebar).toMatch(new RegExp(`href="${page.path}"[^>]*aria-current="page"`));
    });
  }
});
