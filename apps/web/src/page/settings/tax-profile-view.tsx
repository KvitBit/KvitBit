/** @jsxImportSource @kvitbit/effect-ui-jsx */
import {
  IncomeExpenseMode,
  TaxChildOrder,
  TaxDisability,
  TaxOfficeCode,
  TaxSubjectType,
} from "@kvitbit/domain/contract";
import type { Action, Send } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AutosaveStatus } from "../../app/autosave-view";
import { type Translator, textOf, translator } from "../../app/i18n";
import { canManageWorkspaceSettings, type PageContext } from "../../app/page";
import * as Remote from "../../app/remote";
import { workplaceOptions } from "../../app/tax-workplaces";
import type { Markup } from "../../ui/html";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Checkbox,
  SelectField,
  TextField,
} from "../../ui/kit";
import { SkeletonFieldGrid } from "../../ui/skeletons";
import { ui } from "../../ui/styles";
import { enumLabel } from "../records/shared";
import { canEditSettings, isInitialRead, Message, type Model } from "./state";
import {
  ADVANCE_FIELDS,
  type ChildDraft,
  childYearOf,
  type DEDUCTION_FIELDS,
  type HintKey,
  hintsOf,
  type PersonDraft,
  type PersonField,
  TaxProfileMessage,
  type TaxProfileState,
  type YearDraft,
  type YearField,
  yearDraft,
  yearsOf,
} from "./tax-profile-state";

const MAX_CHILDREN = 20;

interface View {
  readonly t: Translator;
  readonly state: TaxProfileState;
  readonly act: (message: TaxProfileMessage) => Action;
  readonly disabled: boolean;
  readonly hints: ReadonlyMap<string, HintKey>;
  readonly issues: ReadonlyMap<string, string>;
}

const idOf = (path: string): string => `kb-tax-profile-${Str.replace(/\./gu, "-")(path)}`;

/** The server's Invalid issue at `path`, else a client hint once a Save was refused. */
const errorAt = (v: View, path: string): string | undefined => {
  const issue = v.issues.get(path);
  if (issue !== undefined) return issue;
  const hint = v.hints.get(path);
  return v.state.showErrors && hint !== undefined
    ? v.t.t(`settings.taxProfile.hint.${hint}`)
    : undefined;
};

interface InputOptions {
  readonly path: string;
  readonly label: string;
  readonly value: string;
  readonly onInput: (value: string) => Action;
  readonly hint?: string | undefined;
  readonly kind?: "text" | "digits" | "date";
  readonly autocomplete?: string;
}

const input = (v: View, o: InputOptions): Markup => (
  <TextField
    id={idOf(o.path)}
    label={o.label}
    value={o.value}
    hint={o.hint}
    error={errorAt(v, o.path)}
    disabled={v.disabled}
    autocomplete={o.autocomplete ?? "off"}
    {...(o.kind === "digits" ? { inputMode: "numeric", mono: true } : {})}
    {...(o.kind === "date" ? { type: "date" } : {})}
    onInput={o.onInput}
  />
);

const notSet = (t: Translator) => ({ value: "", label: t.t("settings.taxProfile.notSet") });

// --- Taxpayer -----------------------------------------------------------------------------------

