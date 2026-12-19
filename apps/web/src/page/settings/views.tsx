/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * View renderers for Workspace Settings (Screens 18–21) and Mobile More hub.
 * Split from settings.ts for readability; pure Effect UI views only.
 */
import type { ApiKeyView, BrandingView, ConnectedAppView } from "@kvitbit/api-contract";
import {
  type InvitationView,
  ISO_CURRENCY_OPTIONS,
  isIsoCurrencyCode,
  type MemberView,
  type NumberingSeriesView,
} from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n, Theme, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";

import { AutosaveStatus } from "../../app/autosave-view";
import { CachedReadNotice } from "../../app/cached-read-notice";
import { textOf, translator } from "../../app/i18n";
import { localeOptions } from "../../app/locales";
import type { PageContext } from "../../app/page";
import { type PendingEdit, pendingLabels } from "../../app/pending";
import * as Remote from "../../app/remote";
import { defaultReportRoute, href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  ActionButton,
  Badge,
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  Page,
  PageHeader,
  PendingBadge,
  Select,
  SelectField,
  Separator,
  Skeleton,
  SkeletonTable,
  Table,
  Tabs,
  TextArea,
  TextField,
} from "../../ui/kit";
import { SkeletonButton, SkeletonField, SkeletonFieldGrid } from "../../ui/skeletons";
import { bannerVariants, buttonVariants, cn, ui } from "../../ui/styles";
import { canOpenImport } from "../import/access";
import { viewImport } from "../import/view";
import { viewAddressBooks } from "./address-books-view";
import { effectiveBankMailFeeds, findFeedForAccount } from "./bank-mail-feed";
import { viewBankMailFeedCell, viewBankMailFeedPanel } from "./bank-mail-feed-view";
import { sCopy } from "./copy";
import { EmailTextsEditor } from "./email-texts-view";
import {
  type BankAccount,
  DOCUMENT_KINDS,
  PAYMENT_METHODS,
  previewNumberingPattern,
  TAX_REGIMES,
  type WorkspaceDetail,
} from "./models";
import { BrandingMiniPreview, ScopeMatrixEditor, ScopeSummaryBadges } from "./preview";
import { blockedNotice } from "./save-guard";
import {
  type BrandingImageKind,
  type BrandingImageSlot,
  canEditSettings,
  isAwaitingRevision,
  isInitialRead,
  Message,
  type Model,
  SETTINGS_SECTIONS,
  type SettingsSection,
  scopePickerFromModel,
  settingsReads,
} from "./state";
import { viewTaxProfile } from "./tax-profile-view";
import { viewNotificationsSection } from "./workspace-notifications-view";

const visibleSettingsSections = (ctx: PageContext) =>
  canOpenImport(ctx)
    ? SETTINGS_SECTIONS
    : Arr.filter(SETTINGS_SECTIONS, (section) => section !== "importData");

const sectionLabel = (t: I18n.Translator, s: SettingsSection): string => t.t(`settings.nav.${s}`);

// --- Mobile More Hub ----------------------------------------------------------------------------

const viewMoreHub = (ctx: PageContext): Markup => {
  const t = translator(ctx.locale);
  const ws = ctx.workspace?.slug;
  if (ws === undefined)
    return (
      <Page>
        <PageHeader title={sCopy(ctx.locale, "more.title")} />
      </Page>
    );

  const workspaceLinks: ReadonlyArray<{ readonly label: string; readonly to: string }> = [
    { label: t.t("shell.nav.bankMovements"), to: href({ _tag: "BankMovements", ws, query: {} }) },
    { label: t.t("shell.nav.contacts"), to: href({ _tag: "Contacts", ws, query: {} }) },
    { label: t.t("shell.nav.templates"), to: href({ _tag: "Templates", ws }) },
    { label: t.t("shell.nav.priceList"), to: href({ _tag: "PriceList", ws }) },
    { label: t.t("shell.nav.reports"), to: href(defaultReportRoute(ws, 2026)) },
  ];

  return (
    <Page>
      <PageHeader
        title={sCopy(ctx.locale, "more.title")}
        {...(ctx.workspace === null ? {} : { subtitle: ctx.workspace.name })}
      />
      <Card>
        <CardTitle title={sCopy(ctx.locale, "more.workspace")} />
        <div class="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
          {Arr.map(workspaceLinks, (item) => (
            <a
              class="flex items-center justify-between rounded-panel border border-outline-variant bg-surface-container-lowest px-3.5 py-3 no-underline hover:bg-surface-container-low"
              href={item.to}
            >
              <span>{item.label}</span>
              <span>→</span>
            </a>
          ))}
        </div>
      </Card>
      <Card>
        <CardTitle title={sCopy(ctx.locale, "more.settings")} />
        <div class="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
          {Arr.map(visibleSettingsSections(ctx), (section) => (
            <a
              class="flex items-center justify-between rounded-panel border border-outline-variant bg-surface-container-lowest px-3.5 py-3 no-underline hover:bg-surface-container-low"
              href={href({ _tag: "Settings", ws, section })}
            >
              <span>{sectionLabel(t, section)}</span>
              <span>→</span>
            </a>
          ))}
        </div>
      </Card>
      <Card>
        <CardTitle title={sCopy(ctx.locale, "more.account")} />
        <div class="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
          {Arr.map(["profile", "appearance", "security", "sessions", "danger"] as const, (tab) => (
            <a
              class="flex items-center justify-between rounded-panel border border-outline-variant bg-surface-container-lowest px-3.5 py-3 no-underline hover:bg-surface-container-low"
              href={href({ _tag: "Account", tab })}
            >
              <span>{sCopy(ctx.locale, `account.nav.${tab}`)}</span>
              <span>→</span>
            </a>
          ))}
        </div>
      </Card>
    </Page>
  );
};

// --- Section 1: Issuing Entity ------------------------------------------------------------------

const viewIssuingEntity = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const f = model.entityForm;

  if (isInitialRead(model.workspace)) {
    return (
      <Card>
        <CardTitle
          title={t.t("settings.issuingEntity.title")}
          actions={editable ? [<SkeletonButton width="8rem" />] : []}
        />
        <p class={ui.muted}>{t.t("settings.issuingEntity.intro")}</p>
        <div
          class="flex flex-wrap items-end gap-2.5 [&>[data-slot=field]]:flex-[1_1_200px]"
          aria-busy={String(true)}
        >
          <SkeletonField labelWidth="25%" />
          <SkeletonButton width="9rem" />
        </div>
        <SkeletonFieldGrid fields={9} gridClass={ui.formGridAuto} />
      </Card>
    );
  }

  const pasteAddress = (field: Format.AddressField) => (text: string) => {
    if (!editable) return;
    const next = Format.applyAddressPaste(
      { street: f.street, city: f.city, postalCode: f.postalCode, country: f.country },
      field,
      text,
      { defaultCountry: "CZ" },
    );
    return next === undefined ? undefined : send(Message.PastedEntityAddress(next));
  };

  return (
    <Card>
      <div
        class={ui.stack}
        use={(el) => el.on("focusout", send(Message.BlurredSettingsForm({ form: "entityForm" })))}
      >
        <CardTitle
          title={t.t("settings.issuingEntity.title")}
          actions={[
            ...(editable
              ? [
                  <AutosaveStatus
                    locale={ctx.locale}
                    state={f.autosave}
                    onRetry={send(Message.ClickedRetrySettingsAutosave({ form: "entityForm" }))}
                    onReload={send(Message.ClickedReloadSettingsAutosave({ form: "entityForm" }))}
                  />,
                ]
              : []),
          ]}
        />
        <p class={ui.muted}>{t.t("settings.issuingEntity.intro")}</p>
        <TextField
          id="kb-entity-ico"
          label={t.t("common.field.ico")}
          placeholder={sCopy(ctx.locale, "entity.aresPlaceholder")}
          value={f.ico}
          mono={true}
          disabled={!editable}
          onInput={(value) => send(Message.ChangedEntityField({ field: "ico", value }))}
          action={
            <Button
              label={t.t("settings.issuingEntity.refreshAres")}
              disabled={!editable || Str.trim(f.ico) === ""}
              busy={f.lookingUpAres}
              onClick={send(Message.ClickedAresLookup())}
            />
          }
        />
        <div data-slot="form-grid" class={ui.formGridAuto}>
          <TextField
            id="kb-entity-name"
            label={t.t("common.field.name")}
            value={f.name}
            required={true}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "name", value }))}
          />
          <TextField
            id="kb-entity-dic"
            label={t.t("common.field.dic")}
            value={f.dic}
            mono={true}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "dic", value }))}
          />
          <TextField
            id="kb-entity-legal-form"
            label={sCopy(ctx.locale, "entity.legalForm")}
            value={f.legalForm}
            hint={Format.legalFormHint(f.legalForm, ctx.locale)}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "legalForm", value }))}
          />
          <TextField
            id="kb-entity-slug"
            label={sCopy(ctx.locale, "entity.slug")}
            value={f.slug}
            mono={true}
            disabled={true}
            onInput={(value) => send(Message.ChangedEntityField({ field: "slug", value }))}
          />
        </div>
        <TextField
          id="kb-entity-register"
          label={t.t("settings.issuingEntity.registerEntry")}
          hint={t.t("settings.issuingEntity.registerEntryHint")}
          value={f.registerEntry}
          disabled={!editable}
          onInput={(value) => send(Message.ChangedEntityField({ field: "registerEntry", value }))}
        />
        <div data-slot="form-grid" class={ui.formGridAuto}>
          <TextField
            id="kb-entity-street"
            label={t.t("common.field.street")}
            value={f.street}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "street", value }))}
            onPaste={pasteAddress("street")}
          />
          <TextField
            id="kb-entity-city"
            label={t.t("common.field.city")}
            value={f.city}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "city", value }))}
            onPaste={pasteAddress("city")}
          />
          <TextField
            id="kb-entity-postal"
            label={t.t("common.field.postalCode")}
            value={f.postalCode}
            mono={true}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "postalCode", value }))}
            onPaste={pasteAddress("postalCode")}
          />
          <TextField
            id="kb-entity-country"
            label={t.t("common.field.country")}
            value={f.country}
            mono={true}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "country", value }))}
            onPaste={pasteAddress("country")}
          />
          <TextField
            id="kb-entity-email"
            label={t.t("common.field.email")}
            type="email"
            value={f.email}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "email", value }))}
          />
          <TextField
            id="kb-entity-phone"
            label={t.t("common.field.phone")}
            value={f.phone}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "phone", value }))}
          />
          <TextField
            id="kb-entity-web"
            label={t.t("common.field.website")}
            value={f.web}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedEntityField({ field: "web", value }))}
          />
        </div>
      </div>
    </Card>
  );
};

