/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Screen 05 — MCP OAuth 2.1 Consent (/oauth/consent).
 * Displays client identity & return host, workspace picker, granular per-area read/write
 * permission matrix across all 10 ScopeAreas via ui-port `ScopePicker`, and approve/deny actions.
 */
import {
  AccessMode,
  ConsentDecision,
  ConsentResult,
  ConsentView,
  type ConsentWorkspace,
  Scope,
} from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Failure } from "../../app/api";
import { defineApiCommand } from "../../app/commands";
import { copy, translator } from "../../app/i18n";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";

import { Icon } from "../../ui/icons";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  CellCheckbox,
  LinkButton,
  Segmented,
  SelectField,
} from "../../ui/kit";
import { SkeletonConsentCards } from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import { callApi, failureMessage, redirectLocation } from "./_shared";

export const Route = RouteCases.McpConsent;
export type Route = typeof Route.Type;

const ConsentRemote = Remote.remoteSchema(ConsentView);

export const Model = Schema.Struct({
  route: Route,
  consentId: Schema.NullOr(Schema.String),
  consent: ConsentRemote,
  selectedWorkspaceId: Schema.NullOr(WorkspaceId),
  accessMode: AccessMode,
  selectedScopes: Schema.Array(Scope),
  grantableScopes: Schema.Array(Scope),
  submitSeq: Remote.Seq,
  submitting: Schema.Boolean,
  submitFailure: Schema.NullOr(Failure),
  redirectingTo: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  GotConsent: { seq: Remote.Seq, consent: ConsentView },
  FailedConsent: { seq: Remote.Seq, failure: Failure },
  ClickedRetry: {},
  SelectedWorkspace: { workspaceId: WorkspaceId },
  SelectedPreset: { mode: AccessMode },
  ToggledScope: { scope: Scope },
  ClickedApprove: {},
  ClickedDeny: {},
  CompletedDecision: { seq: Remote.Seq, result: ConsentResult },
  FailedDecision: { seq: Remote.Seq, failure: Failure },
  Redirected: {},
});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    missingTitle: "Žádost o oprávnění není úplná",
    missingBody:
      "Vraťte se do asistenta AI nebo klienta MCP, který spojení zahájil, a zkuste to znovu.",
    scopeCaption: "Oprávnění podle oblasti",
    areaColumn: "Oblast",
    readColumn: "Čtení",
    writeColumn: "Zápis",
    redirecting: "Přesměrovávám zpět do aplikace…",
    createWorkspace: "Vytvořit pracovní prostor",
    narrowedHint: "Rozsah oprávnění byl zúžen oproti původní žádosti aplikace.",
  },
  en: {
    missingTitle: "This permission request is incomplete",
    missingBody:
      "Return to the AI assistant or MCP client that started the connection and try again.",
    scopeCaption: "Permissions by area",
    areaColumn: "Area",
    readColumn: "Read",
    writeColumn: "Write",
    redirecting: "Redirecting back to the app…",
    createWorkspace: "Create workspace",
    narrowedHint: "Permissions have been narrowed from what the app originally requested.",
  },
  pl: {
    missingTitle: "Prośba o uprawnienia jest niekompletna",
    missingBody:
      "Wróć do asystenta AI lub klienta MCP, który rozpoczął połączenie, i spróbuj ponownie.",
    scopeCaption: "Uprawnienia według obszaru",
    areaColumn: "Obszar",
    readColumn: "Odczyt",
    writeColumn: "Zapis",
    redirecting: "Przekierowanie z powrotem do aplikacji…",
    createWorkspace: "Utwórz przestrzeń roboczą",
    narrowedHint: "Uprawnienia zostały zawężone w stosunku do pierwotnego żądania aplikacji.",
  },
  sk: {
    missingTitle: "Žiadosť o oprávnenie nie je úplná",
    missingBody:
      "Vráťte sa do asistenta AI alebo klienta MCP, ktorý spojenie začal, a skúste to znova.",
    scopeCaption: "Oprávnenia podľa oblasti",
    areaColumn: "Oblasť",
    readColumn: "Čítanie",
    writeColumn: "Zápis",
    redirecting: "Presmerúvam späť do aplikácie…",
    createWorkspace: "Vytvoriť pracovný priestor",
    narrowedHint: "Rozsah oprávnení bol zúžený oproti pôvodnej žiadosti aplikácie.",
  },
  uk: {
    missingTitle: "Запит на доступ неповний",
    missingBody:
      "Поверніться до ШІ-асистента або MCP-клієнта, який почав підключення, і спробуйте ще раз.",
    scopeCaption: "Дозволи за областями",
    areaColumn: "Область",
    readColumn: "Читання",
    writeColumn: "Запис",
    redirecting: "Повертаємо вас до застосунку…",
    createWorkspace: "Створити робочий простір",
    narrowedHint: "Дозволи звужено порівняно з тим, що застосунок запитував спочатку.",
  },
  vi: {
    missingTitle: "Yêu cầu cấp quyền chưa đầy đủ",
    missingBody: "Quay lại trợ lý AI hoặc ứng dụng MCP đã bắt đầu kết nối và thử lại.",
    scopeCaption: "Quyền theo từng khu vực",
    areaColumn: "Khu vực",
    readColumn: "Đọc",
    writeColumn: "Ghi",
    redirecting: "Đang chuyển hướng về ứng dụng…",
    createWorkspace: "Tạo không gian làm việc",
    narrowedHint: "Quyền đã được thu hẹp so với yêu cầu ban đầu của ứng dụng.",
  },
});

