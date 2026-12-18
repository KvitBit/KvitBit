/** @jsxImportSource @kvitbit/effect-ui-jsx */
import * as Arr from "effect/Array";
import type { Markup } from "./html";
import { Card, CardTitle, Separator, Skeleton, type SkeletonHeader, SkeletonTable } from "./kit";
import { cn, ui } from "./styles";

/**
 * Zero-CLS layout skeletons shared by in-page loading states and the Shell's route splash.
 * Each helper mirrors the exact grid tracks, card padding, spacing, and row heights of its
 * loaded counterpart so content resolves in place without layout shift (DESIGN.md).
 */

const BAR_HEIGHTS = [38, 64, 46, 78, 54, 86, 42, 70, 58, 74, 48, 62] as const;
const BAR_HEIGHTS_ALT = [26, 42, 34, 52, 38, 60, 30, 48, 40, 50, 32, 44] as const;
const DL_VALUE_WIDTHS = ["58%", "72%", "48%", "66%", "54%", "76%"] as const;

export const SkeletonButton = ({
  width = "7rem",
  small = false,
}: {
  readonly width?: string | undefined;
  readonly small?: boolean | undefined;
}): Markup => (
  <Skeleton
    width={width}
    height={small === true ? "1.75rem" : "2.25rem"}
    class="flex-none rounded-control"
  />
);

export const SkeletonPageHeader = ({
  eyebrow,
  title,
  titleWidth = "11rem",
  subtitle,
  subtitleWidth,
  actionWidths = [],
}: {
  readonly eyebrow?: Markup | undefined;
  readonly title?: string | undefined;
  readonly titleWidth?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly subtitleWidth?: string | undefined;
  readonly actionWidths?: ReadonlyArray<string> | undefined;
}): Markup => (
  <header class="flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-1">
      {eyebrow !== undefined && eyebrow}
      {title !== undefined ? (
        <div
          class="font-display text-lg leading-6 font-[var(--kb-font-display-weight)] tracking-[-0.01em]"
          aria-hidden={String(true)}
        >
          {title}
        </div>
      ) : (
        <Skeleton width={titleWidth} height="1.5rem" />
      )}
      {subtitle !== undefined ? (
        <p class={ui.muted}>{subtitle}</p>
      ) : (
        subtitleWidth !== undefined && <Skeleton width={subtitleWidth} height="1.25rem" />
      )}
    </div>
    {actionWidths.length !== 0 && (
      <div class="flex flex-wrap gap-2">
        {Arr.map(actionWidths, (width) => (
          <SkeletonButton width={width} />
        ))}
      </div>
    )}
  </header>
);

export const SkeletonTabs = ({
  items,
  selectedIndex = 0,
}: {
  readonly items: ReadonlyArray<string>;
  readonly selectedIndex?: number | undefined;
}): Markup => (
  <div
    class="flex gap-0.5 overflow-x-auto overflow-y-hidden border-b border-outline-variant"
    data-slot="tabs"
    aria-hidden={String(true)}
  >
    {Arr.map(items, (label, index) => (
      <span
        class={cn(
          "whitespace-nowrap border-b-2 px-3.5 py-2.5 font-medium",
          index === selectedIndex
            ? "border-b-primary text-on-surface"
            : "border-transparent text-on-surface-variant",
        )}
      >
        {label}
      </span>
    ))}
  </div>
);

export const SkeletonKpi = ({
  label,
  valueWidth = "72%",
}: {
  readonly label?: string | undefined;
  readonly valueWidth?: string | undefined;
}): Markup => (
  <Card class="@container min-w-0">
    <div class="flex min-w-0 flex-col gap-1.5">
      {label !== undefined ? (
        <span class="text-xs text-on-surface-variant">{label}</span>
      ) : (
        <Skeleton width="52%" height="1.125rem" />
      )}
      <Skeleton
        width={valueWidth}
        height="var(--kb-kpi-skeleton-h)"
        class="[--kb-kpi-skeleton-h:1.5rem] @[180px]:[--kb-kpi-skeleton-h:1.75rem]"
      />
    </div>
  </Card>
);