// --- Section 2: Tax Regime ----------------------------------------------------------------------

const viewTaxRegime = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const ws = Remote.dataOf(model.workspace);
  const currentRegime = ws?.taxRegime ?? ctx.workspace?.taxRegime ?? "vat_payer";
  // A creation-day reversal can repeat both the date and regime of the initial period.
  const history = Arr.map(ws?.taxRegimeHistory ?? [], (period, position) => ({
    ...period,
    position,
  }));
  const regimeOptions = Arr.map(
    TAX_REGIMES,
    (r) =>
      ({
        value: r,
        label: t.translate(I18n.enumText({ name: "taxRegime", value: r })),
      }) as const,
  );

  if (isInitialRead(model.workspace)) {
    return (
      <div class={ui.stack}>
        <Card>
          <CardTitle title={t.t("settings.taxRegime.title")} />
          <SkeletonFieldGrid fields={2} gridClass={ui.formGridAuto} />
        </Card>
      </div>
    );
  }

  return (
    <div
      class={ui.stack}
      use={(el) => el.on("focusout", send(Message.BlurredSettingsForm({ form: "taxForm" })))}
    >
      <Card>
        <CardTitle
          title={t.t("settings.taxRegime.title")}
          actions={[
            ...(editable
              ? [
                  <AutosaveStatus
                    state={model.taxForm.autosave}
                    locale={ctx.locale}
                    onRetry={send(Message.ClickedRetrySettingsAutosave({ form: "taxForm" }))}
                    onReload={send(Message.ClickedReloadSettingsAutosave({ form: "taxForm" }))}
                  />,
                ]
              : []),
            <Badge
              label={t.translate(I18n.enumText({ name: "taxRegime", value: currentRegime }))}
              tone="proforma"
            />,
          ]}
        />
        <div class="flex flex-col gap-1">
          <p class={ui.muted}>
            {t.translate(I18n.enumText({ name: "taxRegimeHint", value: currentRegime }))}
          </p>
          <p class={cn(ui.small, ui.muted)}>{t.t("settings.taxRegime.keepsOld")}</p>
        </div>
        {editable && [
          <div data-slot="form-grid" class={ui.formGridAuto}>
            <SelectField
              id="kb-tax-regime-select"
              label={sCopy(ctx.locale, "tax.regime")}
              value={model.taxForm.nextRegime}
              disabled={isAwaitingRevision(model, "workspace")}
              options={regimeOptions}
              onChange={(value) =>
                Option.map(
                  Arr.findFirst(TAX_REGIMES, (option) => option === value),
                  (regime) => send(Message.ChangedTaxRegime({ regime })),
                ).pipe(Option.getOrUndefined)
              }
            />
            <TextField
              id="kb-tax-effective"
              label={t.t("settings.taxRegime.effectiveFrom")}
              type="date"
              mono={true}
              disabled={isAwaitingRevision(model, "workspace")}
              value={model.taxForm.effectiveFrom}
              onInput={(value) => send(Message.ChangedTaxEffectiveFrom({ value }))}
            />
          </div>,
        ]}
      </Card>
      <Card>
        <CardTitle title={sCopy(ctx.locale, "tax.history")} />
        {history.length === 0
          ? [<EmptyState title={sCopy(ctx.locale, "tax.noHistory")} />]
          : [
              <Table<(typeof history)[number]>
                caption={sCopy(ctx.locale, "tax.history")}
                rows={history}
                rowKey={(row) => `${row.effectiveFrom}-${row.position}`}
                columns={[
                  {
                    header: sCopy(ctx.locale, "tax.effective"),
                    cell: (row) => (
                      <span class={ui.num}>
                        {Format.formatDate({ locale: ctx.locale, date: row.effectiveFrom })}
                      </span>
                    ),
                  },
                  {
                    header: sCopy(ctx.locale, "tax.regime"),
                    cell: (row) =>
                      t.translate(I18n.enumText({ name: "taxRegime", value: row.regime })),
                  },
                ]}
              />,
            ]}
      </Card>
    </div>
  );
};

// --- Section 3: Bank Accounts -------------------------------------------------------------------

const viewBankAccountTable = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  rows: ReadonlyArray<BankAccount>,
): Markup => {
  const feeds = effectiveBankMailFeeds(model);
  const selectedFeedId = model.bankMailFeedPanel.selectedAccountId;
  return (
    <Table<BankAccount>
      caption={t.t("settings.bankAccounts.title")}
      rows={rows}
      rowKey={(b) => b.id}
      columns={[
        {
          header: t.t("settings.bankAccounts.label"),
          cell: (b) => b.name ?? "—",
        },
        {
          header: t.t("common.field.iban"),
          cell: (b) => {
            const formattedIban = Format.formatIban(b.iban);
            const primary = Format.formatBankAccount(b) ?? formattedIban;
            return (
              <div class={ui.stack}>
                <span class={ui.mono}>{primary}</span>
                {primary !== formattedIban && (
                  <span class={cn(ui.small, ui.muted, ui.mono)}>{formattedIban}</span>
                )}
              </div>
            );
          },
        },
        {
          header: t.t("common.field.bic"),
          cell: (b) => <span class={ui.mono}>{b.bic ?? "—"}</span>,
        },
        {
          header: t.t("common.field.currency"),
          cell: (b) => (
            <div class={ui.row}>
              <Badge label={b.currency} tone={"outline"} />
              {b.isDefault && (
                <Badge
                  label={t.t("settings.bankAccounts.default", { currency: b.currency })}
                  tone={"paid"}
                />
              )}
            </div>
          ),
        },
        ...(editable
          ? [
              {
                header: t.t("settings.bankMailFeed.title"),
                cell: (b: BankAccount) => viewBankMailFeedCell({ account: b, feeds, ctx }),
              },
            ]
          : []),
        {
          header: "",
          align: "end",
          cell: (b) => {
            if (!editable) return "";
            const feed = findFeedForAccount(feeds, b.id);
            const active = feed?.enabled === true;
            const selected = selectedFeedId === b.id;
            return (
              <div class={ui.row}>
                <Button
                  label={
                    active
                      ? t.t("settings.bankMailFeed.title")
                      : sCopy(ctx.locale, "mailFeed.setup")
                  }
                  icon={<Icon name="mail" size={14} />}
                  small={true}
                  variant={selected ? "primary" : "secondary"}
                  testId={`bank-account-mail-feed-${b.id}`}
                  onClick={send(Message.SelectedBankMailFeed({ bankAccountId: b.id }))}
                />
                {!b.isDefault && (
                  <Button
                    label={t.t("settings.bankAccounts.makeDefault", {
                      currency: b.currency,
                    })}
                    small={true}
                    variant={"ghost"}
                    testId={`bank-account-make-default-${b.id}`}
                    onClick={send(Message.ClickedMakeBankDefault({ id: b.id }))}
                  />
                )}
                <Button
                  data-row-primary="true"
                  label={t.t("common.action.edit")}
                  small={true}
                  variant={"ghost"}
                  testId={`bank-account-edit-${b.id}`}
                  onClick={send(Message.ClickedEditBank({ id: b.id }))}
                />
                <Button
                  label={t.t("common.action.remove")}
                  small={true}
                  variant={"danger"}
                  testId={`bank-account-remove-${b.id}`}
                  onClick={send(Message.ClickedAskRemoveBank({ id: b.id }))}
                />
              </div>
            );
          },
        },
      ]}
    />
  );
};

const viewBankAccountListBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  rows: ReadonlyArray<BankAccount>,
): ReadonlyArray<Markup> => {
  if (isInitialRead(model.bankAccounts)) {
    return [
      <SkeletonTable
        headers={[
          t.t("settings.bankAccounts.label"),
          t.t("common.field.iban"),
          t.t("common.field.bic"),
          t.t("common.field.currency"),
          ...(editable ? [t.t("settings.bankMailFeed.title")] : []),
          { label: "", align: "end" },
        ]}
        rows={2}
      />,
    ];
  }
  if (rows.length === 0) {
    return model.bankAccounts._tag === "Failed"
      ? []
      : [<EmptyState title={t.t("settings.bankAccounts.empty")} />];
  }
  return [viewBankAccountTable(model, ctx, send, t, editable, rows)];
};

const viewBankAccountList = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  rows: ReadonlyArray<BankAccount>,
): Markup => (
  <Card>
    <CardTitle title={t.t("settings.bankAccounts.title")} />
    {viewBankAccountListBody(model, ctx, send, t, editable, rows)}
  </Card>
);