const FetchConsent = defineApiCommand({
  message: Message,
  name: "McpConsentFetch",
  args: { consentId: Schema.String, seq: Remote.Seq },
  execute: ({ consentId, seq }) =>
    callApi(
      (client) => client.oauthConsent.getConsent({ params: { consentId } }),
      (consent) => Message.GotConsent({ seq, consent }),
      (failure) => Message.FailedConsent({ seq, failure }),
    ),
});

const DecideConsent = defineApiCommand({
  message: Message,
  name: "McpConsentDecide",
  args: { consentId: Schema.String, seq: Remote.Seq, payload: ConsentDecision },
  execute: ({ consentId, seq, payload }) =>
    callApi(
      (client) => client.oauthConsent.decide({ params: { consentId }, payload }),
      (result) => Message.CompletedDecision({ seq, result }),
      (failure) => Message.FailedDecision({ seq, failure }),
    ),
});

const RedirectCmd = defineApiCommand({
  message: Message,
  name: "McpConsentRedirect",
  args: { url: Schema.String },
  execute: ({ url }) => redirectLocation(url, () => Message.Redirected()),
});

const pickerFromModel = (model: Model): ViewModels.ScopePickerState => ({
  mode: model.accessMode,
  selected: new Set(model.selectedScopes),
  grantable: new Set(model.grantableScopes),
});

const applyPicker = (model: Model, picker: ViewModels.ScopePickerState): Model => ({
  ...model,
  accessMode: picker.mode,
  selectedScopes: [...picker.selected],
  grantableScopes: [...picker.grantable],
});

const initPickerForWorkspace = (
  consent: ConsentView,
  ws: ConsentWorkspace | undefined,
): ViewModels.ScopePickerState => {
  if (ws === undefined) {
    return { mode: "custom", selected: new Set(), grantable: new Set() };
  }
  const requested =
    consent.requestedAccess === "custom"
      ? { access: "custom" as const, scopes: consent.requestedScopes }
      : { access: consent.requestedAccess, scopes: consent.requestedScopes };
  const picker = ViewModels.ScopePicker.forConsent(requested, ws.offerableScopes);
  if (
    picker.mode === "custom" &&
    consent.requestedAccess === "read_write" &&
    ws.maxAccess === "read"
  ) {
    return ViewModels.ScopePicker.choosePreset(picker, "read");
  }
  return picker;
};

const initImpl = (route: Route, _ctx: PageContext): PageReturn<Model, Message> => {
  const consent = Remote.load(Remote.idle);
  const seq = Remote.seqOf(consent);
  const consentId = route.consentId ?? null;
  return {
    model: {
      route,
      consentId,
      consent,
      selectedWorkspaceId: null,
      accessMode: "custom",
      selectedScopes: [],
      grantableScopes: [],
      submitSeq: 0,
      submitting: false,
      submitFailure: null,
      redirectingTo: null,
    },
    commands: consentId === null ? [] : [FetchConsent({ consentId, seq })],
  };
};

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const applyConsent = (
  model: Model,
  { seq, consent }: Extract<Message, { readonly _tag: "GotConsent" }>,
): PageReturn<Model, Message> => {
  const nextRemote = Remote.succeed(model.consent, seq, consent);
  if (nextRemote._tag !== "Loaded") return { model: { ...model, consent: nextRemote } };
  const firstWs = consent.workspaces[0];
  const picker = initPickerForWorkspace(consent, firstWs);
  return {
    model: applyPicker(
      {
        ...model,
        consent: nextRemote,
        selectedWorkspaceId: firstWs?.id ?? null,
      },
      picker,
    ),
  };
};

