/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Shared visual components private to Settings:
 * - Distinct Classic Czech vs Modern Minimal miniature invoice preview cards (Screen 18)
 * - Granular 10-area Read/Write scope matrix (Screen 21)
 */
import type { Scope, ScopeArea } from "@kvitbit/api-contract";
import type { PdfTemplate } from "@kvitbit/domain";
import { localizeRegisterEntry } from "@kvitbit/domain/contract";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { Locale } from "../../app/prefs";
import type { Markup } from "../../ui/html";
import { Badge, CellCheckbox, Segmented } from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { sCopy } from "./copy";

export interface BrandingPreviewProps {
  readonly template: PdfTemplate;
  readonly accentColor: string;
  readonly companyName: string;
  readonly ico: string;
  readonly dic: string;
  readonly registerEntry: string;
  readonly footerText: string;
  readonly hasLogo: boolean;
  readonly hasStamp: boolean;
  readonly previewLocale: Locale;
}

const classicBrandingPreview = (
  p: BrandingPreviewProps,
  company: string,
  ico: string,
  dic: string,
  reg: string,
): Markup => {
  const loc = p.previewLocale;
  return (
    <div
      data-slot={"pdf-mini-classic"}
      class={
        "flex flex-col gap-3 rounded-panel border border-outline-variant bg-surface-container-lowest p-4 text-xs leading-[1.35] text-on-surface"
      }
      data-template={"classic"}
      style={{ "--kb-preview-accent": p.accentColor }}
    >
      <div
        class={
          "flex items-center justify-between border-b-2 border-[var(--kb-preview-accent,var(--md-sys-color-primary))] pb-2"
        }
      >
        <div class={"flex items-center gap-2"}>
          {p.hasLogo && (
            <span
              class={
                "inline-flex items-center justify-center border border-[var(--kb-preview-accent,var(--md-sys-color-primary))] px-1.5 py-0.5 text-xs font-bold tracking-[0.06em] text-[var(--kb-preview-accent,var(--md-sys-color-primary))]"
              }
            >
              {sCopy(loc, "preview.logo")}
            </span>
          )}
          <strong>{sCopy(loc, "preview.invoiceLabel")}</strong>
        </div>
        <span class={cn(ui.mono, "font-semibold")}>{"2026-0042"}</span>
      </div>
      <div class={"grid grid-cols-2 gap-2"}>
        <div class={"flex flex-col gap-0.5 border border-outline-variant p-2"}>
          <span class={"text-xs uppercase tracking-[0.05em] text-on-surface-variant"}>
            {sCopy(loc, "preview.supplier")}
          </span>
          <strong>{company}</strong>
          <span class={ui.mono}>{`IČO ${ico} · DIČ ${dic}`}</span>
          <span class={"text-xs text-on-surface-variant"}>{reg}</span>
        </div>
        <div class={"flex flex-col gap-0.5 border border-outline-variant p-2"}>
          <span class={"text-xs uppercase tracking-[0.05em] text-on-surface-variant"}>
            {sCopy(loc, "preview.customer")}
          </span>
          <strong>{"Alza.cz a.s."}</strong>
          <span class={ui.mono}>{"IČO 27082440"}</span>
          <span class={"text-xs text-on-surface-variant"}>{"Jankovcova 1522/53, Praha 7"}</span>
        </div>
      </div>
      <table
        class={
          "w-full border-collapse text-xs [&_td]:border [&_td]:border-outline-variant [&_td]:px-1.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-outline-variant [&_th]:bg-surface-container-low [&_th]:px-1.5 [&_th]:py-1.5 [&_th]:font-semibold"
        }
      >
        <thead>
          <tr>
            <th class={"text-left"}>{sCopy(loc, "preview.item")}</th>
            <th class={"text-right"}>{sCopy(loc, "preview.qty")}</th>
            <th class={"text-right"}>{sCopy(loc, "preview.vat")}</th>
            <th class={"text-right"}>{sCopy(loc, "preview.total")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class={"text-left"}>{sCopy(loc, "preview.sampleItem1")}</td>
            <td class={cn("text-right", ui.num)}>{"1"}</td>
            <td class={cn("text-right", ui.num)}>{"21 %"}</td>
            <td class={cn("text-right", ui.num)}>{"30 000 Kč"}</td>
          </tr>
          <tr>
            <td class={"text-left"}>{sCopy(loc, "preview.sampleItem2")}</td>
            <td class={cn("text-right", ui.num)}>{"4 h"}</td>
            <td class={cn("text-right", ui.num)}>{"21 %"}</td>
            <td class={cn("text-right", ui.num)}>{"10 000 Kč"}</td>
          </tr>
        </tbody>
      </table>
      <div class={"flex items-end justify-between gap-3 border-t border-outline-variant pt-2"}>
        <div class={"flex items-center gap-2"}>
          <span
            class={
              "inline-flex size-9 items-center justify-center border border-outline font-mono text-xs font-bold"
            }
          >
            {"QR"}
          </span>
          <div>
            <div class={"text-xs uppercase tracking-[0.05em] text-on-surface-variant"}>
              {sCopy(loc, "preview.qr")}
            </div>
            <div class={ui.mono}>{`${sCopy(loc, "preview.vs")}: 20260042`}</div>
          </div>
        </div>
        <div class={"flex flex-col items-end gap-1"}>
          <span class={"text-xs uppercase tracking-[0.05em] text-on-surface-variant"}>
            {sCopy(loc, "preview.totalDue")}
          </span>
          <strong class={ui.num}>{"48 400,00 Kč"}</strong>
          {p.hasStamp && (
            <span
              class={
                "mt-1 border border-dashed border-[var(--kb-preview-accent,var(--md-sys-color-primary))] px-2 py-0.5 text-xs uppercase text-[var(--kb-preview-accent,var(--md-sys-color-primary))]"
              }
            >
              {sCopy(loc, "preview.stamp")}
            </span>
          )}
        </div>
      </div>
      {Str.trim(p.footerText) !== "" && (
        <div class={"border-t border-outline-variant pt-1.5 text-xs text-on-surface-variant"}>
          {Str.trim(p.footerText)}
        </div>
      )}
    </div>
  );
};

/**
 * Renders a distinct miniature invoice preview for either `classic` (Classic Czech ledger grid)
 * or `modern_minimal` (Modern Minimal airy layout with accent stripe).
 */
export const BrandingMiniPreview = (p: BrandingPreviewProps): Markup => {
  const loc = p.previewLocale;
  const company = Str.trim(p.companyName) || "Novák Design s.r.o.";
  const ico = Str.trim(p.ico) || "27082440";
  const dic = Str.trim(p.dic) || "CZ27082440";
  const reg = localizeRegisterEntry(p.registerEntry, loc) ?? "C 123456, Městský soud v Praze";
  const isClassic = p.template === "classic";

  if (isClassic) return classicBrandingPreview(p, company, ico, dic, reg);

  return (
    <div
      data-slot="pdf-mini-modern"
      class="flex flex-col gap-3 overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest px-4 pb-4 pt-0 text-xs leading-[1.35] text-on-surface"
      data-template="modern_minimal"
      style={{ "--kb-preview-accent": p.accentColor }}
    >
      <div class="-mx-4 mb-1 h-1.5 bg-[var(--kb-preview-accent,var(--md-sys-color-primary))]" />
      <div class="flex items-baseline justify-between gap-2">
        <div class="flex items-center gap-2">
          {p.hasLogo && (
            <span class="inline-flex items-center justify-center border border-[var(--kb-preview-accent,var(--md-sys-color-primary))] px-1.5 py-0.5 text-xs font-bold tracking-[0.06em] text-[var(--kb-preview-accent,var(--md-sys-color-primary))]">
              {sCopy(loc, "preview.logo")}
            </span>
          )}
          <span class="text-sm font-semibold">{company}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <span class="rounded-badge bg-surface-container-high px-1.5 py-0.5 text-xs font-semibold tracking-[0.05em] text-[var(--kb-preview-accent,var(--md-sys-color-primary))]">
            {sCopy(loc, "preview.modernLabel")}
          </span>
          <span class={ui.mono}>2026-0042</span>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3 border-b border-outline-variant py-2">
        <div>
          <span class="text-xs uppercase tracking-[0.05em] text-on-surface-variant">
            {sCopy(loc, "preview.supplier")}
          </span>
          <div class={ui.mono}>{`${ico} · ${dic}`}</div>
        </div>
        <div>
          <span class="text-xs uppercase tracking-[0.05em] text-on-surface-variant">
            {sCopy(loc, "preview.customer")}
          </span>
          <div>Alza.cz a.s.</div>
        </div>
      </div>
      <div class="flex flex-col gap-1.5">
        <div class="flex justify-between gap-2 border-b border-outline-variant pb-1.5">
          <span>{sCopy(loc, "preview.sampleItem1")}</span>
          <span class={ui.num}>30 000 Kč</span>
        </div>
        <div class="flex justify-between gap-2 border-b border-outline-variant pb-1.5">
          <span>{sCopy(loc, "preview.sampleItem2")}</span>
          <span class={ui.num}>10 000 Kč</span>
        </div>
      </div>
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="inline-flex size-9 items-center justify-center border border-outline font-mono text-xs font-bold">
            QR
          </span>
          <span class={ui.mono}>20260042</span>
        </div>
        <div class="flex flex-col items-end border-l-4 border-[var(--kb-preview-accent,var(--md-sys-color-primary))] bg-surface-container-low px-2.5 py-1.5">
          <span>{sCopy(loc, "preview.totalDue")}</span>
          <strong class={ui.num}>48 400,00 Kč</strong>
        </div>
      </div>
      <div class="border-t border-outline-variant pt-1.5 text-xs text-on-surface-variant">
        {Str.trim(p.footerText) !== "" ? Str.trim(p.footerText) : reg}
      </div>
    </div>
  );
};

export interface ScopeMatrixProps {
  readonly state: ViewModels.ScopePickerState;
  readonly t: I18n.Translator;
  readonly onPreset: (preset: "read" | "read_write") => Action;
  readonly onCustom: Action;
  readonly onToggle: (scope: Scope) => Action;
}

/** Interactive 10-area Read/Write scope picker (API key creation). */
export const ScopeMatrixEditor = (o: ScopeMatrixProps): Markup => {
  const rows = ViewModels.ScopePicker.rows(o.state);
  const canRead = ViewModels.presetAvailable(o.state, "read");
  const canWrite = ViewModels.presetAvailable(o.state, "read_write");

  return (
    <div class={ui.stack}>
      <Segmented
        label={o.t.t("scopePicker.title")}
        selected={o.state.mode}
        items={[
          ...(canRead ? [{ id: "read", label: o.t.t("scopePicker.presetRead") }] : []),
          ...(canWrite ? [{ id: "read_write", label: o.t.t("scopePicker.presetReadWrite") }] : []),
          { id: "custom", label: o.t.t("scopePicker.custom") },
        ]}
        onSelect={(id) =>
          id === "read" || id === "read_write"
            ? o.onPreset(id)
            : id === "custom"
              ? o.onCustom
              : undefined
        }
      />
      <p class={cn(ui.small, ui.muted)}>{o.t.t("scopePicker.writeImpliesRead")}</p>
      <div class="overflow-x-auto rounded-panel border border-outline-variant bg-surface-container-lowest">
        <table
          data-slot="scope-matrix"
          class="w-full border-collapse [&_input[type=checkbox]]:h-4 [&_input[type=checkbox]]:w-4 [&_input[type=checkbox]]:accent-primary [&_td]:border-b [&_td]:border-outline-variant [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_th]:border-b [&_th]:border-outline-variant [&_th]:bg-surface-container-low [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-xs [&_th]:font-semibold [&_th]:uppercase [&_th]:tracking-[0.04em] [&_th]:text-on-surface-variant [&_tr:last-child_td]:border-b-0"
        >
          <thead>
            <tr>
              <th use={(builder) => builder.attr("scope", "col")} class="text-left">
                {o.t.t("scopePicker.area")}
              </th>
              <th use={(builder) => builder.attr("scope", "col")} class="text-right">
                {o.t.t("scopePicker.read")}
              </th>
              <th use={(builder) => builder.attr("scope", "col")} class="text-right">
                {o.t.t("scopePicker.write")}
              </th>
            </tr>
          </thead>
          <tbody>
            {Arr.map(rows, (row) => {
              const readChecked = row.level === "read" || row.level === "write";
              const writeChecked = row.level === "write";
              const areaLabel = o.t.translate(
                I18n.enumText({ name: "scopeArea", value: row.area }),
              );
              return (
                <tr key={row.area}>
                  <td>{areaLabel}</td>
                  <td class="text-right">
                    <CellCheckbox
                      aria-label={`${areaLabel} — ${o.t.t("scopePicker.read")}`}
                      checked={readChecked}
                      onChange={row.readEnabled ? () => o.onToggle(`${row.area}:read`) : undefined}
                      disabled={!row.readEnabled}
                    />
                  </td>
                  <td class="text-right">
                    <CellCheckbox
                      aria-label={`${areaLabel} — ${o.t.t("scopePicker.write")}`}
                      checked={writeChecked}
                      onChange={
                        row.writeEnabled ? () => o.onToggle(`${row.area}:write`) : undefined
                      }
                      disabled={!row.writeEnabled}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/** Compact read-only scope badges for an existing API Key or Connected MCP App. */
export const ScopeSummaryBadges = ({
  t,
  areas,
}: {
  readonly t: I18n.Translator;
  readonly areas: ReadonlyArray<{
    readonly area: ScopeArea;
    readonly level: ViewModels.AreaLevel;
  }>;
}): Markup => {
  const active = Arr.filter(areas, (a) => a.level !== "none");
  if (active.length === 0)
    return <Badge label={t.translate(I18n.enumText({ name: "scopeLevel", value: "none" }))} />;
  return (
    <div class="flex flex-wrap gap-1">
      {Arr.map(active, (a) => (
        <Badge
          label={`${t.translate(I18n.enumText({ name: "scopeArea", value: a.area }))}: ${t.translate(I18n.enumText({ name: "scopeLevel", value: a.level }))}`}
          tone={a.level === "write" ? "proforma" : "outline"}
        />
      ))}
    </div>
  );
};