const viewBankAccountForm = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  f: Model["bankForm"],
): ReadonlyArray<Markup> =>
  editable
    ? [
        <div
          use={(el) => el.on("focusout", send(Message.BlurredSettingsForm({ form: "bankForm" })))}
        >
          <Card>
            <CardTitle
              title={sCopy(ctx.locale, f.editingId === null ? "bank.new" : "bank.edit")}
              actions={
                f.editingId !== null
                  ? [
                      <AutosaveStatus
                        state={f.autosave}
                        locale={ctx.locale}
                        onRetry={send(Message.ClickedRetrySettingsAutosave({ form: "bankForm" }))}
                        onReload={send(Message.ClickedReloadSettingsAutosave({ form: "bankForm" }))}
                      />,
                      <Button
                        label={t.t("settings.bankAccounts.add")}
                        small={true}
                        variant={"ghost"}
                        onClick={send(Message.ClickedNewBank())}
                      />,
                    ]
                  : []
              }
            />
            <div data-slot={"form-grid"} class={ui.formGridAuto}>
              <TextField
                id={"kb-bank-name"}
                label={t.t("settings.bankAccounts.label")}
                value={f.name}
                onInput={(value) => send(Message.ChangedBankField({ field: "name", value }))}
              />
              <TextField
                id={"kb-bank-iban"}
                label={t.t("common.field.iban")}
                placeholder={sCopy(ctx.locale, "bank.ibanPlaceholder")}
                value={f.iban}
                mono={true}
                required={true}
                onInput={(value) => send(Message.ChangedBankField({ field: "iban", value }))}
              />
              <TextField
                id={"kb-bank-bic"}
                label={t.t("common.field.bic")}
                placeholder={sCopy(ctx.locale, "bank.bicPlaceholder")}
                value={f.bic}
                mono={true}
                onInput={(value) => send(Message.ChangedBankField({ field: "bic", value }))}
              />
              <SelectField
                id={"kb-bank-currency"}
                label={sCopy(ctx.locale, "bank.currency")}
                value={f.currency}
                options={ISO_CURRENCY_OPTIONS}
                searchable={true}
                searchPlaceholder={t.t("common.action.search")}
                emptyText={t.t("common.state.noMatches")}
                onChange={(value) =>
                  isIsoCurrencyCode(value)
                    ? send(Message.ChangedBankCurrency({ currency: value }))
                    : undefined
                }
              />
            </div>
            <Checkbox
              id={"kb-bank-default"}
              label={sCopy(ctx.locale, "bank.defaultFor", { currency: f.currency })}
              checked={f.isDefault}
              onToggle={(checked) => send(Message.ToggledBankDefault({ checked }))}
            />
            {f.editingId === null && (
              <CardActions>
                <Button
                  label={t.t("settings.bankAccounts.add")}
                  variant={"primary"}
                  busy={f.saving}
                  onClick={send(Message.ClickedSaveBank())}
                />
              </CardActions>
            )}
          </Card>
        </div>,
      ]
    : [];

const viewBankAccountRemoval = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  f: Model["bankForm"],
  removing: BankAccount | undefined,
  rows: ReadonlyArray<BankAccount>,
): ReadonlyArray<Markup> =>
  removing !== undefined
    ? [
        <Dialog
          id={"kb-remove-bank-dialog"}
          title={t.t("settings.bankAccounts.removeTitle")}
          alert={true}
          body={[
            <p>
              {sCopy(ctx.locale, "bank.removeConfirm", {
                label: removing.name ?? removing.iban,
              })}
            </p>,
            <SelectField
              id={"kb-bank-replacement"}
              label={t.t("settings.bankAccounts.replacement")}
              value={f.replacementId}
              options={[
                { value: "", label: sCopy(ctx.locale, "bank.removeNoReplacement") },
                ...Arr.map(
                  Arr.filter(rows, (b) => b.id !== removing.id && b.currency === removing.currency),
                  (b) => ({ value: b.id, label: `${b.name ?? b.iban} (${b.currency})` }),
                ),
              ]}
              onChange={(value) => send(Message.ChangedBankReplacement({ value }))}
            />,
          ]}
          actions={[
            <Button
              label={t.t("common.action.cancel")}
              onClick={send(Message.ClickedCancelRemoveBank())}
            />,
            <Button
              label={t.t("common.action.remove")}
              variant={"danger"}
              onClick={send(Message.ClickedConfirmRemoveBank())}
            />,
          ]}
          onClose={send(Message.ClickedCancelRemoveBank())}
        />,
      ]
    : [];

const viewBankAccounts = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const rows = Remote.dataOf(model.bankAccounts) ?? [];
  const f = model.bankForm;
  const removing =
    f.removingId === null
      ? undefined
      : Option.getOrUndefined(Arr.findFirst(rows, (b) => b.id === f.removingId));

  const feedPanel = viewBankMailFeedPanel({ model, ctx, send, editable, accounts: rows });

  return (
    <div class={ui.stack}>
      {viewBankAccountList(model, ctx, send, t, editable, rows)}
      {feedPanel}
      {viewBankAccountForm(ctx, send, t, editable, f)}
      {viewBankAccountRemoval(ctx, send, t, f, removing, rows)}
    </div>
  );
};

// Workspace settings and branding edits have no record id, so they are matched by kind. Defaults
// and Reminders both send workspace.updateSettings, so a queued edit badges both sections.
const pendingBadge = (
  ctx: PageContext,
  pending: ReadonlyArray<PendingEdit>,
  kind: PendingEdit["kind"],
): ReadonlyArray<Markup> => {
  const badge = PendingBadge({
    edits: Arr.filter(pending, (edit) => edit.kind === kind),
    ...pendingLabels(ctx.locale),
  });
  return badge === null ? [] : [badge];
};

// Save stays enabled: the save re-reads the outbox, so an edit that drained meanwhile never
// leaves the section stuck on a stale pending list.
const saveBlockedNote = (
  ctx: PageContext,
  pending: ReadonlyArray<PendingEdit>,
  kind: PendingEdit["kind"],
): ReadonlyArray<Markup> => {
  const notice = blockedNotice(pending, kind);
  return notice === undefined
    ? []
    : [
        <p class={cn(ui.small, ui.muted)} data-save-blocked={kind}>
          {sCopy(ctx.locale, notice)}
        </p>,
      ];
};

// --- Section 4: Branding & PDF Preview ----------------------------------------------------------

const viewBrandingTemplate = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  f: Model["brandingForm"],
  _saveDisabled: boolean,
  pending: ReadonlyArray<PendingEdit>,
): Markup => (
  <Card>
    <div
      class={ui.stack}
      use={(el) => el.on("focusout", send(Message.BlurredSettingsForm({ form: "brandingForm" })))}
    >
      <CardTitle
        title={sCopy(ctx.locale, "branding.templateSection")}
        actions={[
          ...pendingBadge(ctx, pending, "branding.updateBranding"),
          ...(editable
            ? [
                <AutosaveStatus
                  locale={ctx.locale}
                  state={f.autosave}
                  onRetry={send(Message.ClickedRetrySettingsAutosave({ form: "brandingForm" }))}
                  onReload={send(Message.ClickedReloadSettingsAutosave({ form: "brandingForm" }))}
                />,
              ]
            : []),
        ]}
      />
      {saveBlockedNote(ctx, pending, "branding.updateBranding")}
      <div class={"grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3"}>
        {Arr.map(["classic", "modern_minimal"] as const, (tpl) => (
          <ActionButton
            look="choiceCard"
            layout="column"
            selected={f.pdfTemplate === tpl}
            aria-pressed={String(f.pdfTemplate === tpl)}
            data-template-option={tpl}
            onClick={editable ? send(Message.SelectedPdfTemplate({ template: tpl })) : undefined}
            disabled={!editable}
          >
            <strong>{t.translate(I18n.enumText({ name: "pdfTemplate", value: tpl }))}</strong>
            <span class={cn(ui.small, ui.muted)}>
              {sCopy(
                ctx.locale,
                tpl === "classic" ? "branding.classicDesc" : "branding.modernDesc",
              )}
            </span>
          </ActionButton>
        ))}
      </div>
      <div data-slot={"form-grid"} class={ui.formGridAuto}>
        <TextField
          id={"kb-branding-accent"}
          label={t.t("settings.branding.accent")}
          value={f.accentColor}
          mono={true}
          disabled={!editable}
          onInput={(value) => send(Message.ChangedAccentColor({ value }))}
        />
        <SelectField
          id={"kb-branding-theme"}
          label={t.t("settings.branding.workspaceTheme")}
          hint={t.t("settings.branding.workspaceThemeHint")}
          value={f.themeChoice}
          disabled={!editable}
          options={[
            { value: "", label: sCopy(ctx.locale, "branding.themeNone") },
            ...Arr.map(Theme.PRESET_IDS, (id) => ({
              value: id,
              label: t.translate(Theme.presetNameText(id)),
            })),
            { value: "seed", label: sCopy(ctx.locale, "branding.themeCustomSeed") },
          ]}
          onChange={(choice) => send(Message.SelectedWorkspaceTheme({ choice }))}
        />
      </div>
      {f.themeChoice === "seed" && (
        <TextField
          id={"kb-branding-seed"}
          label={sCopy(ctx.locale, "branding.themeCustomSeed")}
          value={f.themeSeed}
          mono={true}
          disabled={!editable}
          onInput={(value) => send(Message.ChangedWorkspaceThemeSeed({ value }))}
        />
      )}
      <TextArea
        id={"kb-branding-footer"}
        label={t.t("settings.branding.footer")}
        value={f.footerText}
        disabled={!editable}
        onInput={(value) => send(Message.ChangedFooterText({ value }))}
      />
    </div>
  </Card>
);

const IMAGE_FRAME =
  "flex h-16 w-28 flex-none items-center justify-center overflow-hidden rounded-control border border-outline-variant bg-surface";