export const SkeletonBarChart = ({
  columns = 12,
  paired = false,
  legend,
}: {
  readonly columns?: number | undefined;
  readonly paired?: boolean | undefined;
  readonly legend?: ReadonlyArray<{ readonly label: string; readonly cls: string }> | undefined;
}): Markup => (
  <div class={ui.stack} aria-busy={String(true)}>
    <div class="grid h-32 auto-cols-[minmax(0,1fr)] grid-flow-col gap-1" data-slot="bar-chart">
      {Array.from({ length: columns }, (_, i) => {
        const primaryH = BAR_HEIGHTS[i % BAR_HEIGHTS.length] ?? 50;
        const altH = BAR_HEIGHTS_ALT[i % BAR_HEIGHTS_ALT.length] ?? 34;
        return (
          <div key={`b${i}`} class="grid min-w-0 grid-rows-[1fr_auto] text-center">
            <div class="flex min-h-24 items-end justify-center gap-0.5 border-b border-outline-variant">
              <span
                class="kb-skeleton block w-[min(1rem,45%)] rounded-t-xs"
                style={{ height: `${primaryH}%` }}
                aria-hidden={String(true)}
              >
                {"\u00A0"}
              </span>
              {paired === true && (
                <span
                  class="kb-skeleton block w-[min(1rem,45%)] rounded-t-xs"
                  style={{ height: `${altH}%` }}
                  aria-hidden={String(true)}
                >
                  {"\u00A0"}
                </span>
              )}
            </div>
            <span class="flex justify-center pt-1" aria-hidden={String(true)}>
              <Skeleton width="1.25rem" height="0.75rem" />
            </span>
          </div>
        );
      })}
    </div>
    {legend !== undefined && legend.length > 0 && (
      <div class="flex items-center gap-4 text-xs text-on-surface-variant">
        {Arr.map(legend, (item) => (
          <span>
            <span class={cn("mr-1.5 inline-block size-2.5 rounded-badge align-middle", item.cls)} />
            {item.label}
          </span>
        ))}
      </div>
    )}
  </div>
);

export const SkeletonDocList = ({ rows = 3 }: { readonly rows?: number | undefined }): Markup => (
  <ul class="m-0 flex list-none flex-col p-0" aria-busy={String(true)}>
    {Array.from({ length: rows }, (_, i) => (
      <li
        key={`dl${i}`}
        class="flex items-center justify-between gap-3 border-b border-outline-variant py-2.5 last:border-b-0 last:pb-0"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <Skeleton width={i % 2 === 0 ? "58%" : "46%"} height="1.125rem" />
          <div class={ui.row}>
            <Skeleton width="4.25rem" height="1.125rem" />
            <Skeleton width="5.5rem" height="0.875rem" />
          </div>
        </div>
        <div class={ui.row}>
          <Skeleton width="4rem" height="1.25rem" />
          <Skeleton width="5.5rem" height="1.125rem" />
        </div>
      </li>
    ))}
  </ul>
);

export const SkeletonChecklistRows = ({
  rows = 4,
}: {
  readonly rows?: number | undefined;
}): Markup => (
  <ul class="m-0 flex list-none flex-col p-0" aria-busy={String(true)}>
    {Array.from({ length: rows }, (_, i) => (
      <li
        key={`cl${i}`}
        class="flex items-center gap-3 border-b border-outline-variant py-2.5 last:border-b-0 last:pb-0"
      >
        <Skeleton width="1.25rem" height="1.25rem" class="flex-none" />
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <Skeleton width={i % 2 === 0 ? "44%" : "36%"} height="1.125rem" />
          <Skeleton width={i % 2 === 0 ? "72%" : "64%"} height="0.875rem" />
        </div>
        <SkeletonButton width="4.5rem" small={true} />
      </li>
    ))}
  </ul>
);

