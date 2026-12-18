/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Developer docs shell: `/developers` and `/docs/<page>` render one `@kvitbit/api-contract` doc
 * page with a sidebar over every registry page. Doc content is English only.
 */

import { UiSchema } from "@effect/ui";
import {
  API_REFERENCE_PATH,
  DEVELOPER_DOCS,
  DOC_PAGES,
  type DocPage,
  type DocSection,
  pageSections,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import { type PageContext, RouteCases } from "../../app/page";
import type { Markup } from "../../ui/html";
import { cn, ui } from "../../ui/styles";
import { DocBlocks, docLink, docText } from "./_docBlocks";

const Route = RouteCases.DeveloperDocs;
const Model = Route;
const Message = UiSchema.TaggedEnum({});

const init = (route: typeof Route.Type) => ({ model: route });
const update = (model: typeof Model.Type) => ({ model });
const title = (model: typeof Model.Type, _ctx: PageContext) => DOC_PAGES[model.page].title;

const sectionLink =
  "block rounded-control px-2.5 py-1 text-sm text-on-surface-variant no-underline hover:bg-surface-container hover:text-on-surface";

const SectionLinks = ({
  sections,
  class: className,
}: {
  readonly sections: ReadonlyArray<DocSection>;
  readonly class: string;
}): Markup => (
  <ul class={className}>
    {Arr.map(sections, (section) => (
      <li>
        <a class={sectionLink} href={`#${section.id}`}>
          {section.title}
        </a>
      </li>
    ))}
  </ul>
);

// Narrow screens get the pages as wrapping links above the content; wide screens a sticky column.
const pageItem = ui.navItem;

const PageLink = ({ page, current }: { readonly page: DocPage; readonly current: DocPage }) => (
  <li>
    <a class={pageItem} href={page.path} aria-current={page.id === current.id ? "page" : undefined}>
      {page.navTitle}
    </a>
    {page.id === current.id && pageSections(page).length > 0 && (
      <SectionLinks
        sections={pageSections(page)}
        class="mt-1 hidden space-y-0.5 border-l border-outline-variant pl-2 @[900px]:block"
      />
    )}
  </li>
);

const Sidebar = ({ current }: { readonly current: DocPage }): Markup => (
  <nav
    aria-label="Developer docs"
    class="min-w-0 @[900px]:-mx-1 @[900px]:px-1 @[900px]:sticky @[900px]:top-[calc(1rem+var(--kb-below-header))] @[900px]:max-h-[calc(100dvh-2rem-var(--kb-below-header)-var(--kb-inset-bottom))] @[900px]:self-start @[900px]:overflow-y-auto"
  >
    <ul class="flex flex-wrap gap-1 @[900px]:flex-col @[900px]:flex-nowrap">
      {Arr.map(DEVELOPER_DOCS, (page) => (
        <PageLink page={page} current={current} />
      ))}
      <li class="border-l border-outline-variant pl-1 @[900px]:mt-2 @[900px]:border-t @[900px]:border-l-0 @[900px]:pt-2 @[900px]:pl-0">
        <a class={pageItem} href={API_REFERENCE_PATH}>
          API reference
        </a>
      </li>
    </ul>
  </nav>
);

const OnThisPage = ({ sections }: { readonly sections: ReadonlyArray<DocSection> }): Markup => (
  <nav aria-label="On this page" class="@[900px]:hidden">
    <p class={cn(ui.small, ui.muted, "mb-1 font-medium")}>On this page</p>
    <SectionLinks sections={sections} class="-ml-2.5 flex flex-wrap gap-x-1 gap-y-0.5" />
  </nav>
);

const view = (model: typeof Model.Type, _ctx: PageContext): Markup => {
  const page = DOC_PAGES[model.page];
  const sections = pageSections(page);
  return (
    // Doc content is English in every locale.
    <div class="@container mx-auto w-full max-w-6xl px-4 py-8 @[768px]:px-8" lang="en">
      <div class="grid gap-6 @[900px]:grid-cols-[13rem_minmax(0,1fr)] @[900px]:gap-10">
        <Sidebar current={page} />
        <article class="min-w-0 max-w-3xl space-y-6 leading-relaxed">
          <header class="space-y-2">
            <h1 class="text-2xl">{page.title}</h1>
            <p class={ui.muted}>{docText(page.description)}</p>
            <p class={ui.small}>
              <a class={docLink} href={page.mirror}>
                View as Markdown
              </a>
            </p>
          </header>
          {sections.length > 0 && <OnThisPage sections={sections} />}
          <DocBlocks blocks={page.blocks} label={page.title} />
        </article>
      </div>
    </div>
  );
};

export const docs = { Route, Model, Message, init, update, title, view };