const viewBrandingImageThumb = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  kind: BrandingImageKind,
  slot: BrandingImageSlot,
): Markup => {
  switch (slot._tag) {
    case "Loading":
      return <Skeleton width="7rem" height="4rem" radius="control" class="flex-none" />;
    case "Ready":
      return (
        <div class={IMAGE_FRAME}>
          {/* biome-ignore lint/performance/noImgElement: Stored branding images render as data URLs, not a Next.js asset. */}
          <img
            class="max-h-full max-w-full object-contain"
            src={slot.src}
            alt={t.t(`settings.branding.${kind}`)}
          />
        </div>
      );
    case "Failed":
      return (
        <div class={cn(IMAGE_FRAME, "flex-col gap-1 p-1 text-center")} role="alert">
          <span class={cn(ui.small, "text-error")}>
            {sCopy(ctx.locale, "branding.imageFailed")}
          </span>
          <Button
            label={t.t("common.action.retry")}
            small={true}
            onClick={send(Message.ClickedRetryBrandingImage({ kind }))}
          />
        </div>
      );
    case "Empty":
      return <div class={cn(IMAGE_FRAME, "border-dashed")} aria-hidden="true" />;
  }
};

const viewBrandingImages = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  brandingData: BrandingView | undefined,
  ws: WorkspaceDetail | undefined,
): Markup => (
  <Card>
    <CardTitle title={sCopy(ctx.locale, "branding.images")} />
    <p class={cn(ui.small, ui.muted)}>{t.t("settings.branding.uploadHint")}</p>
    {Arr.map(["logo", "stamp"] as const, (kind) => {
      const hasImg = (brandingData?.[kind] ?? ws?.branding[kind] ?? null) !== null;
      return (
        <div
          class={
            "flex flex-wrap items-center justify-between gap-3 rounded-panel border border-dashed border-outline-variant bg-surface-container-low p-3"
          }
        >
          <div class={ui.row}>
            {viewBrandingImageThumb(ctx, send, t, kind, model.brandingImages[kind])}
            <div class={ui.stack}>
              <strong>{t.t(`settings.branding.${kind}`)}</strong>
              <span class={cn(ui.small, ui.muted)}>
                {hasImg
                  ? sCopy(
                      ctx.locale,
                      kind === "logo" ? "branding.logoUploaded" : "branding.stampUploaded",
                    )
                  : sCopy(ctx.locale, "branding.noImage")}
              </span>
            </div>
          </div>
          <div class={ui.row}>
            {editable && (
              <label class={buttonVariants({ size: "small" })}>
                {t.t("common.action.upload")}
                <input
                  type="file"
                  data-testid={`branding-${kind}-file-input`}
                  use={(builder) => builder.attr("accept", "image/png,image/jpeg")}
                  class={"sr-only"}
                  onChange={({ files }) =>
                    files[0] === undefined
                      ? undefined
                      : send(Message.SelectedBrandingImage({ kind, file: files[0] }))
                  }
                />
              </label>
            )}
            {editable && hasImg && (
              <Button
                label={t.t("common.action.remove")}
                small={true}
                variant={"danger"}
                onClick={send(Message.ClickedRemoveBrandingImage({ kind }))}
              />
            )}
          </div>
        </div>
      );
    })}
  </Card>
);

const viewBrandingPreview = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  f: Model["brandingForm"],
  brandingData: BrandingView | undefined,
  ws: WorkspaceDetail | undefined,
): Markup => (
  <Card>
    <CardTitle
      title={t.t("settings.branding.pdfPreview")}
      actions={[
        <Select
          id="kb-branding-preview-language"
          label={sCopy(ctx.locale, "branding.previewLang")}
          value={f.previewLocale}
          options={localeOptions}
          compact={true}
          onChange={(v) =>
            I18n.isLocale(v) ? send(Message.SelectedPreviewLocale({ locale: v })) : undefined
          }
        />,
      ]}
    />
    <BrandingMiniPreview
      template={f.pdfTemplate}
      accentColor={Theme.isHex(Str.trim(f.accentColor)) ? Str.trim(f.accentColor) : "#111111"}
      companyName={model.entityForm.name || ws?.issuingEntity.name || ""}
      ico={model.entityForm.ico || ws?.issuingEntity.ico || ""}
      dic={model.entityForm.dic || ws?.issuingEntity.dic || ""}
      registerEntry={model.entityForm.registerEntry || ws?.issuingEntity.registerEntry || ""}
      footerText={f.footerText}
      hasLogo={(brandingData?.logo ?? ws?.branding.logo ?? null) !== null}
      hasStamp={(brandingData?.stamp ?? ws?.branding.stamp ?? null) !== null}
      previewLocale={f.previewLocale}
    />
    <CardActions>
      <Button
        label={sCopy(ctx.locale, "branding.previewPdf")}
        small={true}
        busy={f.previewingPdf}
        onClick={send(Message.ClickedPreviewPdf())}
      />
    </CardActions>
  </Card>
);

const viewBranding = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const f = model.brandingForm;
  const brandingData = Remote.dataOf(model.branding);
  const ws = Remote.dataOf(model.workspace);

  if (isInitialRead(model.branding)) {
    return (
      <Card>
        <CardTitle title={t.t("settings.branding.title")} />
        <SkeletonFieldGrid fields={4} gridClass={ui.formGridAuto} />
      </Card>
    );
  }

  return (
    <div
      class={
        "grid grid-cols-1 items-start gap-5 @split:grid-cols-[minmax(0,1fr)_minmax(300px,420px)]"
      }
    >
      <div class={ui.stack}>
        {viewBrandingTemplate(
          ctx,
          send,
          t,
          editable,
          f,
          isAwaitingRevision(model, "branding"),
          model.pending,
        )}
        {viewBrandingImages(model, ctx, send, t, editable, brandingData, ws)}
      </div>
      {viewBrandingPreview(model, ctx, send, t, f, brandingData, ws)}
    </div>
  );
};

// --- Section 5: Numbering Series ----------------------------------------------------------------

const viewNumberingList = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  rows: ReadonlyArray<NumberingSeriesView>,
): Markup => (
  <Card>
    <CardTitle title={t.t("settings.numbering.title")} />
    {isInitialRead(model.series)
      ? [
          <SkeletonTable
            headers={[
              sCopy(ctx.locale, "numbering.kind"),
              sCopy(ctx.locale, "numbering.name"),
              t.t("settings.numbering.pattern"),
              sCopy(ctx.locale, "numbering.nextCounter"),
              { label: "", align: "end" },
            ]}
            rows={4}
          />,
        ]
      : [
          <Table<NumberingSeriesView>
            caption={t.t("settings.numbering.title")}
            rows={rows}
            rowKey={(s) => s.id}
            columns={[
              {
                header: sCopy(ctx.locale, "numbering.kind"),
                cell: (s) => t.translate(I18n.enumText({ name: "documentKind", value: s.kind })),
              },
              {
                header: sCopy(ctx.locale, "numbering.name"),
                cell: (s) => (
                  <div class={ui.row}>
                    <span>{s.name}</span>
                    {s.isDefault && (
                      <Badge label={t.t("settings.numbering.default")} tone={"paid"} />
                    )}
                  </div>
                ),
              },
              {
                header: t.t("settings.numbering.pattern"),
                cell: (s) => <span class={ui.mono}>{s.pattern}</span>,
              },
              {
                header: sCopy(ctx.locale, "numbering.nextCounter"),
                cell: (s) => <span class={ui.mono}>{s.nextNumber}</span>,
              },
              {
                header: "",
                align: "end",
                cell: (s) =>
                  editable ? (
                    <div class={ui.row}>
                      {!s.isDefault && (
                        <Button
                          label={t.t("settings.numbering.makeDefault")}
                          small={true}
                          variant={"ghost"}
                          testId={`numbering-series-make-default-${s.id}`}
                          onClick={send(Message.ClickedMakeSeriesDefault({ id: s.id }))}
                        />
                      )}
                      <Button
                        data-row-primary="true"
                        label={t.t("common.action.edit")}
                        small={true}
                        variant={"ghost"}
                        testId={`numbering-series-edit-${s.id}`}
                        onClick={send(Message.ClickedEditSeries({ id: s.id }))}
                      />
                    </div>
                  ) : (
                    ""
                  ),
              },
            ]}
          />,
        ]}
  </Card>
);

