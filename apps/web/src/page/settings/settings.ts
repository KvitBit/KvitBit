/**
 * Workspace Settings & Mobile More Hub (Screens 18–21, routes `Settings` | `More`).
 * Covers all 11 settings sections: issuingEntity, taxRegime, bankAccounts, branding, numbering,
 * documentDefaults, reminders, team, apiKeys, connectedApps, dangerZone, plus Mobile More hub.
 * Contract: src/app/page.ts.
 */
import { Command, Subscription } from "@effect/ui";
import { type ApiKeyId, READ_SCOPES, ThemePresetId, type ThemeSource } from "@kvitbit/api-contract";
import {
  BankAccountId,
  BankAccountInput,
  CurrencyCode,
  type DocumentKind,
  type EmailTexts,
  type ImageRef,
  type InvitationId,
  IsoDate,
  IssuingEntityPatch,
  type Locale,
  type NumberingSeriesId,
  type NumberingSeriesView,
  type PdfTemplate,
  type Role,
  UserId,
  WorkspaceId,
  type WorkspaceSettingsPatch,
} from "@kvitbit/domain";
import { Api, I18n, Theme, ViewModels } from "@kvitbit/ui-port";
import { Autosave, type AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import {
  type Client,
  type Failure,
  failureFromUnknown,
  lookupStrict,
  type PageServices,
  queuedWrite,
  request,
  settle,
} from "../../app/api";
import {
  type AutosaveModel,
  autosaveCommands,
  autosaveFailure,
  autosaveGate,
  autosaveHandlers,
} from "../../app/autosave";
import { writeClipboard } from "../../app/browser";
import type { PageCommand } from "../../app/commands";
import { apiCommand as cmd } from "../../app/commands";
import { translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localCacheChanges } from "../../app/local-cache-subscription";
import type { MessageHandlers, PageContext, PageReturn, RouteChange } from "../../app/page";
import { type PendingEdit, pendingEdits, pendingIntents, pendingLabels } from "../../app/pending";
import * as Remote from "../../app/remote";
import { reportExportKey, startReportExport } from "../../app/report-export";
import { href } from "../../app/routing";
import { importSubscriptions } from "../import/commands";
import { type ImportMessage, initialChoose } from "../import/state";
import { syncImportRoute, updateImport } from "../import/update";
import { AddressBooks } from "./address-books";
import {
  BankMailFeedSection,
  closeRemovedBankFeedPanel,
  initialBankMailFeedPanel,
  reconcileBankMailFeedPending,
} from "./bank-mail-feed";
import { sCopy } from "./copy";
import { BankAccount, previewNumberingPattern, WorkspaceDetail } from "./models";
import { blockedNotice, saveUnlessPending } from "./save-guard";
import {
  type AutosaveFormKey,
  BRANDING_IMAGE_KINDS,
  type BrandingImageKind,
  type BrandingImageSlot,
  canEditSettings,
  isAwaitingRevision,
  Message,
  type Model,
  type Route,
  type SettingsSection,
  scopePickerFromModel,
  settingsReads,
  type WorkspaceSubmission,
} from "./state";
import { TaxProfileSection } from "./tax-profile";
import { initialWebhooksForm, WorkspaceNotifications } from "./workspace-notifications";

export { Message, Model, Route, SETTINGS_SECTIONS, scopePickerFromModel } from "./state";
export { viewSettingsPage as view } from "./views";

const parseWorkspaceDetail = Schema.decodeUnknownOption(WorkspaceDetail);
const parseBankAccount = Schema.decodeUnknownOption(BankAccount);
const parseBankAccounts = Fn.compose(
  BankAccount.pipe(Schema.Array, Schema.decodeUnknownOption),
  Option.getOrElse(() => []),
);

const loadSection = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const section = ctx.route._tag === "Settings" ? ctx.route.section : undefined;
  const reads = section === undefined ? [] : settingsReads(section);
  const commands: Array<PageCommand<Message>> = [];
  const wsId = workspaceIdOf(ctx);
  const start = startSettingsLoad(commands, wsId);
  const pendingSeq = startPendingLoad(commands, model.pendingSeq, wsId, section);
  const importWizard = syncImportOnLoad(commands, model.importWizard, ctx, wsId);
  return {
    model: {
      ...model,
      importWizard,
      pendingSeq,
      ...AddressBooks.startLoads({ start, model, section, ctx }),
      ...TaxProfileSection.startLoads({ start, model, section, ctx }),
      ...BankMailFeedSection.startLoads({ start, model, section, ctx }),
      workspace: start(
        model.workspace,
        reads.includes("workspace"),
        cmdLoadWorkspace,
        model.refreshFailures.workspace !== null,
      ),
      bankAccounts: start(model.bankAccounts, reads.includes("bankAccounts"), cmdLoadBankAccounts),
      branding: start(
        model.branding,
        reads.includes("branding"),
        cmdLoadBranding,
        model.refreshFailures.branding !== null,
      ),
      series: start(model.series, reads.includes("series"), cmdLoadSeries),
      members: start(model.members, reads.includes("members"), cmdLoadMembers),
      invitations: start(model.invitations, reads.includes("invitations"), cmdLoadInvitations),
      apiKeys: start(model.apiKeys, reads.includes("apiKeys"), cmdLoadApiKeys),
      connectedApps: start(
        model.connectedApps,
        reads.includes("connectedApps"),
        cmdLoadConnectedApps,
      ),
      ...WorkspaceNotifications.startLoads({ start, model, section, ctx }),
    },
    commands,
  };
};

/** Re-reads queued edits when a section that badges them opens; returns the read's sequence. */
const startPendingLoad = (
  commands: Array<PageCommand<Message>>,
  seq: number,
  wsId: WorkspaceId | undefined,
  section: SettingsSection | undefined,
): number => {
  if (wsId === undefined || section === undefined || !PENDING_SECTIONS.has(section)) return seq;
  commands.push(cmdLoadPending(wsId, seq + 1));
  return seq + 1;
};

const syncImportOnLoad = (
  commands: Array<PageCommand<Message>>,
  importWizard: Model["importWizard"],
  ctx: PageContext,
  wsId: WorkspaceId | undefined,
): Model["importWizard"] => {
  if (ctx.route._tag !== "Settings") return importWizard;
  const synced = syncImportRoute({ state: importWizard, route: ctx.route, ctx, workspaceId: wsId });
  for (const command of synced.commands ?? []) {
    commands.push(Command.map(command, (reply) => Message.Import({ message: reply })));
  }
  return synced.model;
};

const workspaceIdOf = (ctx: PageContext): WorkspaceId | undefined =>
  ctx.workspace !== null ? WorkspaceId.make(ctx.workspace.id) : undefined;

const syncFormsFromWorkspace = (model: Model, ws: WorkspaceDetail): Model => ({
  ...model,
  emailTexts: ws.emailTexts ?? {},
  entityForm: {
    ...model.entityForm,
    name: ws.issuingEntity.name,
    ico: ws.issuingEntity.ico ?? "",
    dic: ws.issuingEntity.dic ?? "",
    legalForm: ws.issuingEntity.legalForm ?? "",
    registerEntry: ws.issuingEntity.registerEntry ?? "",
    street: ws.issuingEntity.address.street,
    city: ws.issuingEntity.address.city,
    postalCode: ws.issuingEntity.address.postalCode,
    country: ws.issuingEntity.address.country,
    email: ws.issuingEntity.email ?? "",
    phone: ws.issuingEntity.phone ?? "",
    web: ws.issuingEntity.web ?? "",
    slug: ws.slug,
    saving: false,
  },
  taxForm: {
    ...model.taxForm,
    nextRegime: ws.taxRegime,
    saving: false,
  },
  defaultsForm: {
    ...model.defaultsForm,
    currency: ws.defaults.currency,
    language: ws.defaults.language,
    dueDays: String(ws.defaults.dueDays),
    paymentMethod: ws.defaults.paymentMethod,
    paymentRounding: ws.defaults.paymentRounding,
    defaultNote: ws.defaults.defaultNote ?? "",
    paymentTaxDocumentAutoSend: ws.defaults.paymentTaxDocumentAutoSend,
    saving: false,
  },
  remindersForm: {
    ...model.remindersForm,
    enabled: ws.reminderPolicy.enabled,
    proformas: ws.reminderPolicy.proformas,
    offsetsDays: [...ws.reminderPolicy.offsetsDays],
    paymentTaxDocumentAutoSend: ws.defaults.paymentTaxDocumentAutoSend,
    saving: false,
  },
});

const reconcileDraft = <A extends object>(draft: A, before: A, next: A): A => {
  const merged = { ...next };
  for (const field of Struct.keys(draft)) {
    if (!Equal.equals(draft[field], before[field])) merged[field] = draft[field];
  }
  return merged;
};

const reconcileEmailPurpose = (
  draft: EmailTexts["document"],
  before: EmailTexts["document"],
  next: EmailTexts["document"],
): EmailTexts["document"] => {
  let merged = next;
  for (const language of I18n.LOCALES) {
    const copy = draft?.[language];
    const previous = before?.[language] ?? {};
    if (copy === undefined || Equal.equals(copy, previous)) continue;
    merged = { ...merged, [language]: reconcileDraft(copy, previous, next?.[language] ?? {}) };
  }
  return merged;
};

const reconcileWorkspaceForms = (
  model: Model,
  data: WorkspaceDetail,
  submitted?: WorkspaceSubmission,
): Model => {
  const next = syncFormsFromWorkspace(model, data);
  const previous = Remote.dataOf(model.workspace);
  if (previous === undefined) return next;
  const before = syncFormsFromWorkspace(model, previous);
  return {
    ...next,
    emailTexts: {
      document: reconcileEmailPurpose(
        model.emailTexts.document,
        submitted?._tag === "defaultsForm"
          ? submitted.emailTexts.document
          : before.emailTexts.document,
        next.emailTexts.document,
      ),
      reminder: reconcileEmailPurpose(
        model.emailTexts.reminder,
        submitted?._tag === "remindersForm"
          ? submitted.emailTexts.reminder
          : before.emailTexts.reminder,
        next.emailTexts.reminder,
      ),
    },
    entityForm: reconcileDraft(
      model.entityForm,
      submitted?._tag === "entityForm" ? submitted.draft : before.entityForm,
      next.entityForm,
    ),
    taxForm: reconcileDraft(
      model.taxForm,
      submitted?._tag === "taxForm" ? submitted.draft : before.taxForm,
      next.taxForm,
    ),
    defaultsForm: reconcileDraft(
      model.defaultsForm,
      submitted?._tag === "defaultsForm" ? submitted.draft : before.defaultsForm,
      next.defaultsForm,
    ),
    remindersForm: reconcileDraft(
      model.remindersForm,
      submitted?._tag === "remindersForm" ? submitted.draft : before.remindersForm,
      next.remindersForm,
    ),
  };
};

// --- Commands -----------------------------------------------------------------------------------

const req = <A, E>(
  call: (client: Client) => Effect.Effect<A, E>,
  onSuccess: (a: A) => Message,
  onFailure: (f: Failure) => Message,
): Effect.Effect<Message, never, PageServices> =>
  request<A, E, Message>(call, onSuccess, onFailure);

const cmdLoadWorkspace = (
  workspaceId: WorkspaceId,
  seq: number,
  policy: "networkFirst" | "serverOnly" = "networkFirst",
) =>
  cmd(
    Message,
    "Settings.LoadWorkspace",
    lookupStrict({ kind: "workspace", workspaceId, policy }).pipe(
      Effect.map((raw) =>
        Option.match(parseWorkspaceDetail(raw), {
          onSome: (data) => Message.GotWorkspace({ seq, data }),
          onNone: () =>
            Message.FailedWorkspace({
              seq,
              failure: failureFromUnknown(new Error("Invalid workspace payload")),
            }),
        }),
      ),
      Effect.catch((failure) => Effect.succeed(Message.FailedWorkspace({ seq, failure }))),
    ),
  );

const cmdLoadBankAccounts = (
  workspaceId: WorkspaceId,
  seq: number,
  policy: "networkFirst" | "serverOnly" = "networkFirst",
) =>
  cmd(
    Message,
    "Settings.LoadBankAccounts",
    lookupStrict({ kind: "bankAccounts", workspaceId, policy }).pipe(
      Effect.map((raw) => Message.GotBankAccounts({ seq, items: parseBankAccounts(raw) })),
      Effect.catch((failure) => Effect.succeed(Message.FailedBankAccounts({ seq, failure }))),
    ),
  );

const cmdLoadBranding = (
  workspaceId: WorkspaceId,
  seq: number,
  policy: "networkFirst" | "serverOnly" = "networkFirst",
) =>
  cmd(
    Message,
    "Settings.LoadBranding",
    lookupStrict({ kind: "branding", workspaceId, policy }).pipe(
      Effect.map((data) => Message.GotBranding({ seq, data })),
      Effect.catch((failure) => Effect.succeed(Message.FailedBranding({ seq, failure }))),
    ),
  );

const cmdLoadSeries = (
  workspaceId: WorkspaceId,
  seq: number,
  policy: "networkFirst" | "serverOnly" = "networkFirst",
) =>
  cmd(
    Message,
    "Settings.LoadSeries",
    lookupStrict({ kind: "series", workspaceId, policy }).pipe(
      Effect.map((items) => Message.GotSeries({ seq, items })),
      Effect.catch((failure) => Effect.succeed(Message.FailedSeries({ seq, failure }))),
    ),
  );

const cmdLoadMembers = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadMembers",
    req(
      (c) => c.team.listMembers({ params: { workspaceId } }),
      (items) => Message.GotMembers({ seq, items }),
      (failure) => Message.FailedMembers({ seq, failure }),
    ),
  );

const cmdLoadInvitations = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadInvitations",
    req(
      (c) => c.team.listInvitations({ params: { workspaceId } }),
      (items) => Message.GotInvitations({ seq, items }),
      (failure) => Message.FailedInvitations({ seq, failure }),
    ),
  );

const cmdLoadApiKeys = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadApiKeys",
    req(
      (c) => c.apiKeys.listApiKeys({ params: { workspaceId } }),
      (items) => Message.GotApiKeys({ seq, items }),
      (failure) => Message.FailedApiKeys({ seq, failure }),
    ),
  );

const cmdLoadConnectedApps = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadConnectedApps",
    req(
      (c) => c.connectedApps.listConnectedApps({ params: { workspaceId } }),
      (items) => Message.GotConnectedApps({ seq, items }),
      (failure) => Message.FailedConnectedApps({ seq, failure }),
    ),
  );