export const SkeletonField = ({
  labelWidth = "40%",
}: {
  readonly labelWidth?: string | undefined;
}): Markup => (
  <div class={ui.field} data-slot="field">
    <Skeleton width={labelWidth} height="1.125rem" />
    <Skeleton width="100%" height="2.25rem" class="rounded-control" />
  </div>
);

export const SkeletonTextArea = ({
  labelWidth = "34%",
}: {
  readonly labelWidth?: string | undefined;
}): Markup => (
  <div class={ui.field} data-slot="field">
    <Skeleton width={labelWidth} height="1.125rem" />
    <Skeleton width="100%" height="5rem" class="rounded-control" />
  </div>
);

export const SkeletonFieldGrid = ({
  fields,
  gridClass = ui.formGrid,
}: {
  readonly fields: number;
  readonly gridClass?: string | undefined;
}): Markup => (
  <div class={gridClass}>
    {Array.from({ length: fields }, (_, i) => (
      <SkeletonField labelWidth={i % 2 === 0 ? "38%" : "48%"} />
    ))}
  </div>
);

export const SkeletonDl = ({
  labels,
  rows = 4,
}: {
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly rows?: number | undefined;
}): Markup => {
  const count = labels?.length ?? rows;
  return (
    <dl
      class="grid grid-cols-[minmax(120px,max-content)_1fr] gap-x-4 gap-y-1.5 text-xs"
      aria-busy={String(true)}
    >
      {Array.from({ length: count }, (_, i) => {
        const label = labels?.[i];
        const valueWidth = DL_VALUE_WIDTHS[i % DL_VALUE_WIDTHS.length] ?? "60%";
        return [
          <dt class="text-on-surface-variant">
            {label !== undefined ? label : <Skeleton width="6.5rem" height="1.125rem" />}
          </dt>,
          <dd class="m-0">
            <Skeleton width={valueWidth} height="1.125rem" />
          </dd>,
        ];
      })}
    </dl>
  );
};

export const SkeletonAuditList = ({ rows = 4 }: { readonly rows?: number | undefined }): Markup => (
  <ul class="m-0 flex list-none flex-col p-0" aria-busy={String(true)}>
    {Array.from({ length: rows }, (_, i) => (
      <li
        key={`au${i}`}
        class="flex flex-col gap-1 border-b border-outline-variant py-2.5 last:border-b-0"
      >
        <div class={ui.spread}>
          <Skeleton width={i % 2 === 0 ? "10rem" : "12rem"} height="1.125rem" />
          <Skeleton width="8.5rem" height="0.875rem" />
        </div>
      </li>
    ))}
  </ul>
);

export const SkeletonFilterBar = ({
  selects = 0,
  chips = 0,
  hasCheckbox = false,
  hasSubmit = false,
}: {
  readonly selects?: number | undefined;
  readonly chips?: number | undefined;
  readonly hasCheckbox?: boolean | undefined;
  readonly hasSubmit?: boolean | undefined;
}): Markup => (
  <div class="flex flex-wrap items-center justify-between gap-2.5" aria-hidden={String(true)}>
    <div class="flex flex-1 flex-wrap items-center gap-2">
      <div class="min-w-55 max-w-90 flex-1 basis-60">
        <Skeleton width="100%" height="2.25rem" class="rounded-control" />
      </div>
      {Array.from({ length: selects }, () => (
        <Skeleton width="9.5rem" height="2.25rem" class="rounded-control" />
      ))}
      {Array.from({ length: chips }, () => (
        <Skeleton width="5.5rem" height="1.875rem" />
      ))}
      {hasCheckbox === true && <Skeleton width="7.5rem" height="1.25rem" />}
      {hasSubmit === true && <SkeletonButton width="4.5rem" small={true} />}
    </div>
  </div>
);