const viewNumbering = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const rows = Remote.dataOf(model.series) ?? [];
  const f = model.numberingForm;
  const kindOptions = Arr.map(
    DOCUMENT_KINDS,
    (k) =>
      ({
        value: k,
        label: t.translate(I18n.enumText({ name: "documentKind", value: k })),
      }) as const,
  );
  const preview = previewNumberingPattern(f.pattern, Number.parseInt(f.nextNumber, 10) || 1);

  return (
    <div class={ui.stack}>
      {viewNumberingList(model, ctx, send, t, editable, rows)}
      {editable && (
        <div
          use={(el) =>
            el.on("focusout", send(Message.BlurredSettingsForm({ form: "numberingForm" })))
          }
        >
          <Card>
            <CardTitle
              title={sCopy(ctx.locale, f.editingId === null ? "numbering.new" : "numbering.edit")}
              actions={
                f.editingId !== null
                  ? [
                      <AutosaveStatus
                        state={f.autosave}
                        locale={ctx.locale}
                        onRetry={send(
                          Message.ClickedRetrySettingsAutosave({ form: "numberingForm" }),
                        )}
                        onReload={send(
                          Message.ClickedReloadSettingsAutosave({ form: "numberingForm" }),
                        )}
                      />,
                      <Button
                        label={t.t("settings.numbering.add")}
                        small={true}
                        variant={"ghost"}
                        onClick={send(Message.ClickedNewSeries())}
                      />,
                    ]
                  : []
              }
            />
            <div data-slot={"form-grid"} class={ui.formGridAuto}>
              <SelectField
                id={"kb-series-kind"}
                label={sCopy(ctx.locale, "numbering.kind")}
                value={f.kind}
                disabled={f.editingId !== null}
                options={kindOptions}
                onChange={(value) =>
                  Option.map(
                    Arr.findFirst(DOCUMENT_KINDS, (option) => option === value),
                    (kind) => send(Message.ChangedSeriesKind({ kind })),
                  ).pipe(Option.getOrUndefined)
                }
              />
              <TextField
                id={"kb-series-name"}
                label={sCopy(ctx.locale, "numbering.name")}
                value={f.name}
                required={true}
                onInput={(value) => send(Message.ChangedSeriesField({ field: "name", value }))}
              />
              <TextField
                id={"kb-series-pattern"}
                label={t.t("settings.numbering.pattern")}
                hint={t.t("settings.numbering.patternHint")}
                error={preview.tooLong ? sCopy(ctx.locale, "numbering.tooLong") : undefined}
                value={f.pattern}
                mono={true}
                required={true}
                onInput={(value) => send(Message.ChangedSeriesField({ field: "pattern", value }))}
              />
              <TextField
                id={"kb-series-next"}
                label={sCopy(ctx.locale, "numbering.nextCounter")}
                type={"number"}
                mono={true}
                value={f.nextNumber}
                onInput={(value) =>
                  send(Message.ChangedSeriesField({ field: "nextNumber", value }))
                }
              />
            </div>
            <div class={"flex flex-wrap items-center gap-1.5"}>
              {[
                <span class={cn(ui.small, ui.muted)}>
                  {`${sCopy(ctx.locale, "numbering.insertToken")}:`}
                </span>,
                ...Arr.map(
                  ["YYYY", "YY", "MM", "NNNN"] as const,
                  (token): Markup => (
                    <Button
                      label={token}
                      small={true}
                      variant={"ghost"}
                      onClick={send(Message.ClickedInsertToken({ token }))}
                    />
                  ),
                ),
              ]}
            </div>
            <div class={bannerVariants({ tone: "info" })}>
              <span class={ui.mono}>
                {preview.samples.length > 0
                  ? t.t("settings.numbering.nextNumbers", {
                      numbers: Arr.join(preview.samples, ", "),
                    })
                  : t.t("settings.numbering.patternHint")}
              </span>
            </div>
            <Checkbox
              id={"kb-series-default"}
              label={t.t("settings.numbering.makeDefault")}
              checked={f.isDefault}
              onToggle={(checked) => send(Message.ToggledSeriesDefault({ checked }))}
            />
            {f.editingId === null && (
              <CardActions>
                <Button
                  label={t.t("settings.numbering.add")}
                  variant={"primary"}
                  disabled={!preview.valid}
                  busy={f.saving}
                  onClick={send(Message.ClickedSaveSeries())}
                />
              </CardActions>
            )}
          </Card>
        </div>
      )}
    </div>
  );
};

// --- Section 6: Document Defaults ---------------------------------------------------------------

const viewDocumentDefaults = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const ready = model.workspace._tag === "Loaded";
  const f = model.defaultsForm;
  const methodOptions = Arr.map(
    PAYMENT_METHODS,
    (m) =>
      ({
        value: m,
        label: t.translate(I18n.enumText({ name: "paymentMethod", value: m })),
      }) as const,
  );

  return (
    <Card>
      <div
        class={ui.stack}
        use={(el) => el.on("focusout", send(Message.BlurredSettingsForm({ form: "defaultsForm" })))}
      >
        <div class={ui.stickyFormHeader}>
          <CardTitle
            title={t.t("settings.documentDefaults.title")}
            actions={[
              ...pendingBadge(ctx, model.pending, "workspace.updateSettings"),
              ...(editable
                ? [
                    <AutosaveStatus
                      locale={ctx.locale}
                      state={f.autosave}
                      onRetry={send(Message.ClickedRetrySettingsAutosave({ form: "defaultsForm" }))}
                      onReload={send(
                        Message.ClickedReloadSettingsAutosave({ form: "defaultsForm" }),
                      )}
                    />,
                  ]
                : []),
            ]}
          />
        </div>
        {saveBlockedNote(ctx, model.pending, "workspace.updateSettings")}
        <p class={ui.muted}>{t.t("settings.documentDefaults.intro")}</p>
        <div data-slot="form-grid" class={ui.formGridAuto}>
          <SelectField
            id="kb-defaults-currency"
            label={sCopy(ctx.locale, "defaults.currency")}
            value={f.currency}
            disabled={!editable}
            options={ISO_CURRENCY_OPTIONS}
            searchable={true}
            searchPlaceholder={t.t("common.action.search")}
            emptyText={t.t("common.state.noMatches")}
            onChange={(value) =>
              isIsoCurrencyCode(value)
                ? send(Message.ChangedDefaultCurrency({ currency: value }))
                : undefined
            }
          />
          <SelectField
            id="kb-defaults-language"
            label={t.t("settings.documentDefaults.language")}
            value={f.language}
            disabled={!editable}
            options={localeOptions}
            onChange={(value) =>
              I18n.isLocale(value)
                ? send(Message.ChangedDefaultLanguage({ language: value }))
                : undefined
            }
          />
          <TextField
            id="kb-defaults-due-days"
            label={t.t("settings.documentDefaults.dueDays")}
            type="number"
            mono={true}
            value={f.dueDays}
            disabled={!editable}
            onInput={(value) => send(Message.ChangedDefaultDueDays({ value }))}
          />
          <SelectField
            id="kb-defaults-payment-method"
            label={t.t("settings.documentDefaults.paymentMethod")}
            value={f.paymentMethod}
            disabled={!editable}
            options={methodOptions}
            onChange={(value) =>
              Option.map(
                Arr.findFirst(PAYMENT_METHODS, (option) => option === value),
                (method) => send(Message.ChangedDefaultPaymentMethod({ method })),
              ).pipe(Option.getOrUndefined)
            }
          />
          <SelectField
            id="kb-defaults-rounding"
            label={sCopy(ctx.locale, "defaults.rounding")}
            value={f.paymentRounding}
            disabled={!editable}
            options={[
              { value: "none", label: sCopy(ctx.locale, "defaults.roundingNone") },
              { value: "whole_unit", label: sCopy(ctx.locale, "defaults.roundingWhole") },
            ]}
            onChange={(value) =>
              value === "none" || value === "whole_unit"
                ? send(Message.ChangedDefaultRounding({ rounding: value }))
                : undefined
            }
          />
        </div>
        <TextArea
          id="kb-defaults-note"
          label={sCopy(ctx.locale, "defaults.defaultNote")}
          value={f.defaultNote}
          disabled={!editable}
          onInput={(value) => send(Message.ChangedDefaultNote({ value }))}
        />
        <Checkbox
          id="kb-defaults-auto-ptd"
          label={sCopy(ctx.locale, "defaults.autoSendPtd")}
          checked={f.paymentTaxDocumentAutoSend}
          disabled={!editable}
          onToggle={(checked) => send(Message.ToggledDefaultAutoSendPtd({ checked }))}
        />
        <Separator />
        <EmailTextsEditor
          purpose="document"
          locale={ctx.locale}
          texts={model.emailTexts}
          editable={editable && ready && !f.saving}
          send={send}
        />
      </div>
    </Card>
  );
};

// --- Section 7: Overdue Reminders ---------------------------------------------------------------

const viewReminders = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const ready = model.workspace._tag === "Loaded";
  const f = model.remindersForm;

  return (
    <Card>
      <div
        class={ui.stack}
        use={(el) =>
          el.on("focusout", send(Message.BlurredSettingsForm({ form: "remindersForm" })))
        }
      >
        <div class={ui.stickyFormHeader}>
          <CardTitle
            title={t.t("settings.reminders.title")}
            actions={[
              ...pendingBadge(ctx, model.pending, "workspace.updateSettings"),
              ...(editable
                ? [
                    <AutosaveStatus
                      locale={ctx.locale}
                      state={f.autosave}
                      onRetry={send(
                        Message.ClickedRetrySettingsAutosave({ form: "remindersForm" }),
                      )}
                      onReload={send(
                        Message.ClickedReloadSettingsAutosave({ form: "remindersForm" }),
                      )}
                    />,
                  ]
                : []),
            ]}
          />
        </div>
        {saveBlockedNote(ctx, model.pending, "workspace.updateSettings")}
        <div class="flex flex-col gap-2">
          <Checkbox
            id="kb-reminders-enabled"
            label={t.t("settings.reminders.enable")}
            checked={f.enabled}
            disabled={!editable}
            onToggle={(checked) => send(Message.ToggledRemindersEnabled({ checked }))}
          />
          <Checkbox
            id="kb-reminders-proformas"
            label={sCopy(ctx.locale, "reminders.proformas")}
            checked={f.proformas}
            disabled={!(editable && f.enabled)}
            onToggle={(checked) => send(Message.ToggledRemindersProformas({ checked }))}
          />
        </div>
        <div class="flex flex-col gap-3">
          <h3>{t.t("settings.reminders.offsets")}</h3>
          <p class={cn(ui.small, ui.muted)}>
            {sCopy(ctx.locale, "reminders.maxNote", { max: 10, count: f.offsetsDays.length })}
          </p>
          <div class="flex flex-wrap items-center gap-1.5">
            {Arr.map(f.offsetsDays, (day) => (
              <span class="inline-flex items-center gap-1 rounded-badge border border-outline-variant bg-surface-container-low py-0.5 pr-1 pl-2.5 text-xs">
                <span>{t.t("settings.reminders.offset", { count: day })}</span>
                {editable && (
                  <ActionButton
                    look="removeChip"
                    aria-label={`${t.t("common.action.remove")} +${day}`}
                    onClick={send(Message.ClickedRemoveReminderOffset({ day }))}
                  >
                    ×
                  </ActionButton>
                )}
              </span>
            ))}
          </div>
          {editable && (
            <TextField
              id="kb-reminders-new-offset"
              label={t.t("settings.reminders.addOffset")}
              placeholder={sCopy(ctx.locale, "reminders.newOffsetPlaceholder")}
              type="number"
              mono={true}
              value={f.newOffset}
              disabled={f.offsetsDays.length >= 10}
              onInput={(value) => send(Message.ChangedNewReminderOffset({ value }))}
              action={
                <Button
                  label={t.t("settings.reminders.addOffset")}
                  disabled={f.offsetsDays.length >= 10 || Str.trim(f.newOffset) === ""}
                  onClick={send(Message.ClickedAddReminderOffset())}
                />
              }
            />
          )}
        </div>
        <Separator />
        <div class="flex flex-col gap-1">
          <Checkbox
            id="kb-reminders-auto-ptd"
            label={sCopy(ctx.locale, "reminders.autoSendPtd")}
            checked={f.paymentTaxDocumentAutoSend}
            disabled={!editable}
            onToggle={(checked) => send(Message.ToggledRemindersAutoSendPtd({ checked }))}
          />
          <p class={cn(ui.small, ui.muted)}>{sCopy(ctx.locale, "reminders.autoSendPtdHint")}</p>
        </div>
        <Separator />
        <EmailTextsEditor
          purpose="reminder"
          locale={ctx.locale}
          texts={model.emailTexts}
          editable={editable && ready && !f.saving}
          send={send}
        />
      </div>
    </Card>
  );
};