const selectConsentWorkspace = (
  model: Model,
  { workspaceId }: Extract<Message, { readonly _tag: "SelectedWorkspace" }>,
): PageReturn<Model, Message> => {
  const consent = Remote.dataOf(model.consent);
  if (consent === undefined) return { model };
  const ws = Arr.findFirst(consent.workspaces, (w) => w.id === workspaceId).pipe(
    Option.getOrUndefined,
  );
  const picker = initPickerForWorkspace(consent, ws);
  return {
    model: applyPicker(
      { ...model, selectedWorkspaceId: ws?.id ?? null, submitFailure: null },
      picker,
    ),
  };
};

const approveConsent = (model: Model): PageReturn<Model, Message> => {
  if (model.consentId === null || model.selectedWorkspaceId === null) return { model };
  const accessReq = ViewModels.toAccessRequest(pickerFromModel(model));
  if (Option.isNone(accessReq)) return { model };
  const seq = model.submitSeq + 1;
  const payload: ConsentDecision = {
    _tag: "Approve",
    workspace: model.selectedWorkspaceId,
    grant: accessReq.value,
  };
  return {
    model: { ...model, submitSeq: seq, submitting: true, submitFailure: null },
    commands: [DecideConsent({ consentId: model.consentId, seq, payload })],
  };
};

