import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import {
  DEVELOPER_DOCS,
  DOC_PAGES,
  type DocBlock,
  docMirrorOf,
  docPageMarkdown,
  pageSections,
  parseInline,
  resolveDocHref,
  section,
  slugify,
} from "../../src";

const origin = "https://kvitbit.example";
const anchorLink = /\]\((\/[^)#]*|)#([^)]+)\)/g;
const mdSuffix = /\.md$/;

const sectionsOf = (blocks: ReadonlyArray<DocBlock>): ReadonlyArray<DocBlock> =>
  Arr.flatMap(blocks, (block) =>
    block._tag === "Section" ? [block, ...sectionsOf(block.blocks)] : [],
  );

describe("doc model", () => {
  test("parses inline code, strong text and links, keeping the rest literal", () => {
    expect(
      parseInline("Use `kvb_` keys, **always**, see [auth](/docs/auth#scopes). 5 * 3"),
    ).toEqual([
      { _tag: "Text", text: "Use " },
      { _tag: "Code", text: "kvb_" },
      { _tag: "Text", text: " keys, " },
      { _tag: "Strong", text: "always" },
      { _tag: "Text", text: ", see " },
      { _tag: "Link", text: "auth", href: "/docs/auth#scopes" },
      { _tag: "Text", text: ". 5 * 3" },
    ]);
  });

  test("slugs headings like GitHub", () => {
    expect(slugify("OAuth 2.1 for MCP clients")).toBe("oauth-21-for-mcp-clients");
    expect(section("Quickstart: REST API", []).id).toBe("quickstart-rest-api");
  });

  test("resolves site links to absolute URLs and doc pages to their mirrors", () => {
    expect(resolveDocHref(origin)("/docs/mcp#tools")).toBe(`${origin}/docs/mcp.md#tools`);
    expect(resolveDocHref(origin)("/api/v1/docs")).toBe(`${origin}/api/v1/docs`);
    expect(resolveDocHref(origin)("#local-sandbox")).toBe("#local-sandbox");
    expect(resolveDocHref(origin)("https://github.com/KvitBit")).toBe("https://github.com/KvitBit");
  });

  test("renders a page as Markdown with nested headings and tables", () => {
    const markdown = docPageMarkdown({ origin })(DOC_PAGES.api);
    expect(markdown).toStartWith(`# ${DOC_PAGES.api.title}\n\n> ${DOC_PAGES.api.description}\n\n`);
    expect(markdown).toContain("\n## Rate limits\n");
    expect(markdown).toContain("| Requests | Limit | Counted per | Rejected with |");
    expect(markdown).toContain(`(${origin}/docs/auth.md)`);
  });

  test("registry pages have unique paths, mirrors and section anchors", () => {
    expect(DEVELOPER_DOCS[0]?.id).toBe("developers");
    expect(DEVELOPER_DOCS).toEqual(Arr.map(DEVELOPER_DOCS, (page) => DOC_PAGES[page.id]));
    expect(new Set(Arr.map(DEVELOPER_DOCS, (page) => page.id)).size).toBe(
      Rec.keys(DOC_PAGES).length,
    );
    expect(new Set(Arr.map(DEVELOPER_DOCS, (page) => page.path)).size).toBe(DEVELOPER_DOCS.length);
    for (const page of DEVELOPER_DOCS) {
      expect(page.mirror).toBe(`${page.path}.md`);
      expect(docMirrorOf(page.path)).toBe(page.mirror);
      const ids = Arr.map(sectionsOf(page.blocks), (block) =>
        block._tag === "Section" ? block.id : "",
      );
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(Arr.map(pageSections(DOC_PAGES.developers), (s) => s.id)).toContain("local-sandbox");
  });

  test("in-page and cross-page anchors point at existing sections", () => {
    const anchors = new Set(
      Arr.flatMap(DEVELOPER_DOCS, (page) =>
        Arr.flatMap(sectionsOf(page.blocks), (block) =>
          block._tag === "Section" ? [`${page.path}#${block.id}`] : [],
        ),
      ),
    );
    const targets = Arr.flatMap(DEVELOPER_DOCS, (page) =>
      Arr.map(
        Array.from(Str.matchAll(anchorLink)(docPageMarkdown({ origin: "" })(page))),
        ([, path, anchor]) =>
          `${path === "" ? page.path : Str.replace(mdSuffix, "")(path ?? "")}#${anchor}`,
      ),
    );
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) expect(anchors).toContain(target);
  });
});