// --- Section 8: Team & Invitations --------------------------------------------------------------

const viewTeamMembers = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  members: ReadonlyArray<MemberView>,
  currentUserId: string | null,
  isOwner: boolean,
  roleOptions: ReadonlyArray<{
    readonly value: "admin" | "member" | "accountant";
    readonly label: string;
  }>,
): Markup => (
  <Card>
    <CardTitle
      title={t.t("settings.team.members")}
      actions={[
        <Button
          label={t.t("settings.team.leave")}
          small={true}
          variant={"ghost"}
          disabled={isOwner}
          onClick={send(Message.ClickedAskLeave())}
        />,
      ]}
    />
    {isOwner && <p class={cn(ui.small, ui.muted)}>{t.t("settings.team.lastOwner")}</p>}
    <CachedReadNotice locale={ctx.locale} value={members} />
    {isInitialRead(model.members)
      ? [
          <SkeletonTable
            headers={[
              t.t("common.field.name"),
              t.t("common.field.email"),
              t.t("common.field.role"),
              sCopy(ctx.locale, "team.joined"),
              { label: "", align: "end" },
            ]}
            rows={3}
          />,
        ]
      : [
          <Table<MemberView>
            caption={t.t("settings.team.members")}
            rows={members}
            rowKey={(m) => m.userId}
            columns={[
              {
                header: t.t("common.field.name"),
                cell: (m) => (
                  <div class={ui.row}>
                    <span>{m.name}</span>
                    {m.userId === currentUserId && (
                      <Badge label={t.t("settings.team.you")} tone={"outline"} />
                    )}
                  </div>
                ),
              },
              {
                header: t.t("common.field.email"),
                cell: (m) => m.email,
              },
              {
                header: t.t("common.field.role"),
                cell: (m) =>
                  editable && m.role !== "owner" && m.userId !== currentUserId ? (
                    <SelectField
                      id={`kb-role-${m.userId}`}
                      label={t.t("settings.team.changeRole")}
                      value={m.role}
                      options={roleOptions}
                      onChange={(value) =>
                        value === "admin" || value === "member" || value === "accountant"
                          ? send(
                              Message.ChangedMemberRole({
                                userId: m.userId,
                                role: value,
                              }),
                            )
                          : undefined
                      }
                    />
                  ) : (
                    <Badge
                      label={t.translate(I18n.enumText({ name: "role", value: m.role }))}
                      tone={m.role === "owner" ? "paid" : "outline"}
                    />
                  ),
              },
              {
                header: sCopy(ctx.locale, "team.joined"),
                cell: (m) => (
                  <span class={ui.num}>
                    {Format.formatInstantDate({ locale: ctx.locale, instant: m.joinedAt })}
                  </span>
                ),
              },
              {
                header: "",
                align: "end",
                cell: (m) =>
                  editable && m.role !== "owner" && m.userId !== currentUserId ? (
                    <Button
                      label={t.t("common.action.remove")}
                      small={true}
                      variant={"danger"}
                      testId={`team-member-remove-${m.userId}`}
                      onClick={send(Message.ClickedAskRemoveMember({ userId: m.userId }))}
                    />
                  ) : (
                    ""
                  ),
              },
            ]}
          />,
        ]}
  </Card>
);

const viewTeamInvite = (
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  inviteRoleOptions: ReadonlyArray<{
    readonly value: "admin" | "member" | "accountant";
    readonly label: string;
  }>,
): ReadonlyArray<Markup> =>
  editable
    ? [
        <Card>
          <CardTitle title={t.t("settings.team.invite")} />
          <div data-slot={"form-grid"} class={ui.formGridAuto}>
            <TextField
              id={"kb-invite-email"}
              label={t.t("settings.team.inviteEmail")}
              type={"email"}
              value={model.teamForm.inviteEmail}
              onInput={(value) => send(Message.ChangedInviteEmail({ value }))}
            />
            <SelectField
              id={"kb-invite-role"}
              label={t.t("settings.team.inviteRole")}
              value={model.teamForm.inviteRole}
              options={inviteRoleOptions}
              onChange={(value) =>
                value === "admin" || value === "member" || value === "accountant"
                  ? send(
                      Message.ChangedInviteRole({
                        role: value,
                      }),
                    )
                  : undefined
              }
            />
          </div>
          <CardActions>
            <Button
              label={t.t("settings.team.invite")}
              variant={"primary"}
              busy={model.teamForm.inviting}
              onClick={send(Message.ClickedSendInvite())}
            />
          </CardActions>
        </Card>,
      ]
    : [];

const viewTeamInvitations = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  invitations: ReadonlyArray<InvitationView>,
): Markup => (
  <Card>
    <CardTitle title={t.t("settings.team.invitations")} />
    {viewTeamInvitationsBody(model, ctx, send, t, editable, invitations)}
  </Card>
);

const viewTeamInvitationsBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  invitations: ReadonlyArray<InvitationView>,
): ReadonlyArray<Markup> => {
  if (model.invitations._tag === "Failed") {
    return [
      <Banner
        text={textOf(t, model.invitations.failure.text)}
        tone="error"
        action={
          <Button
            label={t.t("common.action.retry")}
            onClick={send(Message.ClickedRetry())}
            small={true}
          />
        }
      />,
    ];
  }
  if (invitations.length === 0) {
    return [<EmptyState title={sCopy(ctx.locale, "team.noInvitations")} />];
  }
  return [
    <Table<InvitationView>
      caption={t.t("settings.team.invitations")}
      rows={invitations}
      rowKey={(i) => i.id}
      columns={[
        { header: t.t("common.field.email"), cell: (i) => i.email },
        {
          header: t.t("common.field.role"),
          cell: (i) => t.translate(I18n.enumText({ name: "role", value: i.role })),
        },
        {
          header: t.t("common.field.status"),
          cell: (i) => (
            <Badge
              label={t.translate(I18n.enumText({ name: "invitationStatus", value: i.status }))}
              tone={"proforma"}
            />
          ),
        },
        {
          header: t.t("common.field.expires"),
          cell: (i) => (
            <span class={ui.num}>
              {Format.formatInstantDate({ locale: ctx.locale, instant: i.expiresAt })}
            </span>
          ),
        },
        {
          header: "",
          align: "end",
          cell: (i) =>
            editable ? (
              <div class={ui.row}>
                <Button
                  label={t.t("common.action.resend")}
                  small={true}
                  variant={"ghost"}
                  testId={`team-invitation-resend-${i.id}`}
                  onClick={send(Message.ClickedResendInvite({ id: i.id }))}
                />
                <Button
                  label={t.t("common.action.revoke")}
                  small={true}
                  variant={"danger"}
                  testId={`team-invitation-revoke-${i.id}`}
                  onClick={send(Message.ClickedRevokeInvite({ id: i.id }))}
                />
              </div>
            ) : (
              ""
            ),
        },
      ]}
    />,
  ];
};

const viewRemoveMember = (
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  removing: MemberView | undefined,
): ReadonlyArray<Markup> =>
  removing !== undefined
    ? [
        <Dialog
          id={"kb-remove-member-dialog"}
          title={t.t("settings.team.removeTitle", { name: removing.name })}
          alert={true}
          body={[<p>{t.t("settings.team.removeBody")}</p>]}
          actions={[
            <Button
              label={t.t("common.action.cancel")}
              onClick={send(Message.ClickedCancelRemoveMember())}
            />,
            <Button
              label={t.t("common.action.remove")}
              variant={"danger"}
              onClick={send(Message.ClickedConfirmRemoveMember())}
            />,
          ]}
          onClose={send(Message.ClickedCancelRemoveMember())}
        />,
      ]
    : [];

const viewLeaveWorkspace = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): ReadonlyArray<Markup> =>
  model.teamForm.dialog._tag === "ConfirmLeave"
    ? [
        <Dialog
          id={"kb-leave-workspace-dialog"}
          title={t.t("settings.team.leaveTitle", { workspace: ctx.workspace?.name ?? "" })}
          alert={true}
          body={[<p>{t.t("settings.team.leaveBody")}</p>]}
          actions={[
            <Button
              label={t.t("common.action.cancel")}
              onClick={send(Message.ClickedCancelLeave())}
            />,
            <Button
              label={t.t("settings.team.leave")}
              variant={"danger"}
              onClick={send(Message.ClickedConfirmLeave())}
            />,
          ]}
          onClose={send(Message.ClickedCancelLeave())}
        />,
      ]
    : [];