const updateImpl = (
  model: Model,
  message: Message,
  _ctx: PageContext,
): PageReturn<Model, Message> =>
  Message.match(message, {
    GotConsent: (event) => applyConsent(model, event),
    FailedConsent: ({ seq, failure }) => ({
      model: { ...model, consent: Remote.fail(model.consent, seq, failure) },
    }),
    ClickedRetry: () => {
      if (model.consentId === null) return { model };
      const consent = Remote.load(model.consent);
      const seq = Remote.seqOf(consent);
      return {
        model: { ...model, consent },
        commands: [FetchConsent({ consentId: model.consentId, seq })],
      };
    },
    SelectedWorkspace: (event) => selectConsentWorkspace(model, event),
    SelectedPreset: ({ mode }) => {
      const current = pickerFromModel(model);
      const next =
        mode === "custom"
          ? ViewModels.ScopePicker.chooseCustom(current)
          : ViewModels.ScopePicker.choosePreset(current, mode);
      return { model: applyPicker(model, next) };
    },
    ToggledScope: ({ scope }) => {
      const next = ViewModels.ScopePicker.toggle(pickerFromModel(model), scope);
      return { model: applyPicker(model, next) };
    },
    ClickedApprove: () => approveConsent(model),
    ClickedDeny: () => {
      if (model.consentId === null) return { model };
      const seq = model.submitSeq + 1;
      const payload: ConsentDecision = { _tag: "Deny" };
      return {
        model: { ...model, submitSeq: seq, submitting: true, submitFailure: null },
        commands: [DecideConsent({ consentId: model.consentId, seq, payload })],
      };
    },
    CompletedDecision: ({ seq, result }) => {
      if (seq !== model.submitSeq) return { model };
      return {
        model: { ...model, submitting: false, redirectingTo: result.redirectTo },
        commands: [RedirectCmd({ url: result.redirectTo })],
      };
    },
    FailedDecision: ({ seq, failure }) => {
      if (seq !== model.submitSeq) return { model };
      return { model: { ...model, submitting: false, submitFailure: failure } };
    },
    Redirected: () => ({ model }),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, _ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const t = translator(ctx.locale);
  const consent = Remote.dataOf(model.consent);
  return consent !== undefined
    ? t.t("mcp.consent.title", { client: consent.client.name })
    : t.t("mcp.consent.permissions");
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const scopeTable = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  rows: ReturnType<typeof ViewModels.ScopePicker.rows>,
) => (
  <table class="w-full border-collapse text-xs" data-slot="scope-matrix">
    <caption class="sr-only">{local(ctx.locale, "scopeCaption")}</caption>
    <thead>
      <tr>
        <th class="border-b border-outline-variant px-2.5 py-2 text-left" {...{ scope: "col" }}>
          {local(ctx.locale, "areaColumn")}
        </th>
        <th
          class="w-21 border-b border-outline-variant px-2.5 py-2 text-center"
          {...{ scope: "col" }}
        >
          {local(ctx.locale, "readColumn")}
        </th>
        <th
          class="w-21 border-b border-outline-variant px-2.5 py-2 text-center"
          {...{ scope: "col" }}
        >
          {local(ctx.locale, "writeColumn")}
        </th>
      </tr>
    </thead>
    <tbody>
      {Arr.map(rows, (row) => {
        const areaLabel = t.translate(I18n.enumText({ name: "scopeArea", value: row.area }));
        const readScope: Scope = `${row.area}:read`;
        const writeScope: Scope = `${row.area}:write`;
        return (
          <tr key={row.area} class={"[&:last-child>td]:border-b-0"}>
            <td class="border-b border-outline-variant px-2.5 py-2 text-left">{areaLabel}</td>
            <td class="w-21 border-b border-outline-variant px-2.5 py-2 text-center">
              <CellCheckbox
                aria-label={`${areaLabel} — ${local(ctx.locale, "readColumn")}`}
                checked={row.level === "read" || row.level === "write"}
                disabled={!row.readEnabled}
                onChange={() => send(Message.ToggledScope({ scope: readScope }))}
              />
            </td>
            <td class="w-21 border-b border-outline-variant px-2.5 py-2 text-center">
              <CellCheckbox
                aria-label={`${areaLabel} — ${local(ctx.locale, "writeColumn")}`}
                checked={row.level === "write"}
                disabled={!row.writeEnabled}
                onChange={() => send(Message.ToggledScope({ scope: writeScope }))}
              />
            </td>
          </tr>
        );
      })}
    </tbody>
  </table>
);

const consentShellClass = "mx-auto flex w-full max-w-2xl flex-col gap-4.5 px-5 pt-7 pb-16";

const unavailableConsent = (
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  failure: Failure,
) => {
  const expired = failure.tag === "NotFound";
  return (
    <div class={consentShellClass}>
      <Card>
        <div class={ui.stack}>
          <div class={ui.row}>
            <Icon name="alert" size={20} />
            <h1>{expired ? t.t("mcp.consent.expired") : t.t("common.state.error")}</h1>
          </div>
          {!expired && [
            <p class={ui.muted}>{failureMessage(t, failure)}</p>,
            <div class={ui.row}>
              <Button
                label={t.t("common.action.retry")}
                onClick={send(Message.ClickedRetry())}
                variant="primary"
              />
            </div>,
          ]}
        </div>
      </Card>
    </div>
  );
};

const consentWorkspacePicker = (
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  consent: ConsentView,
  currentWs: ConsentWorkspace | undefined,
) => (
  <Card>
    <div class={ui.stack}>
      <SelectField
        id="consent-workspace"
        label={t.t("mcp.consent.workspace")}
        hint={t.t("mcp.consent.pickWorkspace")}
        value={model.selectedWorkspaceId ?? ""}
        options={Arr.map(consent.workspaces, (ws) => ({
          value: ws.id,
          label: `${ws.name} (${t.translate(I18n.enumText({ name: "role", value: ws.role }))})`,
        }))}
        onChange={(workspaceId) =>
          Arr.some(consent.workspaces, (ws) => ws.id === workspaceId)
            ? send(Message.SelectedWorkspace({ workspaceId: WorkspaceId.make(workspaceId) }))
            : undefined
        }
      />
      {currentWs?.role === "accountant" && (
        <Banner text={t.t("mcp.consent.accountantReadOnly")} tone="info" />
      )}
      {currentWs !== undefined && currentWs.offerableScopes.length === 0 && (
        <Banner text={t.t("mcp.consent.roleCannotGrant")} tone="error" />
      )}
    </div>
  </Card>
);

const consentScopePicker = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  currentWs: ConsentWorkspace | undefined,
  presetItems: readonly Model["accessMode"][],
  rows: ReturnType<typeof ViewModels.ScopePicker.rows>,
  canApprove: boolean,
) => (
  <Card>
    <CardTitle
      title={t.t("mcp.consent.permissions")}
      actions={[
        ...(currentWs !== undefined
          ? [
              <Badge
                label={t.translate(I18n.enumText({ name: "role", value: currentWs.role }))}
                tone="outline"
              />,
            ]
          : []),
      ]}
    />
    <div class={ui.stack}>
      <Segmented
        label={t.t("mcp.consent.permissions")}
        selected={model.accessMode}
        items={Arr.map(presetItems, (m) => ({
          id: m,
          label: t.translate(I18n.enumText({ name: "accessMode", value: m })),
        }))}
        onSelect={(id) =>
          id === "read" || id === "read_write" || id === "custom"
            ? send(Message.SelectedPreset({ mode: id }))
            : undefined
        }
      />
      {scopeTable(ctx, send, t, rows)}
      <p class={ui.footnote}>{t.t("mcp.consent.revokeHint")}</p>
      <CardActions
        start={
          <Button
            label={t.t("mcp.consent.deny")}
            onClick={send(Message.ClickedDeny())}
            variant="secondary"
            disabled={model.submitting}
            testId="consent-deny"
          />
        }
      >
        <Button
          label={t.t("mcp.consent.approve")}
          onClick={send(Message.ClickedApprove())}
          variant="primary"
          busy={model.submitting}
          disabled={!canApprove}
          testId="consent-approve"
        />
      </CardActions>
    </div>
  </Card>
);

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);

  if (model.consentId === null) {
    return (
      <div class={consentShellClass}>
        <Card>
          <div class={ui.stack}>
            <h1 class="text-2xl leading-8">{local(ctx.locale, "missingTitle")}</h1>
            <p class={ui.muted}>{local(ctx.locale, "missingBody")}</p>
          </div>
        </Card>
      </div>
    );
  }

  if (model.redirectingTo !== null) {
    return (
      <div class={consentShellClass} aria-busy={String(true)}>
        <Card>
          <p>{local(ctx.locale, "redirecting")}</p>
        </Card>
      </div>
    );
  }

  if (model.consent._tag === "Loading" || model.consent._tag === "Idle") {
    return (
      <div class={consentShellClass} aria-busy={String(true)}>
        <SkeletonConsentCards
          permissionsTitle={t.t("mcp.consent.permissions")}
          tableHeaders={[
            local(ctx.locale, "areaColumn"),
            local(ctx.locale, "readColumn"),
            local(ctx.locale, "writeColumn"),
          ]}
        />
      </div>
    );
  }

  if (model.consent._tag === "Failed") return unavailableConsent(send, t, model.consent.failure);

  const consent = model.consent.data;
  const currentWs = Arr.findFirst(
    consent.workspaces,
    (w) => w.id === model.selectedWorkspaceId,
  ).pipe(Option.getOrUndefined);
  const picker = pickerFromModel(model);
  const rows = ViewModels.ScopePicker.rows(picker);
  const canApprove =
    currentWs !== undefined &&
    Option.isSome(ViewModels.toAccessRequest(picker)) &&
    !model.submitting;
  const presetItems = Arr.filter(
    ["read", "read_write", "custom"] as const,
    (m) => m === "custom" || ViewModels.presetAvailable(picker, m),
  );

  return (
    <div class={consentShellClass}>
      <Card>
        <div class="flex items-center gap-3.5">
          <span
            class="inline-flex size-11 flex-none items-center justify-center rounded-control bg-primary-container font-display text-lg text-on-primary-container"
            aria-hidden={String(true)}
          >
            {Str.toUpperCase(Str.slice(0, 1)(consent.client.name))}
          </span>
          <div class="flex flex-col gap-0.5">
            <h1>{t.t("mcp.consent.title", { client: consent.client.name })}</h1>
            <p class={cn(ui.small, ui.muted)}>
              {t.t("mcp.consent.redirectHost", { host: consent.client.redirectHost })}
            </p>
          </div>
        </div>
      </Card>
      {model.submitFailure !== null && (
        <Banner text={failureMessage(t, model.submitFailure)} tone="error" />
      )}
      {consent.workspaces.length === 0
        ? [
            <Card>
              <div class={ui.stack}>
                <Banner text={t.t("mcp.consent.noWorkspace")} tone="info" />
                <div class={ui.row}>
                  <LinkButton
                    label={local(ctx.locale, "createWorkspace")}
                    href={href({ _tag: "Onboarding" })}
                    variant="primary"
                    testId="consent-create-workspace"
                  />
                  <Button
                    label={t.t("mcp.consent.deny")}
                    onClick={send(Message.ClickedDeny())}
                    variant="ghost"
                  />
                </div>
              </div>
            </Card>,
          ]
        : [
            consentWorkspacePicker(model, send, t, consent, currentWs),
            consentScopePicker(model, ctx, send, t, currentWs, presetItems, rows, canApprove),
          ]}
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);
