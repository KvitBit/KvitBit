import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { type DocBlock, type DocInline, type DocPage, parseInline } from "./model";
import { docMirrorOf } from "./registry";

export interface DocMarkdownOptions {
  /** Absolute origin, such as `https://kvitbit.com`; site-relative links resolve against it. */
  readonly origin: string;
}

const hashIndex = (href: string) => Option.getOrElse(Str.indexOf("#")(href), () => href.length);

/**
 * Markdown readers get absolute links, and links to a developer doc page point at its `.md`
 * mirror. In-page anchors and external URLs stay as written.
 */
export const resolveDocHref =
  (origin: string) =>
  (href: string): string => {
    if (!Str.startsWith("/")(href) || Str.startsWith("//")(href)) return href;
    const split = hashIndex(href);
    const path = Str.slice(0, split)(href);
    return `${origin}${docMirrorOf(path) ?? path}${Str.slice(split)(href)}`;
  };

const inline =
  (origin: string) =>
  (part: DocInline): string => {
    switch (part._tag) {
      case "Text":
        return part.text;
      case "Code":
        return `\`${part.text}\``;
      case "Strong":
        return `**${part.text}**`;
      case "Link":
        return `[${part.text}](${resolveDocHref(origin)(part.href)})`;
    }
  };

/** Renders block text with its links resolved for Markdown readers. */
export const inlineMarkdown =
  (origin: string) =>
  (text: string): string =>
    Arr.join(Arr.map(parseInline(text), inline(origin)), "");

const cell = (origin: string, text: string) =>
  Str.replaceAll("|", "\\|")(inlineMarkdown(origin)(text));

const row = (cells: ReadonlyArray<string>) => `| ${Arr.join(cells, " | ")} |`;

const blockMarkdown =
  (origin: string, depth: number) =>
  (block: DocBlock): string => {
    switch (block._tag) {
      case "Paragraph":
        return inlineMarkdown(origin)(block.text);
      case "List":
        return Arr.join(
          Arr.map(
            block.items,
            (item, index) =>
              `${block.ordered ? `${index + 1}.` : "-"} ${inlineMarkdown(origin)(item)}`,
          ),
          "\n",
        );
      case "Table":
        return Arr.join(
          [
            row(Arr.map(block.columns, (column) => cell(origin, column))),
            row(Arr.map(block.columns, () => "---")),
            ...Arr.map(block.rows, (cells) => row(Arr.map(cells, (text) => cell(origin, text)))),
          ],
          "\n",
        );
      case "Code":
        return `${block.caption === undefined ? "" : `${inlineMarkdown(origin)(block.caption)}\n\n`}\`\`\`${block.language}\n${block.code}\n\`\`\``;
      case "Callout":
        return `> **${block.tone === "note" ? "Note" : "Warning"}:** ${inlineMarkdown(origin)(block.text)}`;
      case "Section":
        return blocksMarkdown(origin, depth + 1, [
          { _tag: "Paragraph", text: `${Str.repeat(depth + 2)("#")} ${block.title}` },
          ...block.blocks,
        ]);
    }
  };

const blocksMarkdown = (origin: string, depth: number, blocks: ReadonlyArray<DocBlock>): string =>
  Arr.join(Arr.map(blocks, blockMarkdown(origin, depth)), "\n\n");

/** Markdown body of a page without its title and summary. */
export const docBodyMarkdown =
  ({ origin }: DocMarkdownOptions) =>
  (page: DocPage): string =>
    blocksMarkdown(origin, 0, page.blocks);

/** The full Markdown mirror of a page: title, summary quote, body. */
export const docPageMarkdown =
  (options: DocMarkdownOptions) =>
  (page: DocPage): string =>
    `# ${page.title}\n\n> ${page.description}\n\n${docBodyMarkdown(options)(page)}\n`;