const viewTeam = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const inviteRoleOptions = Arr.map(
    ["admin", "member", "accountant"] as const,
    (role) =>
      ({
        value: role,
        label: t.translate(I18n.enumText({ name: "role", value: role })),
      }) as const,
  );
  const members = Remote.dataOf(model.members) ?? [];
  const invitations = Remote.dataOf(model.invitations) ?? [];
  const currentUserId = ctx.session._tag === "SignedIn" ? ctx.session.user.id : null;
  const teamDialog = model.teamForm.dialog;
  const removing =
    teamDialog._tag === "ConfirmRemoveMember"
      ? Option.getOrUndefined(Arr.findFirst(members, (m) => m.userId === teamDialog.userId))
      : undefined;
  const isOwner =
    ctx.workspace !== null && ViewModels.roleCan(ctx.workspace.role, "member.manageAdmins");
  const roleOptions = Arr.map(
    ["admin", "member", "accountant"] as const,
    (r) =>
      ({
        value: r,
        label: t.translate(I18n.enumText({ name: "role", value: r })),
      }) as const,
  );

  return (
    <div class={ui.stack}>
      {viewTeamMembers(model, ctx, send, t, editable, members, currentUserId, isOwner, roleOptions)}
      {viewTeamInvite(model, send, t, editable, inviteRoleOptions)}
      {viewTeamInvitations(model, ctx, send, t, editable, invitations)}
      {viewRemoveMember(send, t, removing)}
      {viewLeaveWorkspace(model, ctx, send, t)}
    </div>
  );
};

// --- Section 9: API Keys ------------------------------------------------------------------------

const viewApiKeyList = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  f: Model["apiKeysForm"],
  rows: ReadonlyArray<ApiKeyView>,
): Markup => (
  <Card>
    <CardTitle
      title={t.t("settings.apiKeys.title")}
      actions={[
        ...(editable
          ? [
              <Button
                label={f.creating ? t.t("common.action.cancel") : t.t("settings.apiKeys.create")}
                variant={f.creating ? "ghost" : "primary"}
                onClick={send(Message.ClickedToggleCreateApiKey())}
              />,
            ]
          : []),
      ]}
    />
    {viewApiKeyListBody(model, ctx, send, t, editable, rows)}
  </Card>
);

const viewApiKeyListBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  rows: ReadonlyArray<ApiKeyView>,
): ReadonlyArray<Markup> => {
  if (isInitialRead(model.apiKeys)) {
    return [
      <SkeletonTable
        headers={[
          t.t("common.field.name"),
          sCopy(ctx.locale, "api.prefix"),
          sCopy(ctx.locale, "api.scopes"),
          t.t("common.field.expires"),
          { label: "", align: "end" },
        ]}
        rows={2}
      />,
    ];
  }
  if (rows.length === 0) {
    return model.apiKeys._tag === "Failed"
      ? []
      : [<EmptyState title={t.t("settings.apiKeys.empty")} />];
  }
  return [
    <Table<ApiKeyView>
      caption={t.t("settings.apiKeys.title")}
      rows={rows}
      rowKey={(k) => k.id}
      columns={[
        { header: t.t("common.field.name"), cell: (k) => k.name },
        {
          header: sCopy(ctx.locale, "api.prefix"),
          cell: (k) => <span class={ui.mono}>{`${k.prefix}…`}</span>,
        },
        {
          header: sCopy(ctx.locale, "api.scopes"),
          cell: (k) => (
            <ScopeSummaryBadges
              t={t}
              areas={ViewModels.describeAccess({ access: k.access, scopes: k.scopes })}
            />
          ),
        },
        {
          header: t.t("common.field.expires"),
          cell: (k) => (
            <span class={ui.num}>
              {k.expiresAt === null
                ? t.t("settings.apiKeys.noExpiry")
                : Format.formatInstantDate({ locale: ctx.locale, instant: k.expiresAt })}
            </span>
          ),
        },
        {
          header: "",
          align: "end",
          cell: (k) =>
            editable ? (
              <Button
                label={t.t("common.action.revoke")}
                small={true}
                variant={"danger"}
                testId={`api-key-revoke-${k.id}`}
                onClick={send(Message.ClickedAskRevokeApiKey({ id: k.id }))}
              />
            ) : (
              ""
            ),
        },
      ]}
    />,
  ];
};

const viewApiKeyCreation = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  f: Model["apiKeysForm"],
  picker: ReturnType<typeof scopePickerFromModel>,
): ReadonlyArray<Markup> =>
  f.creating && editable
    ? [
        <Card>
          <CardTitle title={t.t("settings.apiKeys.create")} />
          <p class={cn(ui.small, ui.muted)}>{t.t("settings.apiKeys.cappedByRole")}</p>
          <div data-slot={"form-grid"} class={ui.formGridAuto}>
            <TextField
              id={"kb-apikey-name"}
              label={t.t("settings.apiKeys.name")}
              value={f.name}
              required={true}
              onInput={(value) => send(Message.ChangedApiKeyName({ value }))}
            />
            <TextField
              id={"kb-apikey-expires"}
              label={t.t("settings.apiKeys.expiry")}
              placeholder={sCopy(ctx.locale, "api.expiresPlaceholder")}
              type={"date"}
              mono={true}
              value={f.expiresOn}
              onInput={(value) => send(Message.ChangedApiKeyExpires({ value }))}
            />
          </div>
          <ScopeMatrixEditor
            state={picker}
            t={t}
            onPreset={(preset) => send(Message.SelectedApiKeyPreset({ preset }))}
            onCustom={send(Message.SelectedApiKeyCustom())}
            onToggle={(scope) => send(Message.ToggledApiKeyScope({ scope }))}
          />
          <CardActions>
            <Button
              label={t.t("settings.apiKeys.create")}
              variant={"primary"}
              disabled={
                Str.trim(f.name) === "" || Option.isNone(ViewModels.toAccessRequest(picker))
              }
              busy={f.saving}
              onClick={send(Message.ClickedCreateApiKey())}
            />
          </CardActions>
        </Card>,
      ]
    : [];

const viewApiKeys = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const rows = Remote.dataOf(model.apiKeys) ?? [];
  const f = model.apiKeysForm;
  const picker = scopePickerFromModel(model, ctx);
  const revoking =
    f.revokingId === null
      ? undefined
      : Option.getOrUndefined(Arr.findFirst(rows, (k) => k.id === f.revokingId));

  return (
    <div class={ui.stack}>
      {viewApiKeyList(model, ctx, send, t, editable, f, rows)}
      {viewApiKeyCreation(ctx, send, t, editable, f, picker)}
      {f.createdSecret !== null && (
        <Dialog
          id={"kb-apikey-secret-dialog"}
          title={t.t("settings.apiKeys.secretTitle")}
          body={[
            <p>{t.t("settings.apiKeys.secretBody")}</p>,
            <div
              class={
                "select-all break-all rounded-panel border border-outline bg-surface-container-low p-3 font-mono text-xs"
              }
              data-testid={"api-key-secret"}
              data-feedback-private={""}
            >
              {f.createdSecret}
            </div>,
          ]}
          actions={[
            <Button
              label={t.t("common.action.copy")}
              onClick={send(Message.ClickedCopyApiKeySecret())}
            />,
            <Button
              label={t.t("settings.apiKeys.storedIt")}
              variant={"primary"}
              onClick={send(Message.ClickedDismissApiKeySecret())}
            />,
          ]}
          onClose={send(Message.ClickedDismissApiKeySecret())}
        />
      )}
      {revoking !== undefined && (
        <Dialog
          id={"kb-revoke-apikey-dialog"}
          title={t.t("settings.apiKeys.revokeTitle", { name: revoking.name })}
          alert={true}
          body={[<p>{t.t("settings.apiKeys.revokeBody")}</p>]}
          actions={[
            <Button
              label={t.t("common.action.cancel")}
              onClick={send(Message.ClickedCancelRevokeApiKey())}
            />,
            <Button
              label={t.t("common.action.revoke")}
              variant={"danger"}
              onClick={send(Message.ClickedConfirmRevokeApiKey())}
            />,
          ]}
          onClose={send(Message.ClickedCancelRevokeApiKey())}
        />
      )}
    </div>
  );
};

// --- Section 10: Connected MCP Apps -------------------------------------------------------------

const viewConnectedAppsList = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  rows: ReadonlyArray<ConnectedAppView>,
): Markup => (
  <Card>
    <CardTitle title={t.t("settings.connectedApps.title")} />
    <p class={ui.muted}>{t.t("settings.connectedApps.intro")}</p>
    {viewConnectedAppsListBody(model, ctx, send, t, editable, rows)}
  </Card>
);

const viewConnectedAppsListBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  editable: boolean,
  rows: ReadonlyArray<ConnectedAppView>,
): ReadonlyArray<Markup> => {
  if (isInitialRead(model.connectedApps)) {
    return [
      <SkeletonTable
        headers={[
          sCopy(ctx.locale, "mcp.client"),
          sCopy(ctx.locale, "mcp.host"),
          sCopy(ctx.locale, "api.scopes"),
          t.t("common.field.lastUsed"),
          { label: "", align: "end" },
        ]}
        rows={2}
      />,
    ];
  }
  if (rows.length === 0) {
    return model.connectedApps._tag === "Failed"
      ? []
      : [<EmptyState title={t.t("settings.connectedApps.empty")} />];
  }
  return [
    <Table<ConnectedAppView>
      caption={t.t("settings.connectedApps.title")}
      rows={rows}
      rowKey={(g) => g.grantId}
      columns={[
        {
          header: sCopy(ctx.locale, "mcp.client"),
          cell: (g) => (
            <div class={ui.stack}>
              <strong>{g.client.name}</strong>
              <span class={cn(ui.small, ui.muted)}>
                {t.t("settings.connectedApps.member", { name: g.member.name })}
              </span>
            </div>
          ),
        },
        {
          header: sCopy(ctx.locale, "mcp.host"),
          cell: (g) => <span class={ui.mono}>{g.client.redirectHost}</span>,
        },
        {
          header: sCopy(ctx.locale, "api.scopes"),
          cell: (g) => (
            <ScopeSummaryBadges
              t={t}
              areas={ViewModels.describeAccess({ access: g.access, scopes: g.scopes })}
            />
          ),
        },
        {
          header: t.t("common.field.lastUsed"),
          cell: (g) => (
            <span class={ui.num}>
              {g.lastUsedAt === null
                ? sCopy(ctx.locale, "api.never")
                : Format.formatInstantDate({ locale: ctx.locale, instant: g.lastUsedAt })}
            </span>
          ),
        },
        {
          header: "",
          align: "end",
          cell: (g) =>
            editable ? (
              <Button
                label={t.t("common.action.revoke")}
                small={true}
                variant={"danger"}
                testId={`connected-app-revoke-${g.grantId}`}
                onClick={send(Message.ClickedAskRevokeApp({ grantId: g.grantId }))}
              />
            ) : (
              ""
            ),
        },
      ]}
    />,
  ];
};