export const SkeletonTemplateCards = ({
  cards = 3,
}: {
  readonly cards?: number | undefined;
}): Markup => (
  <div class="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-4" aria-busy={String(true)}>
    {Array.from({ length: cards }, () => (
      <Card>
        <div class="flex flex-col gap-3">
          <div class={ui.spread}>
            <Skeleton width="52%" height="1.25rem" />
            <div class={ui.row}>
              <Skeleton width="4rem" height="1.25rem" />
              <Skeleton width="4.5rem" height="1.25rem" />
            </div>
          </div>
          <Skeleton width="44%" height="1rem" />
          <Skeleton width="58%" height="1rem" />
          <div class={ui.row}>
            <SkeletonButton width="7rem" small={true} />
            <SkeletonButton width="4.5rem" small={true} />
          </div>
        </div>
      </Card>
    ))}
  </div>
);

export const SkeletonDocumentPreview = ({
  lineHeaders,
  relatedTitle,
  detailsTitle,
}: {
  readonly lineHeaders: ReadonlyArray<SkeletonHeader>;
  readonly relatedTitle: string;
  readonly detailsTitle: string;
}): Markup => (
  <div
    class="grid grid-cols-1 items-start gap-4 min-[1025px]:grid-cols-[minmax(0,1.6fr)_minmax(280px,0.85fr)]"
    aria-busy={String(true)}
  >
    <section class="flex flex-col gap-4 rounded-panel border border-outline-variant bg-surface-container-lowest p-5">
      <div class={ui.spread}>
        <div class={ui.row}>
          <Skeleton width="4.5rem" height="1.25rem" />
          <Skeleton width="7.5rem" height="1.25rem" />
        </div>
        <Skeleton width="7rem" height="1.375rem" />
      </div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div class="flex flex-col gap-1.5">
          <Skeleton width="4rem" height="0.875rem" />
          <Skeleton width="70%" height="1.25rem" />
          <Skeleton width="82%" height="0.875rem" />
          <Skeleton width="52%" height="0.875rem" />
        </div>
        <div class="flex flex-col gap-1.5">
          <Skeleton width="4.5rem" height="0.875rem" />
          <Skeleton width="66%" height="1.25rem" />
          <Skeleton width="78%" height="0.875rem" />
          <Skeleton width="48%" height="0.875rem" />
        </div>
      </div>
      <SkeletonDl rows={3} />
      <SkeletonTable headers={lineHeaders} rows={3} />
      <div class={ui.stack}>
        <div class="flex justify-between text-xs">
          <Skeleton width="5rem" height="1.125rem" />
          <Skeleton width="6rem" height="1.125rem" />
        </div>
        <div class="flex justify-between text-xs">
          <Skeleton width="4rem" height="1.125rem" />
          <Skeleton width="5.5rem" height="1.125rem" />
        </div>
        <div class="mt-1 flex justify-between border-t border-outline-variant pt-2.5">
          <Skeleton width="6.5rem" height="1.5rem" />
          <Skeleton width="8rem" height="1.5rem" />
        </div>
      </div>
    </section>
    <div class={ui.stack}>
      <Card>
        <CardTitle title={detailsTitle} />
        <SkeletonDl rows={4} />
      </Card>
      <Card>
        <CardTitle title={relatedTitle} />
        <div class="flex flex-col gap-2">
          <Skeleton width="100%" height="3.25rem" class="rounded-control" />
        </div>
      </Card>
    </div>
  </div>
);