const viewTaxpayer = (v: View): Markup => {
  const { t, act } = v;
  const fields = v.state.draft.fields;
  const change =
    (field: "officeCode" | "workplaceCode" | "subjectType" | "defaultExpenseMode") =>
    (value: string) =>
      act(TaxProfileMessage.ChangedField({ field, value }));
  const text = (
    field: "firstName" | "lastName" | "title" | "birthNumber" | "czNace",
    label: string,
    extra: Partial<InputOptions> = {},
  ) =>
    input(v, {
      path: field,
      label,
      value: fields[field],
      onInput: (value) => act(TaxProfileMessage.ChangedField({ field, value })),
      ...extra,
    });
  return (
    <Card data-testid="tax-profile-taxpayer">
      <CardTitle title={t.t("settings.taxProfile.taxpayer.title")} />
      <p class={ui.muted}>{t.t("settings.taxProfile.taxpayer.intro")}</p>
      <div data-slot="form-grid" class={ui.formGridAuto}>
        {text("firstName", t.t("settings.taxProfile.field.firstName"), {
          autocomplete: "given-name",
        })}
        {text("lastName", t.t("settings.taxProfile.field.lastName"), {
          autocomplete: "family-name",
        })}
        {text("title", t.t("settings.taxProfile.field.title"), {
          autocomplete: "honorific-prefix",
        })}
        {text("birthNumber", t.t("settings.taxProfile.field.birthNumber"), {
          kind: "digits",
          hint: t.t("settings.taxProfile.field.birthNumberHint"),
        })}
        <SelectField
          id={idOf("officeCode")}
          label={t.t("settings.taxProfile.field.office")}
          value={fields.officeCode}
          disabled={v.disabled}
          options={[
            notSet(t),
            ...Arr.map(TaxOfficeCode.literals, (code) => ({
              value: code,
              label: enumLabel(t, "taxOffice", code),
            })),
          ]}
          onChange={change("officeCode")}
        />
        <SelectField
          id={idOf("workplaceCode")}
          label={t.t("settings.taxProfile.field.workplace")}
          value={fields.workplaceCode}
          disabled={v.disabled}
          options={[
            notSet(t),
            ...workplaceOptions({ office: fields.officeCode, current: fields.workplaceCode }),
          ]}
          onChange={change("workplaceCode")}
        />
        <SelectField
          id={idOf("subjectType")}
          label={t.t("reports.tax.subjectType")}
          value={fields.subjectType}
          disabled={v.disabled}
          options={[
            { value: "", label: t.t("reports.tax.subjectType.auto") },
            ...Arr.map(TaxSubjectType.literals, (code) => ({
              value: code,
              label: enumLabel(t, "taxSubjectType", code),
            })),
          ]}
          onChange={change("subjectType")}
        />
        <SelectField
          id={idOf("defaultExpenseMode")}
          label={t.t("settings.taxProfile.field.expenseMode")}
          value={fields.defaultExpenseMode}
          disabled={v.disabled}
          options={[
            notSet(t),
            ...Arr.map(IncomeExpenseMode.literals, (mode) => ({
              value: mode,
              label: enumLabel(t, "incomeExpenseMode", mode),
            })),
          ]}
          onChange={change("defaultExpenseMode")}
        />
        {text("czNace", t.t("settings.taxProfile.field.czNace"), {
          kind: "digits",
          hint: t.t("settings.taxProfile.field.czNaceHint"),
        })}
      </div>
    </Card>
  );
};

// --- Family -------------------------------------------------------------------------------------

const PERSON_INPUTS: ReadonlyArray<{
  readonly field: PersonField;
  readonly kind: "text" | "digits" | "date";
}> = [
  { field: "firstName", kind: "text" },
  { field: "lastName", kind: "text" },
  { field: "title", kind: "text" },
  { field: "birthDate", kind: "date" },
  { field: "birthNumber", kind: "digits" },
];

/** The rodné číslo is the identifier; the birth date only stands in for a missing one. */
const personHint = (t: Translator, field: PersonField): string | undefined => {
  if (field === "birthNumber") return t.t("settings.taxProfile.field.birthNumberHint");
  return field === "birthDate" ? t.t("settings.taxProfile.field.birthDateHint") : undefined;
};

const personInputs = (
  v: View,
  base: string,
  person: PersonDraft,
  onChange: (field: PersonField, value: string) => Action,
): ReadonlyArray<Markup> =>
  Arr.map(PERSON_INPUTS, ({ field, kind }) =>
    input(v, {
      path: `${base}.${field}`,
      label: v.t.t(`settings.taxProfile.field.${field}`),
      value: person[field],
      kind,
      hint: personHint(v.t, field),
      onInput: (value) => onChange(field, value),
    }),
  );

