/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * HTML renderer for `@kvitbit/api-contract` doc blocks. The server renders the same blocks to
 * Markdown (`docPageMarkdown`); `test/public/docs.parity.test.ts` checks that both carry the
 * same text.
 */

import { type DocBlock, type DocInline, type DocSection, parseInline } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import type { Markup } from "../../ui/html";
import { bannerVariants, cn, ui } from "../../ui/styles";
import { CodeBlock } from "./_shared";

const inlineCode = cn(ui.mono, "rounded-badge bg-surface-container px-1");
/** Prose links stay distinguishable without color: the base style removes underlines. */
export const docLink = "underline decoration-current";

const inlinePart = (part: DocInline): Markup | string => {
  switch (part._tag) {
    case "Text":
      return part.text;
    case "Code":
      return <code class={inlineCode}>{part.text}</code>;
    case "Strong":
      return <strong>{part.text}</strong>;
    case "Link":
      return (
        <a class={docLink} href={part.href}>
          {part.text}
        </a>
      );
  }
};

/** Block text with its inline Markdown subset (`code`, **strong**, [text](href)) as children. */
export const docText = (text: string): ReadonlyArray<Markup | string> =>
  Arr.map(parseInline(text), inlinePart);

const headingClass = "scroll-mt-4 font-semibold";

/** h2 for top-level sections, one level deeper per nesting, h6 at most. */
const heading = (section: DocSection, depth: number): Markup => {
  const id = section.id;
  switch (depth) {
    case 0:
      return (
        <h2 id={id} class={cn(headingClass, "text-lg")}>
          {section.title}
        </h2>
      );
    case 1:
      return (
        <h3 id={id} class={cn(headingClass, "text-base")}>
          {section.title}
        </h3>
      );
    case 2:
      return (
        <h4 id={id} class={headingClass}>
          {section.title}
        </h4>
      );
    case 3:
      return (
        <h5 id={id} class={headingClass}>
          {section.title}
        </h5>
      );
    default:
      return (
        <h6 id={id} class={headingClass}>
          {section.title}
        </h6>
      );
  }
};

const anchorLink =
  "text-on-surface-variant no-underline opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

const SectionBlock = ({
  section,
  depth,
}: {
  readonly section: DocSection;
  readonly depth: number;
}): Markup => (
  <section class={depth === 0 ? "space-y-4 pt-2" : "space-y-3"}>
    <div class="group flex items-baseline gap-2">
      {heading(section, depth)}
      <a href={`#${section.id}`} class={anchorLink} aria-label={`Link to ${section.title}`}>
        #
      </a>
    </div>
    <DocBlocks blocks={section.blocks} label={section.title} depth={depth + 1} />
  </section>
);

const ListBlock = ({
  ordered,
  items,
}: {
  readonly ordered: boolean;
  readonly items: ReadonlyArray<string>;
}): Markup => {
  const children = Arr.map(items, (item) => <li>{docText(item)}</li>);
  return ordered ? (
    <ol class="list-decimal space-y-1.5 pl-5">{children}</ol>
  ) : (
    <ul class="list-disc space-y-1.5 pl-5">{children}</ul>
  );
};

const cellClass = "border-b border-outline-variant px-3 py-2 text-left align-top";

/** A scrollable, keyboard-focusable region so wide tables never widen the page. */
const TableBlock = ({
  columns,
  rows,
  label,
}: {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly label: string;
}): Markup => (
  <div
    class="overflow-x-auto rounded-panel border border-outline-variant bg-surface-container-lowest"
    {...{ tabindex: "0" }}
  >
    <table class="w-full border-collapse text-sm">
      <caption class="sr-only">{label}</caption>
      <thead>
        <tr>
          {Arr.map(columns, (column) => (
            <th
              class={cn(
                cellClass,
                "whitespace-nowrap bg-surface-container-low text-xs font-medium text-on-surface-variant",
              )}
              {...{ scope: "col" }}
            >
              {docText(column)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Arr.map(rows, (row) => (
          <tr class="[&:last-child>td]:border-b-0">
            {Arr.map(row, (cell) => (
              <td class={cellClass}>{docText(cell)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const Callout = ({
  tone,
  text,
}: {
  readonly tone: "note" | "warning";
  readonly text: string;
}): Markup => (
  <div
    class={cn(bannerVariants({ tone: tone === "note" ? "info" : "error" }), "block")}
    role="note"
  >
    <strong>{tone === "note" ? "Note: " : "Warning: "}</strong>
    {docText(text)}
  </div>
);

const Block = ({
  block,
  label,
  depth,
}: {
  readonly block: DocBlock;
  readonly label: string;
  readonly depth: number;
}): Markup => {
  switch (block._tag) {
    case "Paragraph":
      return <p>{docText(block.text)}</p>;
    case "List":
      return <ListBlock ordered={block.ordered} items={block.items} />;
    case "Table":
      return <TableBlock columns={block.columns} rows={block.rows} label={label} />;
    case "Code":
      return <CodeBlock code={block.code} caption={block.caption} />;
    case "Callout":
      return <Callout tone={block.tone} text={block.text} />;
    case "Section":
      return <SectionBlock section={block} depth={depth} />;
  }
};

/**
 * Renders a doc page's blocks; `label` names tables for assistive technology (the enclosing
 * section title, or the page title at the top level).
 */
export const DocBlocks = ({
  blocks,
  label,
  depth = 0,
}: {
  readonly blocks: ReadonlyArray<DocBlock>;
  readonly label: string;
  readonly depth?: number;
}): Markup => (
  <div class={ui.stack}>
    {Arr.map(blocks, (block) => (
      <Block block={block} label={label} depth={depth} />
    ))}
  </div>
);