const viewConnectedApps = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const editable = canEditSettings(ctx);
  const rows = Remote.dataOf(model.connectedApps) ?? [];
  const revoking =
    model.connectedAppsForm.revokingGrantId === null
      ? undefined
      : Option.getOrUndefined(
          Arr.findFirst(rows, (g) => g.grantId === model.connectedAppsForm.revokingGrantId),
        );

  return (
    <div class={ui.stack}>
      {viewConnectedAppsList(model, ctx, send, t, editable, rows)}
      {revoking !== undefined && (
        <Dialog
          id={"kb-revoke-app-dialog"}
          title={t.t("settings.connectedApps.revokeTitle", { name: revoking.client.name })}
          alert={true}
          body={[<p>{t.t("settings.connectedApps.revokeBody")}</p>]}
          actions={[
            <Button
              label={t.t("common.action.cancel")}
              onClick={send(Message.ClickedCancelRevokeApp())}
            />,
            <Button
              label={t.t("common.action.revoke")}
              variant={"danger"}
              onClick={send(Message.ClickedConfirmRevokeApp())}
            />,
          ]}
          onClose={send(Message.ClickedCancelRevokeApp())}
        />
      )}
    </div>
  );
};

// --- Section 11: Danger Zone --------------------------------------------------------------------

const viewDangerZone = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const isOwner =
    ctx.workspace !== null &&
    !ctx.workspace.closed &&
    ViewModels.roleCan(ctx.workspace.role, "workspace.close");
  const members = Remote.dataOf(model.members) ?? [];
  const candidates = Arr.filter(members, (m) => m.role !== "owner");
  const targetMember = Option.getOrUndefined(
    Arr.findFirst(candidates, (m) => m.userId === model.dangerForm.transferToUserId),
  );
  const wsName = ctx.workspace?.name ?? "";
  const canClose =
    isOwner && Str.trim(model.dangerForm.closeConfirmName) === wsName && wsName !== "";

  return (
    <div class={ui.stack}>
      <Card>
        <CardTitle title={t.t("settings.dangerZone.export")} />
        <p>{t.t("settings.dangerZone.retention")}</p>
        <CardActions>
          <Button
            label={t.t("settings.dangerZone.export")}
            busy={model.dangerForm.exporting}
            onClick={send(Message.ClickedStartExport())}
          />
        </CardActions>
      </Card>
      <Card tone="danger">
        <CardTitle title={t.t("settings.dangerZone.transfer")} />
        <p>{t.t("settings.dangerZone.transferBody")}</p>
        {candidates.length === 0
          ? [
              <p class={cn(ui.small, ui.muted)}>
                {sCopy(ctx.locale, "danger.noTransferCandidates")}
              </p>,
            ]
          : [
              <SelectField
                id="kb-transfer-owner-select"
                label={t.t("settings.dangerZone.transferPick")}
                value={model.dangerForm.transferToUserId}
                disabled={!isOwner}
                options={[
                  { value: "", label: "—" },
                  ...Arr.map(candidates, (m) => ({
                    value: m.userId,
                    label: `${m.name} (${m.email})`,
                  })),
                ]}
                onChange={(userId) =>
                  userId === "" || Arr.some(candidates, (member) => member.userId === userId)
                    ? send(Message.ChangedTransferTarget({ userId }))
                    : undefined
                }
              />,
              <CardActions>
                <Button
                  label={t.t("settings.dangerZone.transfer")}
                  variant="danger"
                  disabled={!isOwner || model.dangerForm.transferToUserId === ""}
                  busy={model.dangerForm.transferDialog._tag === "Submitting"}
                  onClick={send(Message.ClickedAskTransfer())}
                />
              </CardActions>,
            ]}
      </Card>
      <Card tone="danger">
        <CardTitle title={t.t("settings.dangerZone.close")} />
        <p>{t.t("settings.dangerZone.closeBody")}</p>
        <TextField
          id="kb-close-workspace-confirm"
          label={t.t("settings.dangerZone.closeConfirm", { name: wsName })}
          value={model.dangerForm.closeConfirmName}
          disabled={!isOwner}
          onInput={(value) => send(Message.ChangedCloseConfirm({ value }))}
        />
        <CardActions>
          <Button
            label={t.t("settings.dangerZone.close")}
            variant="danger"
            disabled={!canClose}
            busy={model.dangerForm.closing}
            onClick={send(Message.ClickedCloseWorkspace())}
          />
        </CardActions>
      </Card>
      {model.dangerForm.transferDialog._tag === "Confirming" && targetMember !== undefined && (
        <Dialog
          id="kb-transfer-confirm-dialog"
          title={t.t("settings.dangerZone.transferConfirm", { name: targetMember.name })}
          alert={true}
          body={[<p>{t.t("settings.dangerZone.transferBody")}</p>]}
          actions={[
            <Button
              label={t.t("common.action.cancel")}
              onClick={send(Message.ClickedCancelTransfer())}
            />,
            <Button
              label={t.t("common.action.confirm")}
              variant="danger"
              onClick={send(Message.ClickedConfirmTransfer())}
            />,
          ]}
          onClose={send(Message.ClickedCancelTransfer())}
        />
      )}
    </div>
  );
};

const viewAbout = (_model: Model, ctx: PageContext) => {
  const t = translator(ctx.locale);
  const rows = [
    { label: t.t("settings.about.app"), value: "Kvitbit" },
    { label: t.t("settings.about.platform"), value: "Web" },
  ];
  return (
    <Card>
      <CardTitle title={t.t("settings.about.title")} />
      <dl class="m-0 grid gap-3">
        {Arr.map(rows, (row) => (
          <div class="grid gap-0.5">
            <dt class="text-xs text-on-surface-variant">{row.label}</dt>
            <dd class="m-0 text-sm text-on-surface">{row.value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
};

// --- Page Entrypoint ----------------------------------------------------------------------------

const sectionViews = {
  issuingEntity: viewIssuingEntity,
  taxRegime: viewTaxRegime,
  taxProfile: viewTaxProfile,
  bankAccounts: viewBankAccounts,
  branding: viewBranding,
  numbering: viewNumbering,
  documentDefaults: viewDocumentDefaults,
  reminders: viewReminders,
  team: viewTeam,
  apiKeys: viewApiKeys,
  notifications: viewNotificationsSection,
  connectedApps: viewConnectedApps,
  addressBooks: viewAddressBooks,
  importData: (model: Model, ctx: PageContext, send: Send<Message>) =>
    viewImport({
      state: model.importWizard,
      ctx,
      send: (message) => send(Message.Import({ message })),
    }),
  dangerZone: viewDangerZone,
  about: viewAbout,
};

const sectionFailure = (
  model: Model,
  section: SettingsSection,
  t: I18n.Translator,
  send: Send<Message>,
) =>
  Arr.flatMap(settingsReads(section), (key) => {
    const read = model[key];
    const failure = read._tag === "Failed" ? read.failure : revisionRefreshFailure(model, key);
    return failure === null
      ? []
      : [
          <Banner
            tone="error"
            text={textOf(t, failure.text)}
            action={
              <Button label={t.t("common.action.retry")} onClick={send(Message.ClickedRetry())} />
            }
          />,
        ];
  });

const revisionRefreshFailure = (model: Model, key: keyof Model) => {
  if (key !== "workspace" && key !== "branding") return null;
  return Remote.isPending(model[key]) ? null : model.refreshFailures[key];
};

export const viewSettingsPage: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  if (ctx.route._tag === "More") return viewMoreHub(ctx);

  const t = translator(ctx.locale);
  const workspace = ctx.workspace;
  const section: SettingsSection =
    ctx.route._tag === "Settings" ? ctx.route.section : "issuingEntity";
  const editable = canEditSettings(ctx);
  const subtitle = workspace === null ? undefined : { subtitle: workspace.name };

  const body = sectionViews[section](model, ctx, send);

  return (
    <Page>
      <PageHeader title={t.t("settings.title")} {...subtitle} />
      {workspace !== null && (
        <Tabs
          label={t.t("settings.title")}
          selected={section}
          items={Arr.map(visibleSettingsSections(ctx), (s) => ({
            id: s,
            label: sectionLabel(t, s),
            href: href({ _tag: "Settings", ws: workspace.slug, section: s }),
          }))}
        />
      )}
      {!editable && <Banner tone="info" text={t.t("settings.readOnly")} />}
      {model.actionFailure !== null &&
        model.route._tag === "Settings" &&
        model.route.section === section && (
          <Banner
            tone="error"
            text={textOf(t, model.actionFailure.text)}
            action={
              model.actionFailure.text.key === "error.unauthorized.reauthentication_required" ? (
                <a
                  class={buttonVariants({ size: "small" })}
                  href={href(
                    workspace === null
                      ? { _tag: "SignIn" }
                      : {
                          _tag: "SignIn",
                          returnTo: href({ _tag: "Settings", ws: workspace.slug, section }),
                        },
                  )}
                >
                  {t.t("common.action.signIn")}
                </a>
              ) : undefined
            }
          />
        )}
      {body}
      {sectionFailure(model, section, t, send)}
    </Page>
  );
});