const orderOf = (value: string) =>
  Arr.findFirst(TaxChildOrder.literals, (order) => `${order}` === value);

/** Identity only: the order and the months are per tax year, in the annual facts. */
const viewChild = (v: View, child: ChildDraft, index: number): Markup => {
  const { t, act } = v;
  const heading = t.t("settings.taxProfile.children.heading", { number: `${index + 1}` });
  return (
    <fieldset
      class="m-0 flex min-w-0 flex-col gap-3 border-0 border-t border-outline-variant p-0 pt-3"
      data-testid="tax-profile-child"
    >
      <legend class="sr-only">{heading}</legend>
      <div class={ui.spread}>
        <h3 class="font-medium">{heading}</h3>
        <Button
          label={t.t("settings.taxProfile.children.remove")}
          ariaLabel={`${t.t("settings.taxProfile.children.remove")}: ${heading}`}
          variant="ghost"
          small={true}
          disabled={v.disabled}
          testId={`tax-profile-remove-${child.id}`}
          onClick={act(TaxProfileMessage.RemovedChild({ id: child.id }))}
        />
      </div>
      <div data-slot="form-grid" class={ui.formGridAuto}>
        {personInputs(v, `children.${index}`, child.person, (field, value) =>
          act(TaxProfileMessage.ChangedChild({ id: child.id, field, value })),
        )}
      </div>
    </fieldset>
  );
};

const viewSpouse = (v: View): Markup => {
  const { t, act } = v;
  const draft = v.state.draft;
  return (
    <fieldset class="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
      <legend class={ui.fieldLabel}>{t.t("settings.taxProfile.spouse.legend")}</legend>
      <Checkbox
        id={idOf("hasSpouse")}
        label={t.t("settings.taxProfile.spouse.toggle")}
        checked={draft.hasSpouse}
        disabled={v.disabled}
        onToggle={(enabled) => act(TaxProfileMessage.ToggledSpouse({ enabled }))}
      />
      <p class={cnSmall}>{t.t("settings.taxProfile.spouse.hint")}</p>
      {draft.hasSpouse && (
        <div data-slot="form-grid" class={ui.formGridAuto}>
          {personInputs(v, "spouse", draft.spouse, (field, value) =>
            act(TaxProfileMessage.ChangedSpouse({ field, value })),
          )}
        </div>
      )}
    </fieldset>
  );
};

const cnSmall = `${ui.small} ${ui.muted}`;

const viewFamily = (v: View): Markup => {
  const { t, act } = v;
  const children = v.state.draft.children;
  return (
    <Card data-testid="tax-profile-family">
      <CardTitle title={t.t("settings.taxProfile.family.title")} />
      {viewSpouse(v)}
      <fieldset class="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <legend class={ui.fieldLabel}>{t.t("settings.taxProfile.children.legend")}</legend>
        <p class={cnSmall}>{t.t("settings.taxProfile.children.hint")}</p>
        {Arr.isReadonlyArrayNonEmpty(children) ? (
          Arr.map(children, (child, index) => viewChild(v, child, index))
        ) : (
          <p class={ui.muted}>{t.t("settings.taxProfile.children.empty")}</p>
        )}
        <div>
          <Button
            label={t.t("settings.taxProfile.children.add")}
            disabled={v.disabled || children.length >= MAX_CHILDREN}
            testId="tax-profile-add-child"
            onClick={act(TaxProfileMessage.AddedChild())}
          />
        </div>
      </fieldset>
    </Card>
  );
};

// --- Annual facts -------------------------------------------------------------------------------

const yearInput = (
  v: View,
  year: YearDraft,
  field: YearField,
  path: string,
  hint?: string,
): Markup =>
  input(v, {
    path: `years.${v.state.year}.${path}`,
    label: v.t.t(YEAR_LABELS[field]),
    value: year.values[field],
    kind: "digits",
    hint,
    onInput: (value) => v.act(TaxProfileMessage.ChangedYear({ field, value })),
  });