export const SkeletonDocumentEditorForm = ({
  customerTitle,
  datesTitle,
  billingTitle,
  linesTitle,
}: {
  readonly customerTitle: string;
  readonly datesTitle: string;
  readonly billingTitle: string;
  readonly linesTitle: string;
}): Markup => (
  <div class={ui.stack} aria-busy={String(true)}>
    <Card>
      <CardTitle title={customerTitle} />
      <div class="flex flex-wrap items-end gap-2.5 [&>[data-slot=field]]:flex-[1_1_200px]">
        <SkeletonField labelWidth="30%" />
        <SkeletonButton width="8rem" />
      </div>
    </Card>
    <Card>
      <CardTitle title={datesTitle} />
      <SkeletonFieldGrid fields={3} gridClass={ui.formGrid3} />
    </Card>
    <Card>
      <CardTitle title={billingTitle} />
      <SkeletonFieldGrid fields={6} gridClass={ui.formGrid} />
    </Card>
    <Card>
      <CardTitle title={linesTitle} />
      <div class={ui.stack}>
        <SkeletonFieldGrid fields={4} gridClass={ui.formGrid} />
        <SkeletonButton width="7rem" small={true} />
      </div>
    </Card>
  </div>
);

export const SkeletonDocumentEditorPreview = ({
  previewTitle,
  vatTitle,
}: {
  readonly previewTitle: string;
  readonly vatTitle: string;
}): Markup => (
  <aside
    class="flex flex-col gap-3 lg:sticky lg:top-[calc(var(--kb-below-header)+1rem)]"
    aria-busy={String(true)}
  >
    <Card>
      <CardTitle title={previewTitle} actions={[<Skeleton width="4.5rem" height="1.25rem" />]} />
      <div class={ui.spread}>
        <Skeleton width="7rem" height="1.125rem" />
        <Skeleton width="5.5rem" height="0.875rem" />
      </div>
      <Separator />
      <div class="flex flex-col gap-1.5 py-1">
        <Skeleton width="60%" height="1.125rem" />
        <Skeleton width="78%" height="0.875rem" />
      </div>
      <Separator />
      <h3>{vatTitle}</h3>
      <div class={cn(ui.stack, "mt-2")}>
        <div class={ui.spread}>
          <Skeleton width="4.5rem" height="1rem" />
          <Skeleton width="5.5rem" height="1rem" />
        </div>
        <div class={ui.spread}>
          <Skeleton width="3.5rem" height="1rem" />
          <Skeleton width="5rem" height="1rem" />
        </div>
        <div class={cn(ui.spread, "border-t border-outline-variant pt-2")}>
          <Skeleton width="5.5rem" height="1.375rem" />
          <Skeleton width="7rem" height="1.375rem" />
        </div>
      </div>
    </Card>
  </aside>
);

export const SkeletonContactDetail = ({
  particularsTitle,
  billingTitle,
  documentsTitle,
  expensesTitle,
  docHeaders,
  expenseHeaders,
}: {
  readonly particularsTitle: string;
  readonly billingTitle: string;
  readonly documentsTitle: string;
  readonly expensesTitle: string;
  readonly docHeaders: ReadonlyArray<SkeletonHeader>;
  readonly expenseHeaders: ReadonlyArray<SkeletonHeader>;
}): Markup => (
  <div class="flex flex-col gap-5" aria-busy={String(true)}>
    <div class={ui.row}>
      <Skeleton width="5rem" height="1.25rem" />
      <Skeleton width="4.5rem" height="1.25rem" />
    </div>
    <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(280px,1fr)]">
      <Card>
        <CardTitle title={particularsTitle} />
        <SkeletonDl rows={6} />
      </Card>
      <Card>
        <CardTitle title={billingTitle} />
        <SkeletonDl rows={5} />
      </Card>
    </div>
    <Card>
      <CardTitle title={documentsTitle} />
      <SkeletonTable headers={docHeaders} rows={3} />
    </Card>
    <Card>
      <CardTitle title={expensesTitle} />
      <SkeletonTable headers={expenseHeaders} rows={2} />
    </Card>
  </div>
);