const cmdLookupAres = (ico: string) =>
  cmd(
    Message,
    "Settings.LookupAres",
    req(
      (c) => c.registry.lookupCompany({ params: { ico } }),
      (result) => Message.GotAresResult({ result }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdUpdateIssuingEntity = (
  workspaceId: WorkspaceId,
  revision: number,
  payload: Schema.JsonObject,
) =>
  cmd(
    Message,
    "Settings.UpdateIssuingEntity",
    req(
      (c) =>
        c.workspace.updateIssuingEntity({
          params: { workspaceId },
          headers: Api.ifMatchHeaders(revision),
          payload: IssuingEntityPatch.make(payload),
        }),
      (raw) =>
        Option.match(parseWorkspaceDetail(raw), {
          onSome: (data) => Message.SavedWorkspace({ data }),
          onNone: () =>
            Message.FailedAction({
              failure: failureFromUnknown(new Error("Invalid workspace response")),
            }),
        }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdUpdateSettings = (
  workspaceId: WorkspaceId,
  revision: number,
  payload: WorkspaceSettingsPatch,
  form: "defaultsForm" | "remindersForm",
  known: ReadonlyArray<PendingEdit>,
) =>
  cmd(
    Message,
    "Settings.UpdateSettings",
    saveUnlessPending({
      scope: { _tag: "Workspace", workspaceId },
      kind: "workspace.updateSettings",
      known,
      blocked: (pending): Message =>
        Message.SaveBlocked({ form, pending: settingsPending(pending) }),
      save: queuedWrite(
        "workspace.updateSettings",
        { workspaceId, expectedRevision: revision, payload },
        {
          confirmed: (raw): Message =>
            Option.match(parseWorkspaceDetail(raw), {
              onSome: (data) => Message.SavedWorkspace({ data }),
              onNone: () =>
                Message.FailedAction({
                  failure: failureFromUnknown(new Error("Invalid workspace response")),
                }),
            }),
          queued: (edit): Message => Message.QueuedWorkspace({ edit, form }),
          failed: (failure): Message => Message.FailedAction({ failure }),
        },
      ),
    }),
  );

const PENDING_KINDS: ReadonlyArray<string> = [
  "workspace.updateSettings",
  "branding.updateBranding",
  "bankMovements.updateFeed",
];

const settingsPending = (edits: ReadonlyArray<PendingEdit>): ReadonlyArray<PendingEdit> =>
  Arr.filter(edits, (edit) => PENDING_KINDS.includes(edit.kind));

// Sections that show queued edits; the outbox is re-read each time one opens, so a fresh
// visit sees edits queued earlier and a drained edit drops its badge.
const PENDING_SECTIONS: ReadonlySet<SettingsSection> = new Set([
  "bankAccounts",
  "branding",
  "documentDefaults",
  "reminders",
]);

const cmdLoadPending = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadPending",
    pendingIntents({ _tag: "Workspace", workspaceId }).pipe(
      Effect.map((intents) =>
        Message.GotPending({
          seq,
          pending: settingsPending(pendingEdits(intents)),
        }),
      ),
      Effect.orElseSucceed(() => Message.GotPending({ seq, pending: null })),
    ),
  );

/** Re-reads the queued edits after a save settles; older reads in flight are then dropped. */
const rereadPending = (model: Model, wsId: WorkspaceId | undefined): PageReturn<Model, Message> =>
  wsId === undefined
    ? { model }
    : {
        model: { ...model, pendingSeq: model.pendingSeq + 1 },
        commands: [cmdLoadPending(wsId, model.pendingSeq + 1)],
      };

const cmdSaveBankAccount = (
  workspaceId: WorkspaceId,
  editing: { readonly id: BankAccountId; readonly revision: number } | null,
  payload: BankAccountInput,
) =>
  cmd(
    Message,
    "Settings.SaveBankAccount",
    req(
      (c) => saveBankAccountCall(c, workspaceId, editing, BankAccountInput.make(payload)),
      (raw) =>
        Option.match(parseBankAccount(raw), {
          onSome: (item) => Message.SavedBank({ item }),
          onNone: () =>
            Message.FailedAction({
              failure: failureFromUnknown(new Error("Invalid bank account response")),
            }),
        }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const saveBankAccountCall = (
  c: Parameters<Parameters<typeof req>[0]>[0],
  workspaceId: WorkspaceId,
  editing: { readonly id: BankAccountId; readonly revision: number } | null,
  input: BankAccountInput,
) =>
  editing === null
    ? Effect.flatMap(Api.uuidV7, (key) =>
        c.workspace.createBankAccount({
          params: { workspaceId },
          headers: Api.idempotencyHeaders(key),
          payload: input,
        }),
      )
    : c.workspace.updateBankAccount({
        params: { workspaceId, bankAccountId: editing.id },
        headers: Api.ifMatchHeaders(editing.revision),
        payload: input,
      });

const cmdMakeBankDefault = (
  workspaceId: WorkspaceId,
  account: BankAccount,
  previousDefaultId: BankAccountId | null,
) =>
  cmd(
    Message,
    "Settings.SaveBankAccount",
    req(
      (c) =>
        c.workspace.updateBankAccount({
          params: { workspaceId, bankAccountId: account.id },
          headers: Api.ifMatchHeaders(account.revision),
          payload: BankAccountInput.make({
            name: account.name,
            iban: account.iban,
            bic: account.bic,
            currency: account.currency,
            isDefault: true,
          }),
        }),
      (raw) =>
        Option.match(parseBankAccount(raw), {
          onSome: (item) => Message.SavedBank({ item, silent: true }),
          onNone: () =>
            Message.FailedMakeBankDefault({
              id: account.id,
              currency: account.currency,
              previousDefaultId,
              failure: failureFromUnknown(new Error("Invalid bank account response")),
            }),
        }),
      (failure) =>
        Message.FailedMakeBankDefault({
          id: account.id,
          currency: account.currency,
          previousDefaultId,
          failure,
        }),
    ),
  );

const cmdRemoveBankAccount = (
  workspaceId: WorkspaceId,
  bankAccountId: BankAccountId,
  revision: number,
  replacement: BankAccountId | undefined,
) =>
  cmd(
    Message,
    "Settings.RemoveBankAccount",
    req(
      (c) =>
        c.workspace.removeBankAccount({
          params: { workspaceId, bankAccountId },
          headers: Api.ifMatchHeaders(revision),
          query: replacement === undefined ? {} : { replacement },
        }),
      () =>
        Message.RemovedBank(
          replacement === undefined ? { id: bankAccountId } : { id: bankAccountId, replacement },
        ),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdUpdateBranding = (
  workspaceId: WorkspaceId,
  revision: number,
  payload: {
    readonly pdfTemplate: PdfTemplate;
    readonly accentColor: string;
    readonly footerText: string | null;
    readonly theme: ThemeSource | null;
  },
  known: ReadonlyArray<PendingEdit>,
) =>
  cmd(
    Message,
    "Settings.UpdateBranding",
    saveUnlessPending({
      scope: { _tag: "Workspace", workspaceId },
      kind: "branding.updateBranding",
      known,
      blocked: (pending): Message =>
        Message.SaveBlocked({ form: "brandingForm", pending: settingsPending(pending) }),
      save: queuedWrite(
        "branding.updateBranding",
        { workspaceId, expectedRevision: revision, payload },
        {
          confirmed: (data): Message => Message.SavedBranding({ data }),
          queued: (edit): Message => Message.QueuedBranding({ edit }),
          failed: (failure): Message => Message.FailedAction({ failure }),
        },
      ),
    }),
  );

// putImage is a multipart contract endpoint, so it stays on the typed online client.
const cmdUploadBrandingImage = (workspaceId: WorkspaceId, kind: "logo" | "stamp", file: File) =>
  cmd(
    Message,
    "Settings.UploadBrandingImage",
    Effect.suspend(() => {
      const form = new FormData();
      form.append("file", file);
      return req(
        (c) => c.branding.putImage({ params: { workspaceId, image: kind }, payload: form }),
        (ref) => Message.UploadedBrandingImage({ kind, ref }),
        (failure) => Message.FailedAction({ failure }),
      );
    }),
  );

const cmdRemoveBrandingImage = (workspaceId: WorkspaceId, kind: "logo" | "stamp") =>
  cmd(
    Message,
    "Settings.RemoveBrandingImage",
    req(
      (c) => c.branding.removeImage({ params: { workspaceId, image: kind } }),
      () => Message.RemovedBrandingImage({ kind }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const dataUrl = (contentType: string, view: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return `data:${contentType};base64,${btoa(binary)}`;
};

// getImage streams raw bytes without the stored content type, so the ref supplies it.
const cmdLoadBrandingImage = (
  workspaceId: WorkspaceId,
  kind: BrandingImageKind,
  ref: { readonly sha256: string; readonly contentType: string },
) =>
  cmd(
    Message,
    "Settings.LoadBrandingImage",
    req(
      (c) =>
        c.branding
          .getImage({ params: { workspaceId, image: kind } })
          .pipe(Effect.flatMap(Stream.mkUint8Array)),
      (bytes) =>
        Message.GotBrandingImage({
          kind,
          sha256: ref.sha256,
          src: dataUrl(ref.contentType, bytes),
        }),
      () => Message.FailedBrandingImage({ kind, sha256: ref.sha256 }),
    ),
  );

const cmdPreviewPdf = (
  workspaceId: WorkspaceId,
  pdfTemplate: PdfTemplate,
  accentColor: string,
  footerText: string | null,
  language: Locale,
) =>
  cmd(
    Message,
    "Settings.PreviewPdf",
    req(
      (c) =>
        c.branding.previewPdf({
          params: { workspaceId },
          payload: {
            branding: { pdfTemplate, accentColor, footerText },
            kind: "invoice",
            language,
          },
        }),
      () => Message.FinishedPreviewPdf(),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdSaveSeries = (
  workspaceId: WorkspaceId,
  editingId: NumberingSeriesId | null,
  payload: {
    readonly kind: DocumentKind;
    readonly name: string;
    readonly pattern: string;
    readonly nextNumber?: number;
    readonly isDefault?: boolean;
  },
) =>
  cmd(
    Message,
    "Settings.SaveSeries",
    req(
      (c) =>
        editingId === null
          ? Effect.flatMap(Api.uuidV7, (key) =>
              c.workspace.createSeries({
                params: { workspaceId },
                headers: Api.idempotencyHeaders(key),
                payload,
              }),
            )
          : c.workspace.updateSeries({
              params: { workspaceId, seriesId: editingId },
              payload,
            }),
      (item) => Message.SavedSeries({ item }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdInviteMember = (workspaceId: WorkspaceId, email: string, role: Exclude<Role, "owner">) =>
  cmd(
    Message,
    "Settings.InviteMember",
    req(
      (c) =>
        Effect.flatMap(Api.uuidV7, (key) =>
          c.team.invite({
            params: { workspaceId },
            headers: Api.idempotencyHeaders(key),
            payload: { email, role },
          }),
        ),
      (item) => Message.SentInvite({ item }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdResendInvite = (workspaceId: WorkspaceId, invitationId: InvitationId) =>
  cmd(
    Message,
    "Settings.ResendInvite",
    req(
      (c) => c.team.resendInvitation({ params: { workspaceId, invitationId } }),
      () => Message.ResentInvite(),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdRevokeInvite = (workspaceId: WorkspaceId, invitationId: InvitationId) =>
  cmd(
    Message,
    "Settings.RevokeInvite",
    req(
      (c) => c.team.revokeInvitation({ params: { workspaceId, invitationId } }),
      () => Message.RevokedInvite({ id: invitationId }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdSetMemberRole = (workspaceId: WorkspaceId, userId: UserId, role: Exclude<Role, "owner">) =>
  cmd(
    Message,
    "Settings.SetMemberRole",
    req(
      (c) => c.team.setRole({ params: { workspaceId, userId }, payload: { role } }),
      () => Message.UpdatedMemberRole({ userId, role }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdRemoveMember = (workspaceId: WorkspaceId, userId: UserId) =>
  cmd(
    Message,
    "Settings.RemoveMember",
    req(
      (c) => c.team.removeMember({ params: { workspaceId, userId } }),
      () => Message.RemovedMember({ userId }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdLeaveWorkspace = (workspaceId: WorkspaceId) =>
  cmd(
    Message,
    "Settings.LeaveWorkspace",
    req(
      (c) => c.team.leave({ params: { workspaceId } }),
      () => Message.LeftWorkspace(),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdCreateApiKey = (
  workspaceId: WorkspaceId,
  name: string,
  expiresOn: string | undefined,
  access: ViewModels.ScopePickerState,
) => {
  const reqOpt = ViewModels.toAccessRequest(access);
  if (Option.isNone(reqOpt)) {
    return cmd(
      Message,
      "Settings.CreateApiKey",
      Effect.succeed(
        Message.FailedAction({
          failure: failureFromUnknown(new Error("Select at least one scope")),
        }),
      ),
    );
  }
  const payload =
    reqOpt.value.access === "custom"
      ? {
          name,
          expiresOn: expiresOn === undefined ? undefined : IsoDate.make(expiresOn),
          access: "custom" as const,
          scopes: reqOpt.value.scopes,
        }
      : {
          name,
          expiresOn: expiresOn === undefined ? undefined : IsoDate.make(expiresOn),
          access: reqOpt.value.access,
        };
  return cmd(
    Message,
    "Settings.CreateApiKey",
    req(
      (c) => c.apiKeys.createApiKey({ params: { workspaceId }, payload }),
      (created) => Message.CreatedApiKey({ created }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );
};

const cmdCopySecret = (secret: string) =>
  cmd(
    Message,
    "Settings.CopyCredential",
    writeClipboard(secret).pipe(Effect.as(Message.CopiedApiKeySecret())),
  );

const cmdRevokeApiKey = (workspaceId: WorkspaceId, keyId: ApiKeyId) =>
  cmd(
    Message,
    "Settings.RevokeApiKey",
    req(
      (c) => c.apiKeys.revokeApiKey({ params: { workspaceId, keyId } }),
      () => Message.RevokedApiKey({ id: keyId }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdRevokeConnectedApp = (workspaceId: WorkspaceId, grantId: string) =>
  cmd(
    Message,
    "Settings.RevokeConnectedApp",
    req(
      (c) => c.connectedApps.revokeConnectedApp({ params: { workspaceId, grantId } }),
      () => Message.RevokedApp({ grantId }),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdStartExport = (workspaceId: WorkspaceId, ctx: PageContext) =>
  cmd(
    Message,
    "Settings.StartExport",
    settle(
      startReportExport({
        workspaceId,
        key: reportExportKey({ session: ctx.session, workspaceId }),
      }),
      (): Message => Message.StartedExport(),
      (failure): Message => Message.FailedAction({ failure }),
    ),
  );

const cmdTransferOwnership = (workspaceId: WorkspaceId, to: UserId) =>
  cmd(
    Message,
    "Settings.TransferOwnership",
    req(
      (c) => c.team.transferOwnership({ params: { workspaceId }, headers: {}, payload: { to } }),
      () => Message.TransferredOwnership(),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

const cmdCloseWorkspace = (workspaceId: WorkspaceId, confirmName: string) =>
  cmd(
    Message,
    "Settings.CloseWorkspace",
    req(
      (c) => c.workspace.close({ params: { workspaceId }, payload: { confirmName } }),
      () => Message.ClosedWorkspace(),
      (failure) => Message.FailedAction({ failure }),
    ),
  );

// --- Init ---------------------------------------------------------------------------------------

const initialSettingsForms = (ctx: PageContext) =>
  ({
    entityForm: {
      name: ctx.workspace?.name ?? "",
      ico: "",
      dic: "",
      legalForm: "",
      registerEntry: "",
      street: "",
      city: "",
      postalCode: "",
      country: "CZ",
      email: "",
      phone: "",
      web: "",
      slug: ctx.workspace?.slug ?? "",
      lookingUpAres: false,
      saving: false,
      autosave: Autosave.init("blurOnly"),
    },
    taxForm: {
      nextRegime: ctx.workspace?.taxRegime ?? "vat_payer",
      effectiveFrom: "2027-01-01",
      saving: false,
      autosave: Autosave.init(),
    },
    bankForm: {
      editingId: null,
      name: "",
      iban: "",
      bic: "",
      currency: CurrencyCode.make("CZK"),
      isDefault: false,
      saving: false,
      removingId: null,
      replacementId: "",
      autosave: Autosave.init(),
    },
    brandingForm: {
      pdfTemplate: "classic",
      accentColor: "#111111",
      footerText: "",
      themeChoice: "",
      themeSeed: "",
      previewLocale: ctx.locale,
      saving: false,
      uploading: null,
      previewingPdf: false,
      autosave: Autosave.init(),
    },
    numberingForm: {
      editingId: null,
      kind: "invoice",
      name: "",
      pattern: "YYYY-NNNN",
      nextNumber: "1",
      isDefault: false,
      saving: false,
      autosave: Autosave.init(),
    },
    emailTexts: {},
    defaultsForm: {
      currency: CurrencyCode.make("CZK"),
      language: I18n.DEFAULT_LOCALE,
      dueDays: "14",
      paymentMethod: "bank_transfer",
      paymentRounding: "whole_unit",
      defaultNote: "",
      paymentTaxDocumentAutoSend: true,
      saving: false,
      autosave: Autosave.init(),
    },
    remindersForm: {
      enabled: true,
      proformas: false,
      offsetsDays: [3, 10, 30],
      newOffset: "",
      paymentTaxDocumentAutoSend: true,
      saving: false,
      autosave: Autosave.init(),
    },
    teamForm: {
      inviteEmail: "",
      inviteRole: "member",
      inviting: false,
      dialog: { _tag: "Closed" },
    },
    apiKeysForm: {
      creating: false,
      name: "",
      expiresOn: "",
      accessMode: "read",
      selectedScopes: [...READ_SCOPES],
      saving: false,
      createdSecret: null,
      createdKeyName: null,
      revokingId: null,
    },
    webhooksForm: initialWebhooksForm,
    connectedAppsForm: {
      revokingGrantId: null,
    },
    dangerForm: {
      exporting: false,
      transferToUserId: "",
      transferDialog: { _tag: "Closed" },
      closeConfirmName: "",
      closing: false,
    },
    brandingImages: { logo: { _tag: "Empty" }, stamp: { _tag: "Empty" } },
    actionFailure: null,
  }) satisfies Pick<
    Model,
    | "entityForm"
    | "taxForm"
    | "bankForm"
    | "brandingForm"
    | "brandingImages"
    | "numberingForm"
    | "defaultsForm"
    | "emailTexts"
    | "remindersForm"
    | "teamForm"
    | "apiKeysForm"
    | "connectedAppsForm"
    | "webhooksForm"
    | "dangerForm"
    | "actionFailure"
  >;

export { instanceKey } from "./instance-key";

const openedSectionMessage = (route: Extract<Route, { readonly _tag: "Settings" }>): Message => {
  if (route.session !== undefined && route.issue !== undefined) {
    return Message.OpenedSection({
      section: route.section,
      session: route.session,
      issue: route.issue,
    });
  }
  if (route.session !== undefined) {
    return Message.OpenedSection({ section: route.section, session: route.session });
  }
  if (route.issue !== undefined) {
    return Message.OpenedSection({ section: route.section, issue: route.issue });
  }
  return Message.OpenedSection({ section: route.section });
};

export const onRouteChange = (route: Route): RouteChange<Message> | null =>
  route._tag === "Settings"
    ? {
        key: [route.section, route.session ?? "", route.issue ?? ""],
        message: openedSectionMessage(route),
      }
    : null;

const subscriptionsImpl = (ctx: PageContext, model: Model) => {
  const { route, workspace } = ctx;
  const importSubs = importSubscriptions({
    ctx,
    state: model.importWizard,
    wrap: (message) => Message.Import({ message }),
  });
  if (
    route._tag !== "Settings" ||
    workspace === null ||
    (route.section !== "team" && route.section !== "notifications")
  ) {
    return importSubs;
  }
  return [
    Subscription.make("settings-view-cache", workspace.id, (workspaceId) =>
      Stream.map(localCacheChanges(workspaceId, []), () => Message.ClickedRetry()),
    ),
    ...importSubs,
  ];
};

export const subscriptions: {
  (model: Model): (ctx: PageContext) => ReturnType<typeof subscriptionsImpl>;
  (ctx: PageContext, model: Model): ReturnType<typeof subscriptionsImpl>;
} = Fn.dual(2, subscriptionsImpl);

const initialModel = (route: Route, ctx: PageContext): Model => ({
  route,
  importWizard: initialChoose(),
  workspace: Remote.idle,
  refreshFailures: { workspace: null, branding: null },
  addressBooks: Remote.idle,
  contactsBackend: Remote.idle,
  backendSwitch: { busy: false, failure: null },
  addressBookEditor: AddressBooks.initialAddressBookEditor,
  taxProfile: TaxProfileSection.initial(ctx.today),
  bankAccounts: Remote.idle,
  bankMailFeeds: Remote.idle,
  bankMailFeedPanel: initialBankMailFeedPanel,
  branding: Remote.idle,
  series: Remote.idle,
  members: Remote.idle,
  invitations: Remote.idle,
  apiKeys: Remote.idle,
  connectedApps: Remote.idle,
  overrides: Remote.idle,
  webhooks: Remote.idle,
  pending: [],
  pendingSeq: 0,
  autosaveReloading: null,
  ...initialSettingsForms(ctx),
});

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(
  2,
  (route: Route, ctx: PageContext): PageReturn<Model, Message> =>
    loadSection(initialModel(route, ctx), ctx),
);

const startSettingsLoad =
  (commands: Array<PageCommand<Message>>, wsId: WorkspaceId | undefined) =>
  <A>(
    remote: Remote.Remote<A>,
    enabled: boolean,
    load: (id: WorkspaceId, seq: number) => PageCommand<Message>,
    refreshFailed = false,
  ): Remote.Remote<A> => {
    if (!enabled || wsId === undefined) return remote;
    if (Remote.isPending(remote) || (remote._tag === "Loaded" && !refreshFailed)) return remote;
    const pending = Remote.load<A>(remote);
    commands.push(load(wsId, Remote.seqOf(pending)));
    return pending;
  };

const closeSectionDialogs = (model: Model) => ({
  bankForm: { ...model.bankForm, removingId: null },
  bankMailFeedPanel: {
    ...model.bankMailFeedPanel,
    rotateDialog:
      model.bankMailFeedPanel.rotateDialog._tag === "Confirming"
        ? ({ _tag: "Closed" } as const)
        : model.bankMailFeedPanel.rotateDialog,
  },
  teamForm: { ...model.teamForm, dialog: { _tag: "Closed" } as const },
  apiKeysForm: { ...model.apiKeysForm, revokingId: null },
  connectedAppsForm: { revokingGrantId: null },
  webhooksForm: {
    ...model.webhooksForm,
    deletingId: null,
    rotatingId: null,
    expiringId: null,
  },
  dangerForm: {
    ...model.dangerForm,
    transferDialog:
      model.dangerForm.transferDialog._tag === "Confirming"
        ? ({ _tag: "Closed" } as const)
        : model.dangerForm.transferDialog,
    closeConfirmName: "",
  },
  addressBookEditor: {
    ...model.addressBookEditor,
    confirming: false,
  },
});

const openSection = (
  model: Model,
  ctx: PageContext,
  section: SettingsSection,
): PageReturn<Model, Message> => {
  const route = ctx.route;
  if (route._tag !== "Settings" || route.section !== section) return { model };
  if (
    model.route._tag === "Settings" &&
    model.route.section === section &&
    model.route.session === route.session &&
    model.route.issue === route.issue
  ) {
    return { model };
  }
  return loadSection(
    {
      ...model,
      route,
      actionFailure: null,
      ...closeSectionDialogs(model),
    },
    ctx,
  );
};

// --- Update -------------------------------------------------------------------------------------

const workspaceRevision = (model: Model): number => Remote.dataOf(model.workspace)?.revision ?? 1;

// Defaults and Reminders both edit the auto-send flag. Each sends it only when it differs from
// the confirmed value: the outbox read before a save and the write are not atomic, so a sibling
// edit queued in between must not be reverted by an untouched flag.
const autoSendChange = (
  model: Model,
  value: boolean,
): { readonly paymentTaxDocumentAutoSend?: boolean } =>
  Remote.dataOf(model.workspace)?.defaults.paymentTaxDocumentAutoSend === value
    ? {}
    : { paymentTaxDocumentAutoSend: value };

const remindersDefaults = (change: { readonly paymentTaxDocumentAutoSend?: boolean }) =>
  change.paymentTaxDocumentAutoSend === undefined ? {} : { defaults: change };

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;

const failedRead = <A>(remote: Remote.Remote<A>, seq: number, failure: Failure) => {
  const next = Remote.fail(remote, seq, failure);
  if (next === remote || remote._tag !== "Refreshing") return next;
  if (failure.tag === "Forbidden" || failure.tag === "NotFound" || failure.tag === "Unauthorized") {
    return { _tag: "Failed", seq, failure } as const;
  }
  return { _tag: "Loaded", seq, data: remote.data } as const;
};

const settleReadFailure = (
  model: Model,
  key: "workspace" | "branding",
  seq: number,
  failure: Failure,
): PageReturn<Model, Message> => {
  const remote: Remote.Remote<unknown> = model[key];
  const refreshFailures =
    remote._tag === "Refreshing" && remote.seq === seq
      ? { ...model.refreshFailures, [key]: failure }
      : model.refreshFailures;
  const isCurrent =
    (remote._tag === "Loading" || remote._tag === "Refreshing") && remote.seq === seq;
  const clearReloading =
    isCurrent &&
    (key === "branding"
      ? model.autosaveReloading === "brandingForm"
      : isWorkspaceAutosaveForm(model.autosaveReloading));
  const autosaveReloading = clearReloading ? null : model.autosaveReloading;
  return key === "workspace"
    ? {
        model: {
          ...model,
          autosaveReloading,
          refreshFailures,
          workspace: failedRead(model.workspace, seq, failure),
        },
      }
    : {
        model: {
          ...model,
          autosaveReloading,
          refreshFailures,
          branding: failedRead(model.branding, seq, failure),
        },
      };
};

const gotBankAccounts = (
  model: Model,
  seq: number,
  items: ReadonlyArray<BankAccount>,
): PageReturn<Model, Message> => {
  const next = Remote.succeed(model.bankAccounts, seq, items);
  return next === model.bankAccounts
    ? { model }
    : { model: reconcileReloadedBank({ ...model, bankAccounts: next }, items) };
};

const gotSeries = (
  model: Model,
  seq: number,
  items: ReadonlyArray<NumberingSeriesView>,
): PageReturn<Model, Message> => {
  const next = Remote.succeed(model.series, seq, items);
  return next === model.series
    ? { model }
    : { model: reconcileReloadedSeries({ ...model, series: next }, items) };
};

const clearReloadingFor = (model: Model, form: AutosaveFormKey) =>
  model.autosaveReloading === form ? null : model.autosaveReloading;

const gotBranding = (
  model: Model,
  seq: number,
  data: Extract<Message, { _tag: "GotBranding" }>["data"],
): PageReturn<Model, Message> => {
  const next = Remote.succeed(model.branding, seq, data);
  if (next === model.branding) return { model };
  const reloadingBranding = model.autosaveReloading === "brandingForm";
  const loaded = {
    ...model,
    branding: next,
    refreshFailures: { ...model.refreshFailures, branding: null },
    autosaveReloading: reloadingBranding ? null : model.autosaveReloading,
  };
  if (model.branding._tag === "Refreshing" && !reloadingBranding) return { model: loaded };
  let themeChoice = "seed";
  if (data.theme === null) themeChoice = "";
  else if (data.theme._tag === "Preset") themeChoice = data.theme.id;
  const themeSeed = data.theme !== null && data.theme._tag === "Seed" ? data.theme.seed : "";
  return {
    model: {
      ...loaded,
      brandingForm: {
        ...model.brandingForm,
        pdfTemplate: data.pdfTemplate,
        accentColor: data.accentColor,
        footerText: data.footerText ?? "",
        themeChoice,
        themeSeed,
      },
    },
  };
};

const actionFormBySection = {
  issuingEntity: "entityForm",
  taxRegime: "taxForm",
  taxProfile: null,
  bankAccounts: "bankForm",
  branding: "brandingForm",
  numbering: "numberingForm",
  documentDefaults: "defaultsForm",
  reminders: "remindersForm",
  team: "teamForm",
  apiKeys: "apiKeysForm",
  notifications: null,
  connectedApps: null,
  addressBooks: null,
  importData: null,
  dangerZone: "dangerForm",
  about: null,
} as const satisfies Record<SettingsSection, keyof Model | null>;

const failedFormStates = (model: Model) => ({
  entityForm: { ...model.entityForm, lookingUpAres: false, saving: false },
  taxForm: { ...model.taxForm, saving: false },
  bankForm: { ...model.bankForm, saving: false },
  brandingForm: {
    ...model.brandingForm,
    saving: false,
    uploading: null,
    previewingPdf: false,
  },
  numberingForm: { ...model.numberingForm, saving: false },
  defaultsForm: { ...model.defaultsForm, saving: false },
  remindersForm: { ...model.remindersForm, saving: false },
  teamForm: { ...model.teamForm, inviting: false },
  apiKeysForm: { ...model.apiKeysForm, saving: false },
  dangerForm: {
    ...model.dangerForm,
    exporting: false,
    transferDialog:
      model.dangerForm.transferDialog._tag === "Submitting"
        ? ({ _tag: "Closed" } as const)
        : model.dangerForm.transferDialog,
    closing: false,
  },
});

const failAction = (
  model: Model,
  ctx: PageContext,
  failure: Failure,
  section: SettingsSection | undefined,
): PageReturn<Model, Message> => {
  const forms = failedFormStates(model);
  if (section === undefined) return { model: { ...model, ...forms, actionFailure: failure } };
  const form = actionFormBySection[section];
  const actionFailure =
    ctx.route._tag === "Settings" && ctx.route.section === section ? failure : model.actionFailure;
  if (form === null) return { model: { ...model, actionFailure } };
  return { model: { ...model, [form]: forms[form], actionFailure } };
};

const bankAndSeriesReadHandlers = (model: Model) =>
  ({
    GotBankAccounts: ({ seq, items }) => gotBankAccounts(model, seq, items),
    FailedBankAccounts: ({ seq, failure }) => ({
      model: {
        ...model,
        bankAccounts: Remote.fail(model.bankAccounts, seq, failure),
        autosaveReloading: clearReloadingFor(model, "bankForm"),
      },
    }),
    GotSeries: ({ seq, items }) => gotSeries(model, seq, items),
    FailedSeries: ({ seq, failure }) => ({
      model: {
        ...model,
        series: Remote.fail(model.series, seq, failure),
        autosaveReloading: clearReloadingFor(model, "numberingForm"),
      },
    }),
  }) satisfies Partial<UpdateHandlers>;

const gotWorkspace = (
  model: Model,
  seq: number,
  data: WorkspaceDetail,
): PageReturn<Model, Message> => {
  const next = Remote.succeed(model.workspace, seq, data);
  if (next === model.workspace) return { model };
  const reloading = isWorkspaceAutosaveForm(model.autosaveReloading)
    ? model.autosaveReloading
    : null;
  const base =
    reloading !== null
      ? resetReloadedWorkspaceForm(model, reloading, data)
      : reconcileWorkspaceForms(model, data);
  return {
    model: {
      ...base,
      workspace: next,
      refreshFailures: { ...model.refreshFailures, workspace: null },
      autosaveReloading: reloading !== null ? null : model.autosaveReloading,
    },
  };
};

const pageHandlers = (model: Model, ctx: PageContext) =>
  ({
    OpenedSection: ({ section }) => openSection(model, ctx, section),
    GotWorkspace: ({ seq, data }) => gotWorkspace(model, seq, data),
    FailedWorkspace: ({ seq, failure }) => settleReadFailure(model, "workspace", seq, failure),
    ...bankAndSeriesReadHandlers(model),
    GotBranding: ({ seq, data }) => gotBranding(model, seq, data),
    FailedBranding: ({ seq, failure }) => settleReadFailure(model, "branding", seq, failure),
    GotMembers: ({ seq, items }) => ({
      model: { ...model, members: Remote.succeed(model.members, seq, items) },
    }),
    FailedMembers: ({ seq, failure }) => ({
      model: { ...model, members: Remote.fail(model.members, seq, failure) },
    }),
    GotInvitations: ({ seq, items }) => ({
      model: { ...model, invitations: Remote.succeed(model.invitations, seq, items) },
    }),
    FailedInvitations: ({ seq, failure }) => ({
      model: { ...model, invitations: Remote.fail(model.invitations, seq, failure) },
    }),
    GotApiKeys: ({ seq, items }) => ({
      model: { ...model, apiKeys: Remote.succeed(model.apiKeys, seq, items) },
    }),
    FailedApiKeys: ({ seq, failure }) => ({
      model: { ...model, apiKeys: Remote.fail(model.apiKeys, seq, failure) },
    }),
    GotConnectedApps: ({ seq, items }) => ({
      model: { ...model, connectedApps: Remote.succeed(model.connectedApps, seq, items) },
    }),
    FailedConnectedApps: ({ seq, failure }) => ({
      model: { ...model, connectedApps: Remote.fail(model.connectedApps, seq, failure) },
    }),
    FailedAction: ({ failure, section }) => failAction(model, ctx, failure, section),

    ClickedRetry: () => loadSection(model, ctx),
  }) satisfies Partial<UpdateHandlers>;

const handleGotPending = (
  model: Model,
  seq: number,
  pending: ReadonlyArray<PendingEdit> | null,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  if (seq !== model.pendingSeq || pending === null) return { model };
  let next: Model = { ...model, pending };
  const commands: Array<PageCommand<Message>> = [];
  for (const form of ["brandingForm", "defaultsForm", "remindersForm"] as const) {
    const step = Autosave.pendingChanged(next[form].autosave, settingsAutosaveGate(next, form));
    next = withFormAutosave(next, form, step.state);
    if (wsId !== undefined) {
      commands.push(...autosaveCommands(step.directive, settingsAutosaveRun(next, form, wsId)));
    }
  }
  const feedStep = reconcileBankMailFeedPending({ model: next, pending, wsId });
  return {
    model: feedStep.model,
    commands: [...commands, ...(feedStep.commands ?? [])],
  };
};

const issuingEntityHandlers = (
  model: Model,
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    ChangedEntityField: ({ field, value }) =>
      editSettingsForm(
        { ...model, entityForm: { ...model.entityForm, [field]: value } },
        "entityForm",
        wsId,
        "text",
      ),
    PastedEntityAddress: ({ street, city, postalCode, country }) =>
      canEditSettings(ctx)
        ? editSettingsForm(
            {
              ...model,
              entityForm: { ...model.entityForm, street, city, postalCode, country },
            },
            "entityForm",
            wsId,
            "text",
          )
        : { model },
    ClickedAresLookup: () => {
      const ico = Str.replace(/\s+/g, "")(model.entityForm.ico);
      if (ico === "") return { model };
      return {
        model: {
          ...model,
          entityForm: { ...model.entityForm, lookingUpAres: true },
          actionFailure: null,
        },
        commands: [cmdLookupAres(ico)],
      };
    },
    GotAresResult: ({ result }) => {
      const updated: Model = {
        ...model,
        entityForm: {
          ...model.entityForm,
          lookingUpAres: false,
          name: result.name,
          ico: result.ico,
          dic: result.dic ?? "",
          legalForm: result.legalForm,
          registerEntry: result.registerEntry ?? "",
          street: result.address.street,
          city: result.address.city,
          postalCode: result.address.postalCode,
          country: result.address.country,
        },
      };
      const edited = editSettingsForm(updated, "entityForm", wsId, "discrete");
      return { ...edited, outMessage: Intent_.toast(sCopy(ctx.locale, "entity.aresLoaded")) };
    },
    ClickedSaveEntity: () => {
      if (wsId === undefined || isAwaitingRevision(model, "workspace")) return { model };
      const f = model.entityForm;
      return {
        model: {
          ...model,
          entityForm: { ...f, saving: true },
          actionFailure: null,
        },
        commands: [
          cmdUpdateIssuingEntity(wsId, workspaceRevision(model), {
            name: Str.trim(f.name),
            ico: Str.trim(f.ico) || null,
            dic: Str.trim(f.dic) || null,
            legalForm: Str.trim(f.legalForm) || null,
            registerEntry: Str.trim(f.registerEntry) || null,
            address: {
              street: Str.trim(f.street),
              city: Str.trim(f.city),
              postalCode: Str.trim(f.postalCode),
              country: Str.trim(f.country) || "CZ",
            },
            email: Str.trim(f.email) || null,
            phone: Str.trim(f.phone) || null,
            web: Str.trim(f.web) || null,
          }),
        ],
      };
    },
    SavedWorkspace: ({ data, submitted }) => ({
      ...rereadPending(
        {
          ...reconcileWorkspaceForms(model, data, submitted),
          workspace: { _tag: "Loaded", seq: Remote.seqOf(model.workspace) + 1, data },
          refreshFailures: { ...model.refreshFailures, workspace: null },
        },
        wsId,
      ),
      outMessage: Intent_.toast(t.t("common.toast.saved")),
    }),
    QueuedWorkspace: ({ edit, form }) => ({
      ...rereadPending(
        { ...model, [form]: { ...model[form], saving: false }, pending: [...model.pending, edit] },
        wsId,
      ),
      outMessage: Intent_.toast(pendingLabels(ctx.locale).label),
    }),
    GotPending: ({ seq, pending }) => handleGotPending(model, seq, pending, wsId),
    SaveBlocked: (blocked) => saveBlocked(model, ctx, blocked),
  }) satisfies Partial<UpdateHandlers>;

const BLOCKED_FORM_KIND = {
  defaultsForm: "workspace.updateSettings",
  remindersForm: "workspace.updateSettings",
  brandingForm: "branding.updateBranding",
} as const;

// The form keeps its input; the fresh read also drops any older outbox read in flight.
const saveBlocked = (
  model: Model,
  ctx: PageContext,
  { form, pending }: Extract<Message, { readonly _tag: "SaveBlocked" }>,
): PageReturn<Model, Message> => {
  const notice = blockedNotice(pending, BLOCKED_FORM_KIND[form]) ?? "pending.saveBlocked";
  return {
    model: {
      ...model,
      [form]: { ...model[form], saving: false },
      pending,
      pendingSeq: model.pendingSeq + 1,
    },
    outMessage: Intent_.toast(sCopy(ctx.locale, notice)),
  };
};

const taxRegimeHandlers = (model: Model, wsId: WorkspaceId | undefined) =>
  ({
    ChangedTaxRegime: ({ regime }) =>
      editSettingsForm(
        { ...model, taxForm: { ...model.taxForm, nextRegime: regime } },
        "taxForm",
        wsId,
        "discrete",
      ),
    ChangedTaxEffectiveFrom: ({ value }) =>
      editSettingsForm(
        { ...model, taxForm: { ...model.taxForm, effectiveFrom: value } },
        "taxForm",
        wsId,
        "text",
      ),
  }) satisfies Partial<UpdateHandlers>;

const bankAccountRemovalHandlers = (
  model: Model,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    ClickedAskRemoveBank: ({ id }) => ({
      model: { ...model, bankForm: { ...model.bankForm, removingId: id, replacementId: "" } },
    }),
    ChangedBankReplacement: ({ value }) => ({
      model: { ...model, bankForm: { ...model.bankForm, replacementId: value } },
    }),
    ClickedCancelRemoveBank: () => ({
      model: { ...model, bankForm: { ...model.bankForm, removingId: null, replacementId: "" } },
    }),
    ClickedConfirmRemoveBank: () => {
      if (wsId === undefined || model.bankForm.removingId === null) return { model };
      const removingId = model.bankForm.removingId;
      const found = Option.getOrUndefined(
        Arr.findFirst(Remote.dataOf(model.bankAccounts) ?? [], (b) => b.id === removingId),
      );
      if (found === undefined) return { model };
      const replacement =
        model.bankForm.replacementId !== ""
          ? BankAccountId.make(model.bankForm.replacementId)
          : undefined;
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdRemoveBankAccount(wsId, removingId, found.revision, replacement)],
      };
    },
    RemovedBank: ({ id, replacement }) => {
      const existing = Remote.dataOf(model.bankAccounts) ?? [];
      const promote = Arr.some(existing, (account) => account.id === id && account.isDefault);
      return {
        model: {
          ...model,
          bankAccounts: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.bankAccounts) + 1,
            data: Arr.map(
              Arr.filter(existing, (account) => account.id !== id),
              (account) =>
                promote && account.id === replacement ? { ...account, isDefault: true } : account,
            ),
          },
          bankForm: { ...model.bankForm, removingId: null, replacementId: "" },
          bankMailFeedPanel: closeRemovedBankFeedPanel({
            panel: model.bankMailFeedPanel,
            bankAccountId: id,
          }),
        },
        outMessage: Intent_.toast(t.t("common.toast.deleted")),
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const replaceBankAccount = (existing: BankAccount, item: BankAccount): BankAccount => {
  if (existing.id === item.id) return item;
  if (item.isDefault && existing.currency === item.currency) {
    return { ...existing, isDefault: false };
  }
  return existing;
};

const upsertBankAccount = (
  existing: ReadonlyArray<BankAccount>,
  item: BankAccount,
): ReadonlyArray<BankAccount> => {
  const exists = Arr.some(existing, (b) => b.id === item.id);
  if (exists) return Arr.map(existing, (b) => replaceBankAccount(b, item));
  const prior = item.isDefault
    ? Arr.map(existing, (b) => (b.currency === item.currency ? { ...b, isDefault: false } : b))
    : existing;
  return [...prior, item];
};

const nextBankFormDefault = (form: Model["bankForm"], item: BankAccount): boolean => {
  if (form.editingId === item.id) return item.isDefault;
  if (item.isDefault && form.currency === item.currency) return false;
  return form.isDefault;
};

const applyBankDefault = (
  accounts: ReadonlyArray<BankAccount>,
  defaultId: BankAccountId | null,
  currency: CurrencyCode,
): ReadonlyArray<BankAccount> =>
  Arr.map(accounts, (b) => (b.currency === currency ? { ...b, isDefault: b.id === defaultId } : b));

const mapBankAccounts = (
  remote: Model["bankAccounts"],
  f: (accounts: ReadonlyArray<BankAccount>) => ReadonlyArray<BankAccount>,
): Model["bankAccounts"] =>
  remote._tag === "Loaded" || remote._tag === "Refreshing"
    ? { ...remote, data: f(remote.data) }
    : remote;

const syncBankFormDefault = (
  f: Model["bankForm"],
  defaultId: BankAccountId | null,
  currency: CurrencyCode,
): Model["bankForm"] =>
  f.editingId === null || f.currency !== currency
    ? f
    : { ...f, isDefault: f.editingId === defaultId };

const makeBankDefault = (
  model: Model,
  id: BankAccountId,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  if (wsId === undefined) return { model };
  const accounts = Remote.dataOf(model.bankAccounts) ?? [];
  const found = Option.getOrUndefined(Arr.findFirst(accounts, (b) => b.id === id));
  if (found === undefined || found.isDefault) return { model };
  const previousDefaultId = Option.match(
    Arr.findFirst(accounts, (b) => b.currency === found.currency && b.isDefault),
    { onNone: () => null, onSome: (b) => b.id },
  );
  return {
    model: {
      ...model,
      actionFailure: null,
      bankAccounts: mapBankAccounts(model.bankAccounts, (list) =>
        applyBankDefault(list, found.id, found.currency),
      ),
      bankForm: syncBankFormDefault(model.bankForm, found.id, found.currency),
    },
    commands: [cmdMakeBankDefault(wsId, found, previousDefaultId)],
  };
};

const revertBankDefault = (
  model: Model,
  id: BankAccountId,
  currency: CurrencyCode,
  previousDefaultId: BankAccountId | null,
  failure: Failure,
): PageReturn<Model, Message> => {
  const accounts = Remote.dataOf(model.bankAccounts);
  const stillPending =
    accounts !== undefined &&
    Arr.some(accounts, (b) => b.id === id && b.currency === currency && b.isDefault);
  return {
    model: {
      ...model,
      bankAccounts: stillPending
        ? mapBankAccounts(model.bankAccounts, (list) =>
            applyBankDefault(list, previousDefaultId, currency),
          )
        : model.bankAccounts,
      bankForm: stillPending
        ? syncBankFormDefault(model.bankForm, previousDefaultId, currency)
        : model.bankForm,
      actionFailure: failure,
    },
  };
};

const savedBankAccount = (
  model: Model,
  item: BankAccount,
  t: ReturnType<typeof translator>,
  silent?: boolean,
): PageReturn<Model, Message> => {
  const next = upsertBankAccount(Remote.dataOf(model.bankAccounts) ?? [], item);
  const f = model.bankForm;
  const bankForm =
    f.editingId === null
      ? {
          ...f,
          editingId: null,
          name: "",
          iban: "",
          bic: "",
          isDefault: false,
          saving: false,
          autosave: Autosave.reloaded(f.autosave),
        }
      : {
          ...f,
          isDefault: nextBankFormDefault(f, item),
          saving: false,
        };
  const nextModel: Model = {
    ...model,
    bankAccounts: { _tag: "Loaded", seq: Remote.seqOf(model.bankAccounts) + 1, data: next },
    bankForm,
  };
  return silent === true
    ? { model: nextModel }
    : { model: nextModel, outMessage: Intent_.toast(t.t("common.toast.saved")) };
};

const saveBankAccountFromForm = (model: Model, wsId: WorkspaceId | undefined) => {
  const f = model.bankForm;
  if (wsId === undefined || f.editingId !== null || Str.trim(f.iban) === "") return { model };
  return {
    model: { ...model, bankForm: { ...f, saving: true }, actionFailure: null },
    commands: [
      cmdSaveBankAccount(wsId, null, {
        name: Str.trim(f.name) || null,
        iban: Str.toUpperCase(Str.replace(/\s+/g, "")(f.iban)),
        bic: Str.trim(f.bic) || null,
        currency: CurrencyCode.make(f.currency),
        isDefault: f.isDefault,
      }),
    ],
  };
};

const editBankForm = (
  model: Model,
  bankForm: Model["bankForm"],
  wsId: WorkspaceId | undefined,
  input: AutosaveInput,
): PageReturn<Model, Message> => {
  const next: Model = { ...model, bankForm };
  return bankForm.editingId === null
    ? { model: next }
    : editSettingsForm(next, "bankForm", wsId, input);
};

const bankAccountHandlers = (
  model: Model,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    ChangedBankField: ({ field, value }) =>
      editBankForm(model, { ...model.bankForm, [field]: value }, wsId, "text"),
    ChangedBankCurrency: ({ currency }) =>
      editBankForm(model, { ...model.bankForm, currency }, wsId, "discrete"),
    ToggledBankDefault: ({ checked }) =>
      editBankForm(model, { ...model.bankForm, isDefault: checked }, wsId, "discrete"),
    ClickedEditBank: ({ id }) => {
      const found = Option.getOrUndefined(
        Arr.findFirst(Remote.dataOf(model.bankAccounts) ?? [], (b) => b.id === id),
      );
      if (found === undefined) return { model };
      const flushed = flushBeforeSwitch(model, "bankForm", wsId);
      return {
        model: {
          ...model,
          bankForm: {
            ...model.bankForm,
            editingId: found.id,
            name: found.name ?? "",
            iban: found.iban,
            bic: found.bic ?? "",
            currency: found.currency,
            isDefault: found.isDefault,
            autosave: flushed.autosave,
          },
        },
        commands: flushed.commands,
      };
    },
    ClickedNewBank: () => {
      const flushed = flushBeforeSwitch(model, "bankForm", wsId);
      return {
        model: {
          ...model,
          bankForm: {
            ...model.bankForm,
            editingId: null,
            name: "",
            iban: "",
            bic: "",
            currency: CurrencyCode.make("CZK"),
            isDefault: false,
            autosave: flushed.autosave,
          },
        },
        commands: flushed.commands,
      };
    },
    ClickedSaveBank: () => saveBankAccountFromForm(model, wsId),
    SavedBank: ({ item, silent }) => savedBankAccount(model, item, t, silent),
    ClickedMakeBankDefault: ({ id }) => makeBankDefault(model, id, wsId),
    FailedMakeBankDefault: ({ id, currency, previousDefaultId, failure }) =>
      revertBankDefault(model, id, currency, previousDefaultId, failure),
    ...bankAccountRemovalHandlers(model, t, wsId),
  }) satisfies Partial<UpdateHandlers>;

const brandingAccentColor = (value: string): string => {
  const color = Str.trim(value);
  return Theme.isHex(color) ? color : "#111111";
};

const brandingSaveHandlers = (
  model: Model,
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    ClickedSaveBranding: () => {
      if (wsId === undefined || isAwaitingRevision(model, "branding")) return { model };
      const f = model.brandingForm;
      let theme: ThemeSource | null = null;
      if (f.themeChoice === "seed") {
        const hex = Str.toUpperCase(Str.trim(f.themeSeed));
        if (Theme.isHex(hex)) theme = { _tag: "Seed", seed: hex };
      } else if (Schema.is(ThemePresetId)(f.themeChoice)) {
        theme = { _tag: "Preset", id: f.themeChoice };
      }
      return {
        model: { ...model, brandingForm: { ...f, saving: true }, actionFailure: null },
        commands: [
          cmdUpdateBranding(
            wsId,
            Remote.dataOf(model.branding)?.revision ?? 1,
            {
              pdfTemplate: f.pdfTemplate,
              accentColor: brandingAccentColor(f.accentColor),
              footerText: Str.trim(f.footerText) || null,
              theme,
            },
            model.pending,
          ),
        ],
      };
    },
    SavedBranding: ({ data }) => ({
      ...rereadPending(
        {
          ...model,
          branding: { _tag: "Loaded", seq: Remote.seqOf(model.branding) + 1, data },
          refreshFailures: { ...model.refreshFailures, branding: null },
          brandingForm: { ...model.brandingForm, saving: false },
        },
        wsId,
      ),
      outMessage: Intent_.toast(t.t("common.toast.saved")),
    }),
    QueuedBranding: ({ edit }) => ({
      ...rereadPending(
        {
          ...model,
          brandingForm: { ...model.brandingForm, saving: false },
          pending: [...model.pending, edit],
        },
        wsId,
      ),
      outMessage: Intent_.toast(pendingLabels(ctx.locale).label),
    }),
    ClickedPreviewPdf: () => {
      if (wsId === undefined) return { model };
      const f = model.brandingForm;
      return {
        model: { ...model, brandingForm: { ...f, previewingPdf: true }, actionFailure: null },
        commands: [
          cmdPreviewPdf(
            wsId,
            f.pdfTemplate,
            brandingAccentColor(f.accentColor),
            Str.trim(f.footerText) || null,
            f.previewLocale,
          ),
        ],
      };
    },
    FinishedPreviewPdf: () => ({
      model: { ...model, brandingForm: { ...model.brandingForm, previewingPdf: false } },
      outMessage: Intent_.toast(sCopy(ctx.locale, "branding.previewReady")),
    }),
  }) satisfies Partial<UpdateHandlers>;

/** Applies a fetch result only while its slot still waits for that exact image. */
const settleBrandingImage = (
  model: Model,
  kind: BrandingImageKind,
  sha256: string,
  slot: BrandingImageSlot,
): PageReturn<Model, Message> => {
  const current = model.brandingImages[kind];
  if (current._tag !== "Loading" || current.sha256 !== sha256) return { model };
  return { model: { ...model, brandingImages: { ...model.brandingImages, [kind]: slot } } };
};

const storedImageRef = (model: Model, kind: BrandingImageKind): ImageRef | null | undefined => {
  const branding = Remote.dataOf(model.branding);
  if (branding !== undefined) return branding[kind];
  return Remote.dataOf(model.workspace)?.branding[kind];
};

/**
 * Keeps each image slot in step with the stored ref: a new sha256 starts a fetch,
 * a null ref empties the slot, and an unloaded ref leaves the slot alone.
 */
const syncBrandingImages = (
  result: PageReturn<Model, Message>,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  const route = result.model.route;
  if (wsId === undefined || route._tag !== "Settings" || route.section !== "branding")
    return result;
  const commands: Array<PageCommand<Message>> = [];
  let images = result.model.brandingImages;
  for (const kind of BRANDING_IMAGE_KINDS) {
    const ref = storedImageRef(result.model, kind);
    const slot = images[kind];
    if (ref === undefined) continue;
    if (ref === null) {
      if (slot._tag !== "Empty") images = { ...images, [kind]: { _tag: "Empty" } };
      continue;
    }
    if (slot._tag !== "Empty" && slot.sha256 === ref.sha256) continue;
    images = { ...images, [kind]: { _tag: "Loading", sha256: ref.sha256 } };
    commands.push(cmdLoadBrandingImage(wsId, kind, ref));
  }
  if (images === result.model.brandingImages) return result;
  return {
    ...result,
    model: { ...result.model, brandingImages: images },
    commands: [...(result.commands ?? []), ...commands],
  };
};

const brandingImageHandlers = (
  model: Model,
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    SelectedBrandingImage: ({ kind, file }) => {
      if (wsId === undefined) return { model };
      return {
        model: {
          ...model,
          brandingForm: { ...model.brandingForm, uploading: kind },
          actionFailure: null,
        },
        commands: [cmdUploadBrandingImage(wsId, kind, file)],
      };
    },
    UploadedBrandingImage: ({ kind, ref }) => {
      const current = Remote.dataOf(model.branding);
      return {
        model: {
          ...model,
          brandingForm: { ...model.brandingForm, uploading: null },
          branding:
            current === undefined
              ? model.branding
              : {
                  _tag: "Loaded",
                  seq: Remote.seqOf(model.branding) + 1,
                  data: { ...current, [kind]: ref },
                },
        },
        outMessage: Intent_.toast(
          sCopy(ctx.locale, kind === "logo" ? "branding.logoUploaded" : "branding.stampUploaded"),
        ),
      };
    },
    GotBrandingImage: ({ kind, sha256, src }) =>
      settleBrandingImage(model, kind, sha256, { _tag: "Ready", sha256, src }),
    FailedBrandingImage: ({ kind, sha256 }) =>
      settleBrandingImage(model, kind, sha256, { _tag: "Failed", sha256 }),
    ClickedRetryBrandingImage: ({ kind }) => {
      const slot = model.brandingImages[kind];
      const ref = storedImageRef(model, kind);
      if (wsId === undefined || slot._tag !== "Failed" || ref === null || ref === undefined)
        return { model };
      return {
        model: {
          ...model,
          brandingImages: {
            ...model.brandingImages,
            [kind]: { _tag: "Loading", sha256: slot.sha256 },
          },
        },
        commands: [
          cmdLoadBrandingImage(wsId, kind, { sha256: slot.sha256, contentType: ref.contentType }),
        ],
      };
    },
    ClickedRemoveBrandingImage: ({ kind }) => {
      if (wsId === undefined) return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdRemoveBrandingImage(wsId, kind)],
      };
    },
    RemovedBrandingImage: ({ kind }) => {
      const current = Remote.dataOf(model.branding);
      return {
        model: {
          ...model,
          branding:
            current === undefined
              ? model.branding
              : {
                  _tag: "Loaded",
                  seq: Remote.seqOf(model.branding) + 1,
                  data: { ...current, [kind]: null },
                },
        },
        outMessage: Intent_.toast(t.t("common.toast.deleted")),
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const brandingHandlers = (
  model: Model,
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    SelectedPdfTemplate: ({ template }) =>
      editSettingsForm(
        { ...model, brandingForm: { ...model.brandingForm, pdfTemplate: template } },
        "brandingForm",
        wsId,
        "discrete",
      ),
    ChangedAccentColor: ({ value }) =>
      editSettingsForm(
        { ...model, brandingForm: { ...model.brandingForm, accentColor: value } },
        "brandingForm",
        wsId,
        "text",
      ),
    ChangedFooterText: ({ value }) =>
      editSettingsForm(
        { ...model, brandingForm: { ...model.brandingForm, footerText: value } },
        "brandingForm",
        wsId,
        "text",
      ),
    SelectedWorkspaceTheme: ({ choice }) =>
      editSettingsForm(
        { ...model, brandingForm: { ...model.brandingForm, themeChoice: choice } },
        "brandingForm",
        wsId,
        "discrete",
      ),
    ChangedWorkspaceThemeSeed: ({ value }) =>
      editSettingsForm(
        {
          ...model,
          brandingForm: { ...model.brandingForm, themeChoice: "seed", themeSeed: value },
        },
        "brandingForm",
        wsId,
        "text",
      ),
    SelectedPreviewLocale: ({ locale }) => ({
      model: { ...model, brandingForm: { ...model.brandingForm, previewLocale: locale } },
    }),
    ...brandingImageHandlers(model, ctx, t, wsId),
    ...brandingSaveHandlers(model, ctx, t, wsId),
  }) satisfies Partial<UpdateHandlers>;

const replaceSeries = (
  existing: NumberingSeriesView,
  item: NumberingSeriesView,
): NumberingSeriesView => {
  if (existing.id === item.id) return item;
  if (item.isDefault && existing.kind === item.kind) return { ...existing, isDefault: false };
  return existing;
};

const upsertSeries = (
  existing: ReadonlyArray<NumberingSeriesView>,
  item: NumberingSeriesView,
): ReadonlyArray<NumberingSeriesView> => {
  const exists = Arr.some(existing, (s) => s.id === item.id);
  if (exists) return Arr.map(existing, (s) => replaceSeries(s, item));
  const prior = item.isDefault
    ? Arr.map(existing, (s) => (s.kind === item.kind ? { ...s, isDefault: false } : s))
    : existing;
  return [...prior, item];
};

const nextNumberingFormDefault = (
  form: Model["numberingForm"],
  item: NumberingSeriesView,
): boolean => {
  if (form.editingId === item.id) return item.isDefault;
  if (item.isDefault && form.kind === item.kind) return false;
  return form.isDefault;
};

const saveNumberingSeriesHandlers = (
  model: Model,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    ClickedSaveSeries: () => {
      if (wsId === undefined) return { model };
      const f = model.numberingForm;
      if (f.editingId !== null || Str.trim(f.name) === "" || Str.trim(f.pattern) === "") {
        return { model };
      }
      const parsedNext = Number.parseInt(f.nextNumber, 10);
      const nextNumber =
        Number.isInteger(parsedNext) && parsedNext >= 1 ? { nextNumber: parsedNext } : undefined;
      return {
        model: { ...model, numberingForm: { ...f, saving: true }, actionFailure: null },
        commands: [
          cmdSaveSeries(wsId, null, {
            kind: f.kind,
            name: Str.trim(f.name),
            pattern: Str.trim(f.pattern),
            ...nextNumber,
            isDefault: f.isDefault,
          }),
        ],
      };
    },
    SavedSeries: ({ item }) => {
      const next = upsertSeries(Remote.dataOf(model.series) ?? [], item);
      const f = model.numberingForm;
      const numberingForm =
        f.editingId === null
          ? {
              ...f,
              editingId: null,
              name: "",
              pattern: "YYYY-NNNN",
              nextNumber: "1",
              isDefault: false,
              saving: false,
              autosave: Autosave.reloaded(f.autosave),
            }
          : {
              ...f,
              isDefault: nextNumberingFormDefault(f, item),
              saving: false,
            };
      return {
        model: {
          ...model,
          series: { _tag: "Loaded", seq: Remote.seqOf(model.series) + 1, data: next },
          numberingForm,
        },
        outMessage: Intent_.toast(t.t("common.toast.saved")),
      };
    },
    ClickedMakeSeriesDefault: ({ id }) => {
      if (wsId === undefined) return { model };
      const found = Option.getOrUndefined(
        Arr.findFirst(Remote.dataOf(model.series) ?? [], (s) => s.id === id),
      );
      if (found === undefined) return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [
          cmdSaveSeries(wsId, found.id, {
            kind: found.kind,
            name: found.name,
            pattern: found.pattern,
            isDefault: true,
          }),
        ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const editNumberingForm = (
  model: Model,
  numberingForm: Model["numberingForm"],
  wsId: WorkspaceId | undefined,
  input: AutosaveInput,
): PageReturn<Model, Message> => {
  const next: Model = { ...model, numberingForm };
  return numberingForm.editingId === null
    ? { model: next }
    : editSettingsForm(next, "numberingForm", wsId, input);
};

const numberingHandlers = (
  model: Model,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    ChangedSeriesKind: ({ kind }) => ({
      model: { ...model, numberingForm: { ...model.numberingForm, kind } },
    }),
    ChangedSeriesField: ({ field, value }) =>
      editNumberingForm(model, { ...model.numberingForm, [field]: value }, wsId, "text"),
    ClickedInsertToken: ({ token }) =>
      editNumberingForm(
        model,
        { ...model.numberingForm, pattern: `${model.numberingForm.pattern}${token}` },
        wsId,
        "discrete",
      ),
    ToggledSeriesDefault: ({ checked }) =>
      editNumberingForm(model, { ...model.numberingForm, isDefault: checked }, wsId, "discrete"),
    ClickedEditSeries: ({ id }) => {
      const found = Option.getOrUndefined(
        Arr.findFirst(Remote.dataOf(model.series) ?? [], (s) => s.id === id),
      );
      if (found === undefined) return { model };
      const flushed = flushBeforeSwitch(model, "numberingForm", wsId);
      return {
        model: {
          ...model,
          numberingForm: {
            ...model.numberingForm,
            editingId: found.id,
            kind: found.kind,
            name: found.name,
            pattern: found.pattern,
            nextNumber: String(found.nextCounter),
            isDefault: found.isDefault,
            autosave: flushed.autosave,
          },
        },
        commands: flushed.commands,
      };
    },
    ClickedNewSeries: () => {
      const flushed = flushBeforeSwitch(model, "numberingForm", wsId);
      return {
        model: {
          ...model,
          numberingForm: {
            ...model.numberingForm,
            editingId: null,
            name: "",
            pattern: "YYYY-NNNN",
            nextNumber: "1",
            isDefault: false,
            autosave: flushed.autosave,
          },
        },
        commands: flushed.commands,
      };
    },
    ...saveNumberingSeriesHandlers(model, t, wsId),
  }) satisfies Partial<UpdateHandlers>;

const documentDefaultsHandlers = (model: Model, wsId: WorkspaceId | undefined) =>
  ({
    ChangedDefaultCurrency: ({ currency }) =>
      editSettingsForm(
        { ...model, defaultsForm: { ...model.defaultsForm, currency } },
        "defaultsForm",
        wsId,
        "discrete",
      ),
    ChangedDefaultLanguage: ({ language }) =>
      editSettingsForm(
        { ...model, defaultsForm: { ...model.defaultsForm, language } },
        "defaultsForm",
        wsId,
        "discrete",
      ),
    ChangedDefaultDueDays: ({ value }) =>
      editSettingsForm(
        { ...model, defaultsForm: { ...model.defaultsForm, dueDays: value } },
        "defaultsForm",
        wsId,
        "text",
      ),
    ChangedDefaultPaymentMethod: ({ method }) =>
      editSettingsForm(
        { ...model, defaultsForm: { ...model.defaultsForm, paymentMethod: method } },
        "defaultsForm",
        wsId,
        "discrete",
      ),
    ChangedDefaultRounding: ({ rounding }) =>
      editSettingsForm(
        { ...model, defaultsForm: { ...model.defaultsForm, paymentRounding: rounding } },
        "defaultsForm",
        wsId,
        "discrete",
      ),
    ChangedDefaultNote: ({ value }) =>
      editSettingsForm(
        { ...model, defaultsForm: { ...model.defaultsForm, defaultNote: value } },
        "defaultsForm",
        wsId,
        "text",
      ),
    ToggledDefaultAutoSendPtd: ({ checked }) =>
      editSettingsForm(
        { ...model, defaultsForm: { ...model.defaultsForm, paymentTaxDocumentAutoSend: checked } },
        "defaultsForm",
        wsId,
        "discrete",
      ),
    EditedEmailText: ({ purpose, language, patch }) => {
      const localized = model.emailTexts[purpose];
      const form: AutosaveFormKey = purpose === "reminder" ? "remindersForm" : "defaultsForm";
      return editSettingsForm(
        {
          ...model,
          emailTexts: {
            ...model.emailTexts,
            [purpose]: {
              ...localized,
              [language]: { ...localized?.[language], ...patch },
            },
          },
        },
        form,
        wsId,
        "text",
      );
    },
    ClickedSaveDefaults: () => {
      if (wsId === undefined || isAwaitingRevision(model, "workspace")) return { model };
      const f = model.defaultsForm;
      const dueDays = Math.max(0, Math.min(365, Number.parseInt(f.dueDays, 10) || 14));
      return {
        model: { ...model, defaultsForm: { ...f, saving: true }, actionFailure: null },
        commands: [
          cmdUpdateSettings(
            wsId,
            workspaceRevision(model),
            {
              emailTexts: { document: model.emailTexts.document ?? {} },
              defaults: {
                currency: f.currency,
                language: f.language,
                dueDays,
                paymentMethod: f.paymentMethod,
                paymentRounding: f.paymentRounding,
                defaultNote: Str.trim(f.defaultNote) || null,
                ...autoSendChange(model, f.paymentTaxDocumentAutoSend),
              },
            },
            "defaultsForm",
            model.pending,
          ),
        ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const remindersHandlers = (model: Model, wsId: WorkspaceId | undefined) =>
  ({
    ToggledRemindersEnabled: ({ checked }) =>
      editSettingsForm(
        { ...model, remindersForm: { ...model.remindersForm, enabled: checked } },
        "remindersForm",
        wsId,
        "discrete",
      ),
    ToggledRemindersProformas: ({ checked }) =>
      editSettingsForm(
        { ...model, remindersForm: { ...model.remindersForm, proformas: checked } },
        "remindersForm",
        wsId,
        "discrete",
      ),
    ChangedNewReminderOffset: ({ value }) => ({
      model: { ...model, remindersForm: { ...model.remindersForm, newOffset: value } },
    }),
    ClickedAddReminderOffset: () => {
      const day = Number.parseInt(model.remindersForm.newOffset, 10);
      if (!Number.isInteger(day) || day < 1 || day > 365) return { model };
      if (model.remindersForm.offsetsDays.length >= 10) return { model };
      if (model.remindersForm.offsetsDays.includes(day)) {
        return { model: { ...model, remindersForm: { ...model.remindersForm, newOffset: "" } } };
      }
      const next = [...model.remindersForm.offsetsDays, day].sort((a, b) => a - b);
      return editSettingsForm(
        { ...model, remindersForm: { ...model.remindersForm, offsetsDays: next, newOffset: "" } },
        "remindersForm",
        wsId,
        "discrete",
      );
    },
    ClickedRemoveReminderOffset: ({ day }) =>
      editSettingsForm(
        {
          ...model,
          remindersForm: {
            ...model.remindersForm,
            offsetsDays: Arr.filter(model.remindersForm.offsetsDays, (d) => d !== day),
          },
        },
        "remindersForm",
        wsId,
        "discrete",
      ),
    ToggledRemindersAutoSendPtd: ({ checked }) =>
      editSettingsForm(
        {
          ...model,
          remindersForm: { ...model.remindersForm, paymentTaxDocumentAutoSend: checked },
        },
        "remindersForm",
        wsId,
        "discrete",
      ),
    ClickedSaveReminders: () => {
      if (wsId === undefined || isAwaitingRevision(model, "workspace")) return { model };
      const f = model.remindersForm;
      return {
        model: { ...model, remindersForm: { ...f, saving: true }, actionFailure: null },
        commands: [
          cmdUpdateSettings(
            wsId,
            workspaceRevision(model),
            {
              emailTexts: { reminder: model.emailTexts.reminder ?? {} },
              reminderPolicy: {
                enabled: f.enabled,
                proformas: f.proformas,
                offsetsDays: [...f.offsetsDays],
              },
              ...remindersDefaults(autoSendChange(model, f.paymentTaxDocumentAutoSend)),
            },
            "remindersForm",
            model.pending,
          ),
        ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const teamMembershipHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) =>
  ({
    ChangedMemberRole: ({ userId, role }) => {
      if (wsId === undefined) return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdSetMemberRole(wsId, userId, role)],
      };
    },
    UpdatedMemberRole: ({ userId, role }) => {
      const existing = Remote.dataOf(model.members) ?? [];
      return {
        model: {
          ...model,
          members: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.members) + 1,
            data: Arr.map(existing, (m) => (m.userId === userId ? { ...m, role } : m)),
          },
        },
        outMessage: Intent_.toast(sCopy(ctx.locale, "team.roleChanged")),
      };
    },
    ClickedAskRemoveMember: ({ userId }) => ({
      model: {
        ...model,
        teamForm: { ...model.teamForm, dialog: { _tag: "ConfirmRemoveMember", userId } },
      },
    }),
    ClickedCancelRemoveMember: () => ({
      model: { ...model, teamForm: { ...model.teamForm, dialog: { _tag: "Closed" } } },
    }),
    ClickedConfirmRemoveMember: () => {
      if (wsId === undefined || model.teamForm.dialog._tag !== "ConfirmRemoveMember")
        return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdRemoveMember(wsId, model.teamForm.dialog.userId)],
      };
    },
    RemovedMember: ({ userId }) => {
      const existing = Remote.dataOf(model.members) ?? [];
      return {
        model: {
          ...model,
          members: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.members) + 1,
            data: Arr.filter(existing, (m) => m.userId !== userId),
          },
          teamForm: { ...model.teamForm, dialog: { _tag: "Closed" } },
        },
        outMessage: Intent_.toast(sCopy(ctx.locale, "team.memberRemoved")),
      };
    },
    ClickedAskLeave: () => ({
      model: { ...model, teamForm: { ...model.teamForm, dialog: { _tag: "ConfirmLeave" } } },
    }),
    ClickedCancelLeave: () => ({
      model: { ...model, teamForm: { ...model.teamForm, dialog: { _tag: "Closed" } } },
    }),
    ClickedConfirmLeave: () => {
      if (wsId === undefined) return { model };
      return {
        model: {
          ...model,
          teamForm: { ...model.teamForm, dialog: { _tag: "Closed" } },
          actionFailure: null,
        },
        commands: [cmdLeaveWorkspace(wsId)],
      };
    },
    LeftWorkspace: () => ({
      model,
      outMessage: Intent_.reloadSession(),
    }),
  }) satisfies Partial<UpdateHandlers>;

const teamHandlers = (
  model: Model,
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  wsId: WorkspaceId | undefined,
) =>
  ({
    ChangedInviteEmail: ({ value }) => ({
      model: { ...model, teamForm: { ...model.teamForm, inviteEmail: value } },
    }),
    ChangedInviteRole: ({ role }) => ({
      model: { ...model, teamForm: { ...model.teamForm, inviteRole: role } },
    }),
    ClickedSendInvite: () => {
      if (wsId === undefined || !Str.includes("@")(model.teamForm.inviteEmail)) return { model };
      return {
        model: {
          ...model,
          teamForm: { ...model.teamForm, inviting: true },
          actionFailure: null,
        },
        commands: [
          cmdInviteMember(wsId, Str.trim(model.teamForm.inviteEmail), model.teamForm.inviteRole),
        ],
      };
    },
    SentInvite: ({ item }) => {
      const existing = Remote.dataOf(model.invitations) ?? [];
      return {
        model: {
          ...model,
          invitations: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.invitations) + 1,
            data: [item, ...existing],
          },
          teamForm: { ...model.teamForm, inviting: false, inviteEmail: "" },
        },
        outMessage: Intent_.toast(t.t("settings.team.inviteSent", { email: item.email })),
      };
    },
    ClickedResendInvite: ({ id }) => {
      if (wsId === undefined) return { model };
      return { model: { ...model, actionFailure: null }, commands: [cmdResendInvite(wsId, id)] };
    },
    ResentInvite: () => ({
      model,
      outMessage: Intent_.toast(sCopy(ctx.locale, "team.invitationResent")),
    }),
    ClickedRevokeInvite: ({ id }) => {
      if (wsId === undefined) return { model };
      return { model: { ...model, actionFailure: null }, commands: [cmdRevokeInvite(wsId, id)] };
    },
    RevokedInvite: ({ id }) => {
      const existing = Remote.dataOf(model.invitations) ?? [];
      return {
        model: {
          ...model,
          invitations: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.invitations) + 1,
            data: Arr.filter(existing, (i) => i.id !== id),
          },
        },
        outMessage: Intent_.toast(sCopy(ctx.locale, "team.invitationRevoked")),
      };
    },
    ...teamMembershipHandlers(model, ctx, wsId),
  }) satisfies Partial<UpdateHandlers>;

const createdApiKey = (
  model: Model,
  created: Extract<Message, { _tag: "CreatedApiKey" }>["created"],
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  const next = {
    ...model,
    apiKeysForm: {
      ...model.apiKeysForm,
      creating: false,
      saving: false,
      name: "",
      expiresOn: "",
      createdSecret: created.secret,
      createdKeyName: created.key.name,
    },
  };
  if (model.apiKeys._tag === "Loaded") {
    return {
      model: {
        ...next,
        apiKeys: {
          _tag: "Loaded",
          seq: model.apiKeys.seq + 1,
          data: [
            created.key,
            ...Arr.filter(model.apiKeys.data, (key) => key.id !== created.key.id),
          ],
        },
      },
    };
  }
  if (wsId === undefined) return { model: next };
  const apiKeys = Remote.load(model.apiKeys);
  return {
    model: { ...next, apiKeys },
    commands: [cmdLoadApiKeys(wsId, Remote.seqOf(apiKeys))],
  };
};

const apiKeyHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) =>
  ({
    ClickedToggleCreateApiKey: () => ({
      model: {
        ...model,
        apiKeysForm: {
          ...model.apiKeysForm,
          creating: !model.apiKeysForm.creating,
          name: "",
          expiresOn: "",
        },
      },
    }),
    ChangedApiKeyName: ({ value }) => ({
      model: { ...model, apiKeysForm: { ...model.apiKeysForm, name: value } },
    }),
    ChangedApiKeyExpires: ({ value }) => ({
      model: { ...model, apiKeysForm: { ...model.apiKeysForm, expiresOn: value } },
    }),
    SelectedApiKeyPreset: ({ preset }) => {
      const next = ViewModels.ScopePicker.choosePreset(scopePickerFromModel(model, ctx), preset);
      return {
        model: {
          ...model,
          apiKeysForm: {
            ...model.apiKeysForm,
            accessMode: next.mode,
            selectedScopes: [...ViewModels.effectiveScopes(next)],
          },
        },
      };
    },
    SelectedApiKeyCustom: () => {
      const next = ViewModels.ScopePicker.chooseCustom(scopePickerFromModel(model, ctx));
      return {
        model: {
          ...model,
          apiKeysForm: {
            ...model.apiKeysForm,
            accessMode: next.mode,
            selectedScopes: [...ViewModels.effectiveScopes(next)],
          },
        },
      };
    },
    ToggledApiKeyScope: ({ scope }) => {
      const next = ViewModels.ScopePicker.toggle(scopePickerFromModel(model, ctx), scope);
      return {
        model: {
          ...model,
          apiKeysForm: {
            ...model.apiKeysForm,
            accessMode: next.mode,
            selectedScopes: [...ViewModels.effectiveScopes(next)],
          },
        },
      };
    },
    ClickedCreateApiKey: () => {
      if (wsId === undefined || Str.trim(model.apiKeysForm.name) === "") return { model };
      const picker = scopePickerFromModel(model, ctx);
      if (Option.isNone(ViewModels.toAccessRequest(picker))) return { model };
      const expiresOn = Str.trim(model.apiKeysForm.expiresOn) || undefined;
      return {
        model: {
          ...model,
          apiKeysForm: { ...model.apiKeysForm, saving: true },
          actionFailure: null,
        },
        commands: [cmdCreateApiKey(wsId, Str.trim(model.apiKeysForm.name), expiresOn, picker)],
      };
    },
    CreatedApiKey: ({ created }) => createdApiKey(model, created, wsId),
    ClickedCopyApiKeySecret: () => {
      const secret = model.apiKeysForm.createdSecret;
      if (secret === null) return { model };
      return { model, commands: [cmdCopySecret(secret)] };
    },
    CopiedApiKeySecret: () => ({
      model,
      outMessage: Intent_.toast(sCopy(ctx.locale, "api.copied")),
    }),
    ClickedDismissApiKeySecret: () => ({
      model: {
        ...model,
        apiKeysForm: { ...model.apiKeysForm, createdSecret: null, createdKeyName: null },
      },
    }),
    ClickedAskRevokeApiKey: ({ id }) => ({
      model: { ...model, apiKeysForm: { ...model.apiKeysForm, revokingId: id } },
    }),
    ClickedCancelRevokeApiKey: () => ({
      model: { ...model, apiKeysForm: { ...model.apiKeysForm, revokingId: null } },
    }),
    ClickedConfirmRevokeApiKey: () => {
      if (wsId === undefined || model.apiKeysForm.revokingId === null) return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdRevokeApiKey(wsId, model.apiKeysForm.revokingId)],
      };
    },
    RevokedApiKey: ({ id }) => {
      const existing = Remote.dataOf(model.apiKeys) ?? [];
      return {
        model: {
          ...model,
          apiKeys: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.apiKeys) + 1,
            data: Arr.filter(existing, (k) => k.id !== id),
          },
          apiKeysForm: { ...model.apiKeysForm, revokingId: null },
        },
        outMessage: Intent_.toast(sCopy(ctx.locale, "api.revoked")),
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const connectedAppsHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) =>
  ({
    ClickedAskRevokeApp: ({ grantId }) => ({
      model: { ...model, connectedAppsForm: { revokingGrantId: grantId } },
    }),
    ClickedCancelRevokeApp: () => ({
      model: { ...model, connectedAppsForm: { revokingGrantId: null } },
    }),
    ClickedConfirmRevokeApp: () => {
      if (wsId === undefined || model.connectedAppsForm.revokingGrantId === null) return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdRevokeConnectedApp(wsId, model.connectedAppsForm.revokingGrantId)],
      };
    },
    RevokedApp: ({ grantId }) => {
      const existing = Remote.dataOf(model.connectedApps) ?? [];
      return {
        model: {
          ...model,
          connectedApps: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.connectedApps) + 1,
            data: Arr.filter(existing, (g) => g.grantId !== grantId),
          },
          connectedAppsForm: { revokingGrantId: null },
        },
        outMessage: Intent_.toast(sCopy(ctx.locale, "mcp.revoked")),
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const dangerZoneHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) =>
  ({
    ClickedStartExport: () => {
      if (wsId === undefined) return { model };
      return {
        model: {
          ...model,
          dangerForm: { ...model.dangerForm, exporting: true },
          actionFailure: null,
        },
        commands: [cmdStartExport(wsId, ctx)],
      };
    },
    StartedExport: () => ({
      model: { ...model, dangerForm: { ...model.dangerForm, exporting: false } },
      outMessage: Intent_.toast(sCopy(ctx.locale, "danger.exportStarted")),
    }),
    ChangedTransferTarget: ({ userId }) => ({
      model: { ...model, dangerForm: { ...model.dangerForm, transferToUserId: userId } },
    }),
    ClickedAskTransfer: () => ({
      model: {
        ...model,
        dangerForm: { ...model.dangerForm, transferDialog: { _tag: "Confirming" } },
      },
    }),
    ClickedCancelTransfer: () => ({
      model: { ...model, dangerForm: { ...model.dangerForm, transferDialog: { _tag: "Closed" } } },
    }),
    ClickedConfirmTransfer: () => {
      if (wsId === undefined || model.dangerForm.transferToUserId === "") return { model };
      return {
        model: {
          ...model,
          dangerForm: { ...model.dangerForm, transferDialog: { _tag: "Submitting" } },
          actionFailure: null,
        },
        commands: [cmdTransferOwnership(wsId, UserId.make(model.dangerForm.transferToUserId))],
      };
    },
    TransferredOwnership: () => ({
      model: {
        ...model,
        dangerForm: {
          ...model.dangerForm,
          transferDialog: { _tag: "Closed" },
          transferToUserId: "",
        },
      },
      outMessage: Intent_.reloadSession(),
    }),
    ChangedCloseConfirm: ({ value }) => ({
      model: { ...model, dangerForm: { ...model.dangerForm, closeConfirmName: value } },
    }),
    ClickedCloseWorkspace: () => {
      if (wsId === undefined || ctx.workspace === null) return { model };
      if (Str.trim(model.dangerForm.closeConfirmName) !== ctx.workspace.name) return { model };
      return {
        model: {
          ...model,
          dangerForm: { ...model.dangerForm, closing: true },
          actionFailure: null,
        },
        commands: [cmdCloseWorkspace(wsId, Str.trim(model.dangerForm.closeConfirmName))],
      };
    },
    ClosedWorkspace: () => ({
      model: { ...model, dangerForm: { ...model.dangerForm, closing: false } },
      outMessage: Intent_.navigate(
        ctx.workspace !== null ? href({ _tag: "Dashboard", ws: ctx.workspace.slug }) : "/",
        true,
      ),
    }),
  }) satisfies Partial<UpdateHandlers>;

const dispatch = (
  model: Model,
  message: Message,
  ctx: PageContext,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  const t = translator(ctx.locale);
  return Message.match(message, {
    ...pageHandlers(model, ctx),
    Import: ({ message: importMessage }) => dispatchImport(model, ctx, wsId, importMessage),
    ...issuingEntityHandlers(model, ctx, t, wsId),
    ...taxRegimeHandlers(model, wsId),
    ...bankAccountHandlers(model, t, wsId),
    ...BankMailFeedSection.handlers(model, ctx, wsId),
    ...brandingHandlers(model, ctx, t, wsId),
    ...numberingHandlers(model, t, wsId),
    ...documentDefaultsHandlers(model, wsId),
    ...remindersHandlers(model, wsId),
    ...teamHandlers(model, ctx, t, wsId),
    ...apiKeyHandlers(model, ctx, wsId),
    ...connectedAppsHandlers(model, ctx, wsId),
    ...AddressBooks.handlers(model, ctx, wsId),
    ...TaxProfileSection.handlers(model, ctx, wsId),
    ...WorkspaceNotifications.handlers(model, ctx, wsId),
    ...dangerZoneHandlers(model, ctx, wsId),
    ...settingsAutosaveHandlers(model, wsId),
  } satisfies UpdateHandlers);
};

type WorkspaceAutosaveFormKey = "entityForm" | "taxForm" | "defaultsForm" | "remindersForm";

const isWorkspaceAutosaveForm = (form: AutosaveFormKey | null): form is WorkspaceAutosaveFormKey =>
  form === "entityForm" ||
  form === "taxForm" ||
  form === "defaultsForm" ||
  form === "remindersForm";

const reconcileReloadedBank = (model: Model, items: ReadonlyArray<BankAccount>): Model => {
  if (model.autosaveReloading !== "bankForm") return model;
  const found =
    model.bankForm.editingId === null
      ? undefined
      : Option.getOrUndefined(Arr.findFirst(items, (b) => b.id === model.bankForm.editingId));
  return {
    ...model,
    autosaveReloading: null,
    bankForm:
      found === undefined
        ? { ...model.bankForm, editingId: null, name: "", iban: "", bic: "", isDefault: false }
        : {
            ...model.bankForm,
            name: found.name ?? "",
            iban: found.iban,
            bic: found.bic ?? "",
            currency: found.currency,
            isDefault: found.isDefault,
          },
  };
};

const reconcileReloadedSeries = (
  model: Model,
  items: ReadonlyArray<NumberingSeriesView>,
): Model => {
  if (model.autosaveReloading !== "numberingForm") return model;
  const found =
    model.numberingForm.editingId === null
      ? undefined
      : Option.getOrUndefined(Arr.findFirst(items, (s) => s.id === model.numberingForm.editingId));
  return {
    ...model,
    autosaveReloading: null,
    numberingForm:
      found === undefined
        ? {
            ...model.numberingForm,
            editingId: null,
            name: "",
            pattern: "YYYY-NNNN",
            nextNumber: "1",
            isDefault: false,
          }
        : {
            ...model.numberingForm,
            kind: found.kind,
            name: found.name,
            pattern: found.pattern,
            nextNumber: String(found.nextCounter),
            isDefault: found.isDefault,
          },
  };
};

const withFormAutosave = (model: Model, form: AutosaveFormKey, autosave: AutosaveModel): Model => ({
  ...model,
  [form]: { ...model[form], autosave },
});

const onlineAutosaveGate = (valid: boolean) =>
  autosaveGate({ valid, pending: [], target: { _tag: "Kinds", kinds: [] } });

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

const isBankEditValid = (model: Model): boolean => {
  const f = model.bankForm;
  return (
    f.editingId !== null &&
    Str.trim(f.iban) !== "" &&
    Arr.some(Remote.dataOf(model.bankAccounts) ?? [], (b) => b.id === f.editingId)
  );
};

const isNumberingEditValid = (model: Model): boolean => {
  const f = model.numberingForm;
  if (f.editingId === null || Str.trim(f.name) === "" || Str.trim(f.pattern) === "") return false;
  return previewNumberingPattern(f.pattern, Number.parseInt(f.nextNumber, 10) || 1).valid;
};

const settingsAutosaveGate = (model: Model, form: AutosaveFormKey) => {
  if (form === "entityForm") {
    const f = model.entityForm;
    return onlineAutosaveGate(
      !isAwaitingRevision(model, "workspace") &&
        Str.trim(f.name) !== "" &&
        Str.trim(f.street) !== "" &&
        Str.trim(f.city) !== "" &&
        Str.trim(f.postalCode) !== "",
    );
  }
  if (form === "taxForm") {
    return onlineAutosaveGate(
      !isAwaitingRevision(model, "workspace") &&
        isoDatePattern.test(Str.trim(model.taxForm.effectiveFrom)),
    );
  }
  if (form === "bankForm") return onlineAutosaveGate(isBankEditValid(model));
  if (form === "numberingForm") return onlineAutosaveGate(isNumberingEditValid(model));
  if (form === "brandingForm") {
    const f = model.brandingForm;
    const validAccent = Theme.isHex(Str.trim(f.accentColor));
    const validSeed = f.themeChoice !== "seed" || Theme.isHex(Str.trim(f.themeSeed));
    return autosaveGate({
      valid: !isAwaitingRevision(model, "branding") && validAccent && validSeed,
      pending: model.pending,
      target: { _tag: "Kinds", kinds: ["branding.updateBranding"] },
    });
  }
  return autosaveGate({
    valid: model.workspace._tag === "Loaded" && !isAwaitingRevision(model, "workspace"),
    pending: model.pending,
    target: { _tag: "Kinds", kinds: ["workspace.updateSettings"] },
  });
};

const decodeWorkspaceAutosave = (
  form: AutosaveFormKey,
  seq: number,
  parsed: Option.Option<WorkspaceDetail>,
): Message =>
  Option.match(parsed, {
    onSome: (data) => Message.SettingsAutosaveConfirmedWorkspace({ form, seq, data }),
    onNone: () =>
      Message.SettingsAutosaveSettled({
        form,
        seq,
        outcome: autosaveFailure(failureFromUnknown(new Error("Invalid workspace response"))),
      }),
  });

const autosaveEntityCommand = (
  model: Model,
  wsId: WorkspaceId,
  seq: number,
): PageCommand<Message> => {
  const f = model.entityForm;
  return cmd(
    Message,
    "Settings.AutosaveEntity",
    request(
      (c) =>
        c.workspace.updateIssuingEntity({
          params: { workspaceId: wsId },
          headers: Api.ifMatchHeaders(workspaceRevision(model)),
          payload: IssuingEntityPatch.make({
            name: Str.trim(f.name),
            ico: Str.trim(f.ico) || null,
            dic: Str.trim(f.dic) || null,
            legalForm: Str.trim(f.legalForm) || null,
            registerEntry: Str.trim(f.registerEntry) || null,
            address: {
              street: Str.trim(f.street),
              city: Str.trim(f.city),
              postalCode: Str.trim(f.postalCode),
              country: Str.trim(f.country) || "CZ",
            },
            email: Str.trim(f.email) || null,
            phone: Str.trim(f.phone) || null,
            web: Str.trim(f.web) || null,
          }),
        }),
      (raw) => decodeWorkspaceAutosave("entityForm", seq, parseWorkspaceDetail(raw)),
      (failure): Message =>
        Message.SettingsAutosaveSettled({
          form: "entityForm",
          seq,
          outcome: autosaveFailure(failure),
        }),
    ),
  );
};

const brandingThemeFromForm = (f: Model["brandingForm"]): ThemeSource | null => {
  if (f.themeChoice === "") return null;
  if (f.themeChoice === "seed") {
    const seed = Str.trim(f.themeSeed);
    return Theme.isHex(seed) ? { _tag: "Seed", seed } : null;
  }
  return Schema.is(ThemePresetId)(f.themeChoice) ? { _tag: "Preset", id: f.themeChoice } : null;
};

const autosaveBrandingCommand = (
  model: Model,
  wsId: WorkspaceId,
  seq: number,
): PageCommand<Message> => {
  const f = model.brandingForm;
  return cmd(
    Message,
    "Settings.AutosaveBranding",
    queuedWrite(
      "branding.updateBranding",
      {
        workspaceId: wsId,
        expectedRevision: Remote.dataOf(model.branding)?.revision ?? 1,
        payload: {
          pdfTemplate: f.pdfTemplate,
          accentColor: Str.trim(f.accentColor),
          footerText: Str.trim(f.footerText) || null,
          theme: brandingThemeFromForm(f),
        },
      },
      autosaveHandlers({
        confirmed: (data): Message => Message.SettingsAutosaveConfirmedBranding({ seq, data }),
        settled: (outcome): Message =>
          Message.SettingsAutosaveSettled({ form: "brandingForm", seq, outcome }),
      }),
    ),
  );
};

const workspaceSettingsPatchFor = (
  model: Model,
  form: "defaultsForm" | "remindersForm",
): WorkspaceSettingsPatch =>
  form === "defaultsForm"
    ? {
        emailTexts: { document: model.emailTexts.document ?? {} },
        defaults: {
          currency: model.defaultsForm.currency,
          language: model.defaultsForm.language,
          dueDays: Math.max(
            0,
            Math.min(365, Number.parseInt(model.defaultsForm.dueDays, 10) || 14),
          ),
          paymentMethod: model.defaultsForm.paymentMethod,
          paymentRounding: model.defaultsForm.paymentRounding,
          defaultNote: Str.trim(model.defaultsForm.defaultNote) || null,
          ...autoSendChange(model, model.defaultsForm.paymentTaxDocumentAutoSend),
        },
      }
    : {
        emailTexts: { reminder: model.emailTexts.reminder ?? {} },
        reminderPolicy: {
          enabled: model.remindersForm.enabled,
          proformas: model.remindersForm.proformas,
          offsetsDays: model.remindersForm.offsetsDays,
        },
        defaults: autoSendChange(model, model.remindersForm.paymentTaxDocumentAutoSend),
      };

const autosaveTaxRegimeCommand = (
  model: Model,
  wsId: WorkspaceId,
  seq: number,
): PageCommand<Message> => {
  const f = model.taxForm;
  return cmd(
    Message,
    "Settings.AutosaveTaxRegime",
    request(
      (c) =>
        c.workspace.updateIssuingEntity({
          params: { workspaceId: wsId },
          headers: Api.ifMatchHeaders(workspaceRevision(model)),
          payload: IssuingEntityPatch.make({
            taxRegime: {
              regime: f.nextRegime,
              effectiveFrom: IsoDate.make(Str.trim(f.effectiveFrom)),
            },
          }),
        }),
      (raw) => decodeWorkspaceAutosave("taxForm", seq, parseWorkspaceDetail(raw)),
      (failure): Message =>
        Message.SettingsAutosaveSettled({
          form: "taxForm",
          seq,
          outcome: autosaveFailure(failure),
        }),
    ),
  );
};

const autosaveBankAccountCommand = (
  model: Model,
  wsId: WorkspaceId,
  seq: number,
): PageCommand<Message> => {
  const found = findEditingBankAccount(model);
  if (found === undefined) {
    return cmd(
      Message,
      "Settings.AutosaveBankAccount",
      Effect.succeed(
        Message.SettingsAutosaveSettled({ form: "bankForm", seq, outcome: { _tag: "Stale" } }),
      ),
    );
  }
  const settledFailure = (failure: Failure): Message =>
    Message.SettingsAutosaveSettled({
      form: "bankForm",
      seq,
      outcome: autosaveFailure(failure),
      targetId: found.id,
    });
  return cmd(
    Message,
    "Settings.AutosaveBankAccount",
    request(
      (c) =>
        c.workspace.updateBankAccount({
          params: { workspaceId: wsId, bankAccountId: found.id },
          headers: Api.ifMatchHeaders(found.revision),
          payload: bankAccountFormInput(model.bankForm),
        }),
      (raw) =>
        Option.match(parseBankAccount(raw), {
          onSome: (item) => Message.SettingsAutosaveConfirmedBank({ seq, item }),
          onNone: () =>
            settledFailure(failureFromUnknown(new Error("Invalid bank account response"))),
        }),
      settledFailure,
    ),
  );
};

const findEditingBankAccount = (model: Model) =>
  model.bankForm.editingId === null
    ? undefined
    : Option.getOrUndefined(
        Arr.findFirst(
          Remote.dataOf(model.bankAccounts) ?? [],
          (b) => b.id === model.bankForm.editingId,
        ),
      );

const bankAccountFormInput = (f: Model["bankForm"]) =>
  BankAccountInput.make({
    name: Str.trim(f.name) || null,
    iban: Str.toUpperCase(Str.replace(/\s+/g, "")(f.iban)),
    bic: Str.trim(f.bic) || null,
    currency: f.currency,
    isDefault: f.isDefault,
  });

const autosaveSeriesCommand = (
  model: Model,
  wsId: WorkspaceId,
  seq: number,
): PageCommand<Message> => {
  const f = model.numberingForm;
  if (f.editingId === null) {
    return cmd(
      Message,
      "Settings.AutosaveSeries",
      Effect.succeed(
        Message.SettingsAutosaveSettled({ form: "numberingForm", seq, outcome: { _tag: "Stale" } }),
      ),
    );
  }
  const seriesId = f.editingId;
  const parsedNext = Number.parseInt(f.nextNumber, 10);
  const nextNumber =
    Number.isInteger(parsedNext) && parsedNext >= 1 ? { nextNumber: parsedNext } : undefined;
  return cmd(
    Message,
    "Settings.AutosaveSeries",
    request(
      (c) =>
        c.workspace.updateSeries({
          params: { workspaceId: wsId, seriesId },
          payload: {
            kind: f.kind,
            name: Str.trim(f.name),
            pattern: Str.trim(f.pattern),
            ...nextNumber,
            isDefault: f.isDefault,
          },
        }),
      (item) => Message.SettingsAutosaveConfirmedSeries({ seq, item }),
      (failure): Message =>
        Message.SettingsAutosaveSettled({
          form: "numberingForm",
          seq,
          outcome: autosaveFailure(failure),
          targetId: seriesId,
        }),
    ),
  );
};

const buildSettingsAutosaveCommand = (
  model: Model,
  form: AutosaveFormKey,
  wsId: WorkspaceId,
  seq: number,
): PageCommand<Message> => {
  if (form === "entityForm") return autosaveEntityCommand(model, wsId, seq);
  if (form === "taxForm") return autosaveTaxRegimeCommand(model, wsId, seq);
  if (form === "bankForm") return autosaveBankAccountCommand(model, wsId, seq);
  if (form === "numberingForm") return autosaveSeriesCommand(model, wsId, seq);
  if (form === "brandingForm") return autosaveBrandingCommand(model, wsId, seq);
  return cmd(
    Message,
    `Settings.Autosave.${form}`,
    queuedWrite(
      "workspace.updateSettings",
      {
        workspaceId: wsId,
        expectedRevision: workspaceRevision(model),
        payload: workspaceSettingsPatchFor(model, form),
      },
      autosaveHandlers({
        confirmed: (raw) => decodeWorkspaceAutosave(form, seq, parseWorkspaceDetail(raw)),
        settled: (outcome): Message => Message.SettingsAutosaveSettled({ form, seq, outcome }),
      }),
    ),
  );
};

const settingsAutosaveRun = (model: Model, form: AutosaveFormKey, wsId: WorkspaceId) => ({
  timer: `SettingsAutosave.${form}`,
  due: (seq: number): Message => Message.SettingsAutosaveDue({ form, seq }),
  write: (seq: number): PageCommand<Message> =>
    buildSettingsAutosaveCommand(model, form, wsId, seq),
});

const editSettingsForm = (
  model: Model,
  form: AutosaveFormKey,
  wsId: WorkspaceId | undefined,
  input: AutosaveInput,
): PageReturn<Model, Message> => {
  if (wsId === undefined) return { model };
  const step = Autosave.edit(model[form].autosave, input);
  const next = withFormAutosave(model, form, step.state);
  return {
    model: next,
    commands: autosaveCommands(step.directive, settingsAutosaveRun(next, form, wsId)),
  };
};

const applySettingsAutosaveStep = (
  model: Model,
  form: AutosaveFormKey,
  wsId: WorkspaceId,
  step: {
    readonly state: AutosaveModel;
    readonly directive: Parameters<typeof autosaveCommands>[0];
  },
): PageReturn<Model, Message> => {
  const next = withFormAutosave(model, form, step.state);
  return {
    model: next,
    commands: autosaveCommands(step.directive, settingsAutosaveRun(next, form, wsId)),
  };
};

const resetReloadedWorkspaceForm = (
  model: Model,
  form: WorkspaceAutosaveFormKey,
  data: WorkspaceDetail,
): Model => {
  const reconciled = reconcileWorkspaceForms(model, data);
  const synced = syncFormsFromWorkspace(model, data);
  let emailTexts = reconciled.emailTexts;
  if (form === "defaultsForm") {
    emailTexts = { ...reconciled.emailTexts, document: synced.emailTexts.document };
  } else if (form === "remindersForm") {
    emailTexts = { ...reconciled.emailTexts, reminder: synced.emailTexts.reminder };
  }
  return { ...reconciled, [form]: synced[form], emailTexts };
};

const reloadSettingsAutosave = (
  model: Model,
  form: AutosaveFormKey,
  wsId: WorkspaceId,
): PageReturn<Model, Message> => {
  const next: Model = {
    ...withFormAutosave(model, form, Autosave.reloaded(model[form].autosave)),
    autosaveReloading: form,
  };
  if (form === "brandingForm") {
    const branding = Remote.load(next.branding);
    return {
      model: { ...next, branding },
      commands: [cmdLoadBranding(wsId, Remote.seqOf(branding), "serverOnly")],
    };
  }
  if (form === "bankForm") {
    const bankAccounts = Remote.load(next.bankAccounts);
    return {
      model: { ...next, bankAccounts },
      commands: [cmdLoadBankAccounts(wsId, Remote.seqOf(bankAccounts), "serverOnly")],
    };
  }
  if (form === "numberingForm") {
    const series = Remote.load(next.series);
    return {
      model: { ...next, series },
      commands: [cmdLoadSeries(wsId, Remote.seqOf(series), "serverOnly")],
    };
  }
  const workspace = Remote.load(next.workspace);
  return {
    model: { ...next, workspace },
    commands: [cmdLoadWorkspace(wsId, Remote.seqOf(workspace), "serverOnly")],
  };
};

const withRereadPending = (
  result: PageReturn<Model, Message>,
  wsId: WorkspaceId,
): PageReturn<Model, Message> => {
  const reread = rereadPending(result.model, wsId);
  return {
    model: reread.model,
    commands: [...(result.commands ?? []), ...(reread.commands ?? [])],
  };
};

const handleConfirmedWorkspaceAutosave = (
  model: Model,
  form: AutosaveFormKey,
  seq: number,
  data: WorkspaceDetail,
  wsId: WorkspaceId,
): PageReturn<Model, Message> => {
  const autoSend = data.defaults.paymentTaxDocumentAutoSend;
  const withWs: Model = {
    ...model,
    workspace: { _tag: "Loaded", seq: Remote.seqOf(model.workspace) + 1, data },
    defaultsForm:
      form === "remindersForm"
        ? { ...model.defaultsForm, paymentTaxDocumentAutoSend: autoSend }
        : model.defaultsForm,
    remindersForm:
      form === "defaultsForm"
        ? { ...model.remindersForm, paymentTaxDocumentAutoSend: autoSend }
        : model.remindersForm,
  };
  return withRereadPending(
    applySettingsAutosaveStep(
      withWs,
      form,
      wsId,
      Autosave.settle(
        withWs[form].autosave,
        seq,
        { _tag: "Confirmed" },
        settingsAutosaveGate(withWs, form),
      ),
    ),
    wsId,
  );
};

const handleConfirmedBrandingAutosave = (
  model: Model,
  seq: number,
  data: Extract<Message, { _tag: "GotBranding" }>["data"],
  wsId: WorkspaceId,
): PageReturn<Model, Message> => {
  const withBr: Model = {
    ...model,
    branding: { _tag: "Loaded", seq: Remote.seqOf(model.branding) + 1, data },
  };
  return withRereadPending(
    applySettingsAutosaveStep(
      withBr,
      "brandingForm",
      wsId,
      Autosave.settle(
        withBr.brandingForm.autosave,
        seq,
        { _tag: "Confirmed" },
        settingsAutosaveGate(withBr, "brandingForm"),
      ),
    ),
    wsId,
  );
};

const flushBeforeSwitch = (
  model: Model,
  form: "bankForm" | "numberingForm",
  wsId: WorkspaceId | undefined,
): { readonly autosave: AutosaveModel; readonly commands: ReadonlyArray<PageCommand<Message>> } => {
  const current = model[form].autosave;
  if (wsId === undefined || current.status._tag !== "Dirty") {
    return { autosave: Autosave.reloaded(current), commands: [] };
  }
  const step = Autosave.flush(current, settingsAutosaveGate(model, form));
  return {
    autosave: Autosave.reloaded(step.state),
    commands: autosaveCommands(step.directive, settingsAutosaveRun(model, form, wsId)),
  };
};

const handleSettledSettingsAutosave = (
  model: Model,
  form: AutosaveFormKey,
  seq: number,
  outcome: Extract<Message, { _tag: "SettingsAutosaveSettled" }>["outcome"],
  targetId: string | undefined,
  wsId: WorkspaceId,
): PageReturn<Model, Message> => {
  let activeId: string | null | undefined;
  if (form === "bankForm") activeId = model.bankForm.editingId;
  else if (form === "numberingForm") activeId = model.numberingForm.editingId;
  if (targetId !== undefined && activeId !== targetId) {
    return outcome._tag === "Failed"
      ? { model: { ...model, actionFailure: outcome.error } }
      : { model };
  }
  return withRereadPending(
    applySettingsAutosaveStep(
      model,
      form,
      wsId,
      Autosave.settle(model[form].autosave, seq, outcome, settingsAutosaveGate(model, form)),
    ),
    wsId,
  );
};

const handleConfirmedBankAutosave = (
  model: Model,
  seq: number,
  item: BankAccount,
  wsId: WorkspaceId,
): PageReturn<Model, Message> => {
  const next = upsertBankAccount(Remote.dataOf(model.bankAccounts) ?? [], item);
  const withBank: Model = {
    ...model,
    bankAccounts: { _tag: "Loaded", seq: Remote.seqOf(model.bankAccounts) + 1, data: next },
  };
  if (withBank.bankForm.editingId !== item.id) return { model: withBank };
  return applySettingsAutosaveStep(
    withBank,
    "bankForm",
    wsId,
    Autosave.settle(
      withBank.bankForm.autosave,
      seq,
      { _tag: "Confirmed" },
      settingsAutosaveGate(withBank, "bankForm"),
    ),
  );
};

const handleConfirmedSeriesAutosave = (
  model: Model,
  seq: number,
  item: NumberingSeriesView,
  wsId: WorkspaceId,
): PageReturn<Model, Message> => {
  const next = upsertSeries(Remote.dataOf(model.series) ?? [], item);
  const withSeries: Model = {
    ...model,
    series: { _tag: "Loaded", seq: Remote.seqOf(model.series) + 1, data: next },
  };
  if (withSeries.numberingForm.editingId !== item.id) return { model: withSeries };
  return applySettingsAutosaveStep(
    withSeries,
    "numberingForm",
    wsId,
    Autosave.settle(
      withSeries.numberingForm.autosave,
      seq,
      { _tag: "Confirmed" },
      settingsAutosaveGate(withSeries, "numberingForm"),
    ),
  );
};

const settingsAutosaveConfirmedHandlers = (model: Model, wsId: WorkspaceId | undefined) =>
  ({
    SettingsAutosaveConfirmedWorkspace: ({ form, seq, data }) =>
      wsId === undefined
        ? { model }
        : handleConfirmedWorkspaceAutosave(model, form, seq, data, wsId),
    SettingsAutosaveConfirmedBranding: ({ seq, data }) =>
      wsId === undefined ? { model } : handleConfirmedBrandingAutosave(model, seq, data, wsId),
    SettingsAutosaveConfirmedBank: ({ seq, item }) =>
      wsId === undefined ? { model } : handleConfirmedBankAutosave(model, seq, item, wsId),
    SettingsAutosaveConfirmedSeries: ({ seq, item }) =>
      wsId === undefined ? { model } : handleConfirmedSeriesAutosave(model, seq, item, wsId),
    SettingsAutosaveSettled: ({ form, seq, outcome, targetId }) =>
      wsId === undefined
        ? { model }
        : handleSettledSettingsAutosave(model, form, seq, outcome, targetId, wsId),
  }) satisfies Partial<UpdateHandlers>;

const settingsAutosaveHandlers = (model: Model, wsId: WorkspaceId | undefined) =>
  ({
    SettingsAutosaveDue: ({ form, seq }) =>
      wsId === undefined
        ? { model }
        : applySettingsAutosaveStep(
            model,
            form,
            wsId,
            Autosave.due(model[form].autosave, seq, settingsAutosaveGate(model, form)),
          ),
    BlurredSettingsForm: ({ form }) =>
      wsId === undefined
        ? { model }
        : applySettingsAutosaveStep(
            model,
            form,
            wsId,
            Autosave.flush(model[form].autosave, settingsAutosaveGate(model, form)),
          ),
    ...settingsAutosaveConfirmedHandlers(model, wsId),
    ClickedRetrySettingsAutosave: ({ form }) =>
      wsId === undefined
        ? { model }
        : applySettingsAutosaveStep(
            model,
            form,
            wsId,
            Autosave.retry(model[form].autosave, settingsAutosaveGate(model, form)),
          ),
    ClickedReloadSettingsAutosave: ({ form }) =>
      wsId === undefined ? { model } : reloadSettingsAutosave(model, form, wsId),
  }) satisfies Partial<UpdateHandlers>;

const dispatchImport = (
  model: Model,
  ctx: PageContext,
  wsId: WorkspaceId | undefined,
  message: ImportMessage,
): PageReturn<Model, Message> => {
  const next = updateImport(model.importWizard, message, ctx, wsId);
  return {
    model: { ...model, importWizard: next.model },
    commands: Arr.map(next.commands ?? [], (command) =>
      Command.map(command, (reply) => Message.Import({ message: reply })),
    ),
    outMessage: next.outMessage,
  };
};

const refreshAfterMutation = (
  result: PageReturn<Model, Message>,
  message: Message,
  id: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  if (id === undefined) return result;
  const stale =
    (message._tag === "FailedAction" && message.failure.staleRevision) ||
    (message._tag === "FailedMakeBankDefault" && message.failure.staleRevision) ||
    (message._tag === "SettingsAutosaveSettled" && message.outcome._tag === "Stale");
  const changedRevision =
    stale ||
    message._tag === "SavedBank" ||
    message._tag === "RemovedBank" ||
    message._tag === "SavedSeries" ||
    message._tag === "SettingsAutosaveConfirmedBank" ||
    message._tag === "SettingsAutosaveConfirmedSeries" ||
    message._tag === "UploadedBrandingImage" ||
    message._tag === "RemovedBrandingImage";
  const refreshWorkspace =
    changedRevision ||
    message._tag === "SavedBranding" ||
    message._tag === "SettingsAutosaveConfirmedBranding";
  const refreshBranding =
    changedRevision ||
    message._tag === "SavedWorkspace" ||
    message._tag === "SettingsAutosaveConfirmedWorkspace";
  const refreshSeries =
    message._tag === "SettingsAutosaveConfirmedWorkspace" && message.form === "taxForm";
  const refreshCredentials =
    message._tag === "UpdatedMemberRole" || message._tag === "RemovedMember";
  if (!(refreshWorkspace || refreshBranding || refreshSeries || refreshCredentials)) return result;
  const commands = [...(result.commands ?? [])];
  const refresh = refreshCachedRead(id, commands);
  const model = result.model;
  return {
    ...result,
    model: {
      ...model,
      workspace: refresh(model.workspace, refreshWorkspace, cmdLoadWorkspace),
      branding: refresh(model.branding, refreshBranding, cmdLoadBranding),
      series: refresh(model.series, refreshSeries, cmdLoadSeries),
      apiKeys: refresh(model.apiKeys, refreshCredentials, cmdLoadApiKeys),
      connectedApps: refresh(model.connectedApps, refreshCredentials, cmdLoadConnectedApps),
    },
    commands,
  };
};

// Refresh only reads that this visit has already requested.
const refreshCachedRead =
  (id: WorkspaceId, commands: Array<PageCommand<Message>>) =>
  <A>(
    remote: Remote.Remote<A>,
    enabled: boolean,
    load: (id: WorkspaceId, seq: number) => PageCommand<Message>,
  ): Remote.Remote<A> => {
    if (!enabled || remote._tag === "Idle") return remote;
    const pending = Remote.load<A>(remote);
    commands.push(load(id, Remote.seqOf(pending)));
    return pending;
  };

const workspaceSubmission = (
  model: Model,
  section: SettingsSection,
): WorkspaceSubmission | undefined => {
  switch (section) {
    case "issuingEntity":
      return { _tag: "entityForm", draft: model.entityForm };
    case "taxRegime":
      return { _tag: "taxForm", draft: model.taxForm };
    case "documentDefaults":
      return { _tag: "defaultsForm", draft: model.defaultsForm, emailTexts: model.emailTexts };
    case "reminders":
      return { _tag: "remindersForm", draft: model.remindersForm, emailTexts: model.emailTexts };
    default:
      return undefined;
  }
};

const operationReply = (
  reply: Message,
  section: SettingsSection,
  submitted: WorkspaceSubmission | undefined,
): Message => {
  if (reply._tag === "FailedAction") return Message.FailedAction({ ...reply, section });
  if (reply._tag === "SavedWorkspace" && submitted !== undefined)
    return Message.SavedWorkspace({ ...reply, submitted });
  return reply;
};

const scopeCommandReplies = (
  result: PageReturn<Model, Message>,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  if (result.commands === undefined || ctx.route._tag !== "Settings") return result;
  const section = ctx.route.section;
  const submitted = workspaceSubmission(result.model, section);
  return {
    ...result,
    commands: Arr.map(result.commands, (command) =>
      Command.map(command, (reply) => operationReply(reply, section, submitted)),
    ),
  };
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> => {
  const wsId = workspaceIdOf(ctx);
  const result = dispatch(model, message, ctx, wsId);
  return syncBrandingImages(
    refreshAfterMutation(scopeCommandReplies(result, ctx), message, wsId),
    wsId,
  );
});

// --- Title & View -------------------------------------------------------------------------------

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, (_model: Model, ctx: PageContext): string => {
  const t = translator(ctx.locale);
  if (ctx.route._tag === "More") return sCopy(ctx.locale, "more.title");
  if (ctx.route._tag === "Settings") {
    return `${t.t("settings.title")} · ${t.t(`settings.nav.${ctx.route.section}`)}`;
  }
  return t.t("settings.title");
});