const YEAR_LABELS = {
  activityMonths: "settings.taxProfile.year.activityMonths",
  spouseMonths: "settings.taxProfile.year.spouseMonths",
  spouseZtppMonths: "settings.taxProfile.year.spouseZtppMonths",
  disabilityMonths: "settings.taxProfile.year.disabilityMonths",
  ztppMonths: "settings.taxProfile.year.ztppMonths",
  giftsCzk: "settings.taxProfile.deductions.giftsCzk",
  mortgageInterestCzk: "settings.taxProfile.deductions.mortgageInterestCzk",
  mortgageMonths: "settings.taxProfile.deductions.mortgageMonths",
  pensionCzk: "settings.taxProfile.deductions.pensionCzk",
  lifeInsuranceCzk: "settings.taxProfile.deductions.lifeInsuranceCzk",
  dipCzk: "settings.taxProfile.deductions.dipCzk",
  longTermCareCzk: "settings.taxProfile.deductions.longTermCareCzk",
  employerWithholdingCzk: "settings.taxProfile.advances.employerWithholdingCzk",
  taxAdvancesCzk: "settings.taxProfile.advances.taxAdvancesCzk",
  lumpSumAdvancesCzk: "settings.taxProfile.advances.lumpSumAdvancesCzk",
} as const satisfies Record<YearField, string>;

const childName = (t: Translator, child: ChildDraft, index: number): string => {
  const name = Str.trim(`${child.person.firstName} ${child.person.lastName}`);
  return name.length === 0
    ? t.t("settings.taxProfile.year.unnamedChild", { number: `${index + 1}` })
    : name;
};

/** Per child: the order it is claimed in, then its months with and without ZTP/P. */
const childYears = (v: View, year: YearDraft): ReadonlyArray<Markup> =>
  Arr.flatMap(v.state.draft.children, (child, index) => {
    const name = childName(v.t, child, index);
    const entry = childYearOf(v.state.draft.children, year, child.id);
    return [
      <SelectField
        id={idOf(`years.${v.state.year}.children.${child.id}.order`)}
        label={v.t.t("settings.taxProfile.year.childOrder", { name })}
        value={`${entry.order}`}
        disabled={v.disabled}
        options={Arr.map(TaxChildOrder.literals, (order) => ({
          value: `${order}`,
          label: v.t.t(`settings.taxProfile.children.order${order}`),
        }))}
        onChange={(value) => {
          const order = orderOf(value);
          return order._tag === "Some"
            ? v.act(TaxProfileMessage.ChangedChildOrder({ id: child.id, order: order.value }))
            : undefined;
        }}
      />,
      ...Arr.map(["months", "ztppMonths"] as const, (field) =>
        input(v, {
          path: `years.${v.state.year}.children.${child.id}.${field}`,
          label: v.t.t(
            field === "months"
              ? "settings.taxProfile.year.childMonths"
              : "settings.taxProfile.year.childZtppMonths",
            { name },
          ),
          value: entry[field],
          kind: "digits",
          onInput: (value) =>
            v.act(TaxProfileMessage.ChangedChildMonths({ id: child.id, field, value })),
        }),
      ),
    ];
  });

/** The year's disability: the invalidity pension it is claimed for (§35ba(1)(c) or (d)). */
const viewDisability = (v: View, year: YearDraft): Markup => {
  const { t, act } = v;
  const decode = Schema.decodeUnknownOption(TaxDisability);
  return (
    <fieldset
      class="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
      data-testid="tax-profile-disability"
    >
      <legend class={ui.fieldLabel}>{t.t("settings.taxProfile.disability.title")}</legend>
      <div data-slot="form-grid" class={ui.formGridAuto}>
        <SelectField
          id={idOf(`years.${v.state.year}.disability`)}
          label={t.t("settings.taxProfile.disability.label")}
          value={year.disability}
          hint={t.t("settings.taxProfile.disability.hint")}
          disabled={v.disabled}
          options={Arr.map(TaxDisability.literals, (disability) => ({
            value: disability,
            label: t.t(`settings.taxProfile.disability.${disability}`),
          }))}
          onChange={(value) => {
            const disability = decode(value);
            return disability._tag === "Some"
              ? act(TaxProfileMessage.ChangedDisability({ disability: disability.value }))
              : undefined;
          }}
        />
      </div>
    </fieldset>
  );
};