export const SkeletonContactEditor = ({
  identityTitle,
  addressTitle,
  billingTitle,
}: {
  readonly identityTitle: string;
  readonly addressTitle: string;
  readonly billingTitle: string;
}): Markup => (
  <div class={ui.stack} aria-busy={String(true)}>
    <Card>
      <CardTitle title={identityTitle} />
      <SkeletonFieldGrid fields={4} gridClass={ui.formGrid} />
    </Card>
    <Card>
      <CardTitle title={addressTitle} />
      <SkeletonFieldGrid fields={4} gridClass={ui.formGrid} />
    </Card>
    <Card>
      <CardTitle title={billingTitle} />
      <div class={ui.stack}>
        <SkeletonFieldGrid fields={4} gridClass={ui.formGrid} />
        <SkeletonTextArea />
      </div>
    </Card>
  </div>
);

export const SkeletonExpenseSplit = ({
  attachmentTitle,
  supplierTitle,
  detailsTitle,
  paymentsTitle,
  editMode = false,
}: {
  readonly attachmentTitle: string;
  readonly supplierTitle: string;
  readonly detailsTitle: string;
  readonly paymentsTitle?: string | undefined;
  readonly editMode?: boolean | undefined;
}): Markup => (
  <div
    data-slot="expense-split"
    class="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(280px,0.95fr)_minmax(0,1.35fr)]"
    aria-busy={String(true)}
  >
    <Card>
      <CardTitle title={attachmentTitle} />
      <Skeleton width="100%" height="20rem" class="rounded-control" />
    </Card>
    <div class={ui.stack}>
      <Card>
        <CardTitle title={supplierTitle} />
        {editMode === true ? (
          <SkeletonFieldGrid fields={4} gridClass={ui.formGrid} />
        ) : (
          <SkeletonDl rows={5} />
        )}
      </Card>
      <Card>
        <CardTitle title={detailsTitle} />
        {editMode === true ? (
          <SkeletonFieldGrid fields={6} gridClass={ui.formGrid} />
        ) : (
          <SkeletonDl rows={4} />
        )}
      </Card>
      {editMode !== true && paymentsTitle !== undefined && (
        <Card>
          <CardTitle title={paymentsTitle} />
          <SkeletonDl rows={2} />
        </Card>
      )}
    </div>
  </div>
);

export const SkeletonSharePaper = ({
  bankDetailsTitle,
  issuerLabel,
  buyerLabel,
  lineHeaders,
}: {
  readonly bankDetailsTitle: string;
  readonly issuerLabel: string;
  readonly buyerLabel: string;
  readonly lineHeaders: ReadonlyArray<SkeletonHeader>;
}): Markup => (
  <article
    class="flex flex-col gap-6 rounded-panel border border-outline-variant bg-surface-container-lowest p-7"
    aria-busy={String(true)}
  >
    <header class="flex flex-wrap items-start justify-between gap-5 border-b border-outline-variant pb-4.5">
      <div class="flex flex-col gap-2">
        <div class={ui.row}>
          <Skeleton width="14rem" height="1.625rem" />
          <Skeleton width="4.5rem" height="1.25rem" />
        </div>
        <Skeleton width="10rem" height="1.125rem" />
        <div class={ui.row}>
          <Skeleton width="8.5rem" height="0.875rem" />
          <Skeleton width="8.5rem" height="0.875rem" />
        </div>
      </div>
      <div class="flex flex-col items-start gap-1.5 min-[761px]:items-end">
        <Skeleton width="5.5rem" height="0.875rem" />
        <Skeleton width="9.5rem" height="2.125rem" />
        <div class={cn(ui.row, "mt-1.5")}>
          <Skeleton width="4.5rem" height="1.75rem" class="rounded-control" />
          <SkeletonButton width="7.5rem" small={true} />
        </div>
      </div>
    </header>
    <section class="grid grid-cols-[minmax(0,1fr)] items-center gap-6 rounded-panel border border-outline-variant bg-surface-container-low p-4.5 min-[761px]:grid-cols-[auto_minmax(0,1fr)]">
      <div class="flex flex-col items-center gap-1.5">
        <Skeleton width="9.25rem" height="9.25rem" class="rounded-control" />
        <Skeleton width="5rem" height="0.875rem" />
      </div>
      <div class={ui.stack}>
        <h2>{bankDetailsTitle}</h2>
        <SkeletonDl rows={4} />
        <div class={ui.row}>
          <SkeletonButton width="6rem" small={true} />
          <SkeletonButton width="5.5rem" small={true} />
          <SkeletonButton width="6.5rem" small={true} />
        </div>
      </div>
    </section>
    <section class="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-5">
      <div class="flex flex-col gap-1.5">
        <span class={cn(ui.small, ui.muted)}>{issuerLabel}</span>
        <Skeleton width="62%" height="1.25rem" />
        <Skeleton width="78%" height="0.875rem" />
        <Skeleton width="45%" height="0.875rem" />
      </div>
      <div class="flex flex-col gap-1.5">
        <span class={cn(ui.small, ui.muted)}>{buyerLabel}</span>
        <Skeleton width="58%" height="1.25rem" />
        <Skeleton width="74%" height="0.875rem" />
        <Skeleton width="42%" height="0.875rem" />
      </div>
    </section>
    <SkeletonTable headers={lineHeaders} rows={3} />
    <div class="ml-auto flex w-[min(320px,100%)] flex-col gap-2">
      <div class={ui.spread}>
        <Skeleton width="5rem" height="1rem" />
        <Skeleton width="6rem" height="1rem" />
      </div>
      <div class={ui.spread}>
        <Skeleton width="3.5rem" height="1rem" />
        <Skeleton width="5rem" height="1rem" />
      </div>
      <div class={cn(ui.spread, "border-t border-outline-variant pt-2.5")}>
        <Skeleton width="6rem" height="1.375rem" />
        <Skeleton width="7.5rem" height="1.375rem" />
      </div>
    </div>
  </article>
);

