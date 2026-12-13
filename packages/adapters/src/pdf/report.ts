/** Report export PDF (D11), in the Modern Minimal chrome of mockup screen 24. */

import type { Locale } from "@kvitbit/domain";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import { escapeHtml as e, formatDateTime, formatMoney } from "./format";
import { LABELS } from "./labels";
import type { ReportCell, ReportRenderModel } from "./model";
import { MODERN_CSS } from "./modern";
import { type BrandingView, brandingView } from "./prepare";
import { page, SANS_FALLBACK, systemFacesFor } from "./shell";

const REPORT_CSS = `
.rep-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.rk { padding: 9px 11px; border-radius: 6px; background: var(--p-tint); }
.rk-v { font-family: 'Chillax', ${SANS_FALLBACK}; font-weight: 600; font-size: 14px; color: #09090B; margin-top: 2px; white-space: nowrap; }
.rk-v.accent { color: var(--p-accent); }
.rep-total { max-width: 290px; margin-left: auto; width: 100%; }
${systemFacesFor(SANS_FALLBACK)}
`;

const cell = (c: ReportCell, align: "left" | "right", lang: Locale): string => {
  const cls = align === "right" ? ' class="r"' : "";
  if ("text" in c) return `<td${cls}>${e(c.text)}</td>`;
  if ("count" in c) return `<td class="r mono">${e(String(c.count))}</td>`;
  return `<td${cls}>${c.money.amount.pipe(formatMoney(c.money.currency, lang), e)}</td>`;
};

const reportHeader = (model: ReportRenderModel, brand: BrandingView, lang: Locale): string => {
  const t = LABELS[lang];
  const { companyId, vatId, name } = model.workspace;
  const ids = Arr.join(
    Arr.filter(
      [
        companyId !== null && companyId !== "" ? `${t.companyId} ${companyId}` : null,
        vatId !== null && vatId !== "" ? `${t.vatId} ${vatId}` : null,
      ],
      (x) => x !== null,
    ),
    " · ",
  );
  return `<header class="mo-top">
  <div>
    <div class="eyebrow">${e(model.periodLabel)}</div>
    <div class="big-num" style="font-size:21px;">${e(model.title)}</div>
  </div>
  <div class="issuer-top">
    <div><div class="name">${e(name)}</div>${ids !== "" ? `<div class="mono ids">${e(ids)}</div>` : ""}</div>
    ${brand.logo ?? `<span class="logo-pill">${e(brand.initials)}</span>`}
  </div>
</header>`;
};

const reportKpis = (kpis: ReportRenderModel["kpis"], lang: Locale): string => {
  if (kpis.length === 0) return "";
  return `<div class="rep-kpis keep">${Arr.join(
    Arr.map(
      kpis,
      (k) =>
        `<div class="rk"><div class="k-lbl">${e(k.label)}</div><div class="rk-v${k.emphasis === true ? " accent" : ""}">${k.value.amount.pipe(formatMoney(k.value.currency, lang), e)}</div></div>`,
    ),
    "",
  )}</div>`;
};

const reportTable = ({ columns, rows }: ReportRenderModel["table"], lang: Locale): string => {
  const body = Arr.join(
    Arr.map(
      rows,
      (row) =>
        `<tr${row.tone === "deduction" ? ' class="deduct"' : ""}>${Arr.join(
          Arr.map(row.cells, (c, i) => cell(c, columns[i]?.align ?? "left", lang)),
          "",
        )}</tr>`,
    ),
    "",
  );
  return `<table class="mo-items">
  <thead><tr>${Arr.join(
    Arr.map(columns, (c) => `<th${c.align === "right" ? ' class="r"' : ""}>${e(c.label)}</th>`),
    "",
  )}</tr></thead>
  <tbody>${body}</tbody>
</table>`;
};

export const renderReportHtml: {
  (lang: Locale): (model: ReportRenderModel) => string;
  (model: ReportRenderModel, lang: Locale): string;
} = Fn.dual(2, (model: ReportRenderModel, lang: Locale): string => {
  const brand = brandingView(model.branding, model.workspace.name);
  const footer = Arr.join(
    Arr.filter(
      [model.footerNote, `${LABELS[lang].generated} ${formatDateTime(model.generatedAt, lang)}`],
      (x) => x !== null,
    ),
    " · ",
  );

  const body = `<article class="sheet tnum" data-template="report">
<div class="rail"></div>
<div class="inner">
${reportHeader(model, brand, lang)}
${reportKpis(model.kpis, lang)}
${reportTable(model.table, lang)}
${
  model.total === null
    ? ""
    : `<div class="sum-grand rep-total keep"><span class="lbl" style="font-size:10px;">${e(model.total.label)}</span><span class="hd val" style="font-size:16px;" data-section="grand-total">${model.total.value.amount.pipe(formatMoney(model.total.value.currency, lang), e)}</span></div>`
}
<footer class="doc-footer">
  <span>${e(footer)}</span>
  <span class="brand-lockup" data-section="brand">${brand.brandMark}</span>
</footer>
</div>
</article>`;

  return page({
    lang,
    title: `${model.title} ${model.periodLabel}`,
    css: MODERN_CSS + REPORT_CSS,
    accent: brand.accent,
    tint: brand.tint,
    body,
  });
});