const viewMonths = (v: View, year: YearDraft): Markup => {
  const draft = v.state.draft;
  return (
    <div data-slot="form-grid" class={ui.formGridAuto}>
      {yearInput(v, year, "activityMonths", "activityMonths")}
      {draft.hasSpouse && yearInput(v, year, "spouseMonths", "spouseMonths")}
      {draft.hasSpouse && yearInput(v, year, "spouseZtppMonths", "spouseZtppMonths")}
      {year.disability !== "none" && yearInput(v, year, "disabilityMonths", "disabilityMonths")}
      {yearInput(v, year, "ztppMonths", "ztppMonths")}
      {childYears(v, year)}
    </div>
  );
};

const viewDeductions = (v: View, year: YearDraft): Markup => {
  const { t, act } = v;
  const deduction = (field: (typeof DEDUCTION_FIELDS)[number], hint?: string) =>
    yearInput(v, year, field, `deductions.${field}`, hint);
  return (
    <fieldset
      class="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
      data-testid="tax-profile-deductions"
    >
      <legend class={ui.fieldLabel}>{t.t("settings.taxProfile.deductions.legend")}</legend>
      <div data-slot="form-grid" class={ui.formGridAuto}>
        {deduction("giftsCzk", t.t("settings.taxProfile.deductions.giftsHint"))}
        {deduction("mortgageInterestCzk", t.t("settings.taxProfile.deductions.mortgageHint"))}
        {deduction("mortgageMonths")}
      </div>
      <Checkbox
        id={idOf(`years.${v.state.year}.deductions.mortgagePre2021`)}
        label={t.t("settings.taxProfile.deductions.mortgagePre2021")}
        checked={year.mortgagePre2021}
        disabled={v.disabled}
        onToggle={(value) => act(TaxProfileMessage.ToggledMortgagePre2021({ value }))}
      />
      <p class={cnSmall}>{t.t("settings.taxProfile.deductions.savingsHint")}</p>
      <div data-slot="form-grid" class={ui.formGridAuto}>
        {deduction("pensionCzk")}
        {deduction("lifeInsuranceCzk")}
        {deduction("dipCzk")}
        {deduction("longTermCareCzk")}
      </div>
    </fieldset>
  );
};

const viewAdvances = (v: View, year: YearDraft): Markup => (
  <fieldset class="m-0 flex min-w-0 flex-col gap-3 border-0 p-0" data-testid="tax-profile-advances">
    <legend class={ui.fieldLabel}>{v.t.t("settings.taxProfile.advances.legend")}</legend>
    <div data-slot="form-grid" class={ui.formGridAuto}>
      {Arr.map(ADVANCE_FIELDS, (field) => yearInput(v, year, field, `advances.${field}`))}
    </div>
  </fieldset>
);

const viewYear = (v: View, today: string): Markup => {
  const { t, act, state } = v;
  const year = yearDraft(state);
  return (
    <Card data-testid="tax-profile-year">
      <CardTitle title={t.t("settings.taxProfile.year.title")} />
      <p class={ui.muted}>{t.t("settings.taxProfile.year.intro")}</p>
      <div data-slot="form-grid" class={ui.formGridAuto}>
        <SelectField
          id={idOf("year")}
          label={t.t("settings.taxProfile.year.label")}
          value={state.year}
          options={Arr.map(yearsOf(state.draft, today), (key) => ({ value: key, label: key }))}
          onChange={(value) => act(TaxProfileMessage.SelectedYear({ year: value }))}
        />
      </div>
      {viewDisability(v, year)}
      {viewMonths(v, year)}
      {viewDeductions(v, year)}
      {viewAdvances(v, year)}
    </Card>
  );
};