export const SkeletonConsentCards = ({
  permissionsTitle,
  tableHeaders,
}: {
  readonly permissionsTitle: string;
  readonly tableHeaders: ReadonlyArray<SkeletonHeader>;
}): Markup => (
  <div class="flex flex-col gap-4.5" aria-busy={String(true)}>
    <Card>
      <div class="flex items-center gap-3.5">
        <Skeleton width="2.75rem" height="2.75rem" class="flex-none rounded-control" />
        <div class="flex flex-1 flex-col gap-1.5">
          <Skeleton width="58%" height="1.375rem" />
          <Skeleton width="38%" height="0.875rem" />
        </div>
      </div>
    </Card>
    <Card>
      <div class={ui.stack}>
        <SkeletonField labelWidth="28%" />
        <Skeleton width="65%" height="0.875rem" />
      </div>
    </Card>
    <Card>
      <CardTitle
        title={permissionsTitle}
        actions={[<Skeleton width="4.5rem" height="1.25rem" />]}
      />
      <div class={ui.stack}>
        <Skeleton width="100%" height="2.25rem" class="rounded-control" />
        <SkeletonTable headers={tableHeaders} rows={4} />
        <Skeleton width="72%" height="0.875rem" />
        <div class={ui.spread}>
          <SkeletonButton width="5.5rem" />
          <SkeletonButton width="7rem" />
        </div>
      </div>
    </Card>
  </div>
);

export const SkeletonInvitationCard = ({
  labels,
}: {
  readonly labels: ReadonlyArray<string>;
}): Markup => (
  <Card class="flex w-[min(500px,100%)] flex-col gap-4 p-7">
    <div class={ui.spread}>
      <Skeleton width="62%" height="1.5rem" />
      <Skeleton width="4.5rem" height="1.25rem" />
    </div>
    <div class="flex flex-col gap-1.5">
      <Skeleton width="95%" height="1rem" />
      <Skeleton width="72%" height="1rem" />
    </div>
    <SkeletonDl labels={labels} />
    <div class={ui.row}>
      <SkeletonButton width="8rem" />
      <SkeletonButton width="6rem" />
    </div>
  </Card>
);