// --- Section ------------------------------------------------------------------------------------

const statusBanners = (v: View): ReadonlyArray<Markup> => {
  const { t, state } = v;
  const failure = state.failure;
  return [
    ...(state.saved ? [<Banner text={t.t("settings.taxProfile.saved")} />] : []),
    ...(state.showErrors && v.hints.size > 0
      ? [<Banner tone="error" text={t.t("settings.taxProfile.fixErrors")} />]
      : []),
    ...(failure === null
      ? []
      : [
          <Banner
            tone="error"
            text={textOf(t, failure.text)}
            action={
              failure.staleRevision ? (
                <Button
                  label={t.t("common.action.reload")}
                  onClick={v.act(TaxProfileMessage.Reload())}
                />
              ) : undefined
            }
          />,
        ]),
  ];
};

const header = (v: View, body: ReadonlyArray<Markup>): Markup => (
  <Card data-testid="tax-profile-panel">
    <p class={ui.muted}>{v.t.t("settings.taxProfile.intro")}</p>
    {body}
  </Card>
);

const stickyHeader = (v: View, ctx: PageContext, editable: boolean): Markup => (
  <div class={ui.stickyFormHeader}>
    <CardTitle
      title={v.t.t("settings.taxProfile.title")}
      actions={[
        <Badge label={v.t.t("settings.taxProfile.optional")} tone="outline" />,
        ...(editable
          ? [
              <AutosaveStatus
                locale={ctx.locale}
                state={v.state.autosave}
                onRetry={v.act(TaxProfileMessage.Save())}
                onReload={v.act(TaxProfileMessage.Reload())}
              />,
            ]
          : []),
      ]}
    />
  </div>
);

const viewLoaded = (v: View, ctx: PageContext): ReadonlyArray<Markup> => [
  header(v, statusBanners(v)),
  viewTaxpayer(v),
  viewFamily(v),
  viewYear(v, ctx.today),
];

const viewWithoutData = (v: View): Markup => {
  const remote = v.state.remote;
  if (remote._tag === "Failed") {
    return header(v, [
      <Banner
        tone="error"
        text={textOf(v.t, remote.failure.text)}
        action={
          <Button
            label={v.t.t("common.action.retry")}
            onClick={v.act(TaxProfileMessage.Reload())}
          />
        }
      />,
    ]);
  }
  return header(v, [<SkeletonFieldGrid fields={8} gridClass={ui.formGridAuto} />]);
};

export const viewTaxProfile: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const state = model.taxProfile;
  const editable = canEditSettings(ctx);
  const failure = state.failure;
  const v: View = {
    t,
    state,
    act: (message) => send(Message.TaxProfile({ message })),
    disabled: !editable,
    hints: new Map(Arr.map(hintsOf(state.draft, ctx.today), ({ path, hint }) => [path, hint])),
    issues: new Map(
      Arr.map(failure?.issues ?? [], (issue) => [issue.path, textOf(t, issue.text)] as const),
    ),
  };
  const canManage = canManageWorkspaceSettings(ctx);
  let content: ReadonlyArray<Markup>;
  if (!canManage) {
    content = [header(v, [<p>{t.t("settings.taxProfile.managersOnly")}</p>])];
  } else if (Remote.dataOf(state.remote) === undefined || isInitialRead(state.remote)) {
    content = [viewWithoutData(v)];
  } else {
    content = viewLoaded(v, ctx);
  }
  return (
    <div
      class={ui.stack}
      use={(el) => (editable ? el.on("focusout", v.act(TaxProfileMessage.Blurred())) : el)}
    >
      {stickyHeader(v, ctx, canManage && editable)}
      {content}
    </div>
  );
});
