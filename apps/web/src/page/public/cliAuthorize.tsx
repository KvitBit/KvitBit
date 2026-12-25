/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * CLI Secret-URL Authorization (/cli/authorize?token=...).
 * Lets a signed-in workspace owner/admin review the CLI host, pick a workspace,
 * name the key, narrow scopes via ui-port `ScopePicker` (read-only by default), and approve or deny.
 */
import {
  AccessMode,
  CliAuthDecideResponse,
  CliAuthDecision,
  CliAuthSessionView,
  type CliAuthWorkspace,
  Scope,
} from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n, ViewModels } from "@kvitbit/ui-port";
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
  TextField,
} from "../../ui/kit";
import { SkeletonConsentCards } from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import { callApi, failureMessage } from "./_shared";

export const Route = RouteCases.CliAuthorize;
export type Route = typeof Route.Type;

const SessionRemote = Remote.remoteSchema(CliAuthSessionView);

export const Model = Schema.Struct({
  route: Route,
  token: Schema.NullOr(Schema.String),
  session: SessionRemote,
  selectedWorkspaceId: Schema.NullOr(WorkspaceId),
  keyName: Schema.String,
  accessMode: AccessMode,
  selectedScopes: Schema.Array(Scope),
  grantableScopes: Schema.Array(Scope),
  submitSeq: Remote.Seq,
  submitting: Schema.Boolean,
  submitFailure: Schema.NullOr(Failure),
  outcome: Schema.NullOr(CliAuthDecideResponse),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  GotSession: { seq: Remote.Seq, session: CliAuthSessionView },
  FailedSession: { seq: Remote.Seq, failure: Failure },
  ClickedRetry: {},
  SelectedWorkspace: { workspaceId: WorkspaceId },
  ChangedKeyName: { value: Schema.String },
  SelectedPreset: { mode: AccessMode },
  ToggledScope: { scope: Scope },
  ClickedApprove: {},
  ClickedDeny: {},
  CompletedDecision: { seq: Remote.Seq, result: CliAuthDecideResponse },
  FailedDecision: { seq: Remote.Seq, failure: Failure },
});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    missingTitle: "Odkaz pro přihlášení CLI není úplný",
    missingBody: "V terminálu spusťte znovu `kvitbit login` a vytvořte nový autorizační odkaz.",
    pageTitle: "Přihlášení Kvitbit CLI",
    heading: "Autorizovat Kvitbit CLI",
    devicePrefix: "Název zařízení (uvádí ho CLI):",
    expiresPrefix: "Platnost odkazu vyprší:",
    phishingWarning:
      "Schvalujte jen tehdy, pokud jste právě spustili `kvitbit login` na vlastním počítači. Nikdy neschvalujte odkaz, který vám někdo poslal: schválením mu dáte API klíč k pracovnímu prostoru.",
    expiredTitle: "Odkaz pro přihlášení CLI vypršel nebo byl již použit",
    expiredBody: "Spusťte v terminálu znovu `kvitbit login` pro vygenerování nového odkazu.",
    keyNameLabel: "Název API klíče",
    keyNameHint:
      "Zobrazí se v Nastavení pracovního prostoru → API klíče, kde ho můžete kdykoli odvolat.",
    noWorkspace:
      "K vytvoření API klíče pro CLI potřebujete roli vlastníka nebo správce v alespoň jednom pracovním prostoru.",
    createWorkspace: "Vytvořit pracovní prostor",
    scopeCaption: "Oprávnění podle oblasti",
    areaColumn: "Oblast",
    readColumn: "Čtení",
    writeColumn: "Zápis",
    revokeHint: "Klíč můžete kdykoli odvolat v Nastavení pracovního prostoru → API klíče.",
    approvedTitle: "CLI je přihlášeno",
    approvedBody: "Tuto kartu můžete zavřít a vrátit se do terminálu.",
    deniedTitle: "Přihlášení CLI bylo zamítnuto",
    deniedBody: "Žádný API klíč nebyl vytvořen. Tuto kartu můžete zavřít.",
  },
  en: {
    missingTitle: "This CLI authorization link is incomplete",
    missingBody: "Run `kvitbit login` in your terminal again to create a new authorization link.",
    pageTitle: "Sign in to Kvitbit CLI",
    heading: "Authorize Kvitbit CLI",
    devicePrefix: "Device name (reported by the CLI):",
    expiresPrefix: "Link expires:",
    phishingWarning:
      "Only approve if you just ran `kvitbit login` on your own computer. Never approve a link someone sent you: approving gives them an API key to your workspace.",
    expiredTitle: "This CLI sign-in link has expired or was already used",
    expiredBody: "Run `kvitbit login` in your terminal to generate a fresh link.",
    keyNameLabel: "API key name",
    keyNameHint: "Shown in Workspace Settings → API keys, where you can revoke it at any time.",
    noWorkspace: "You need an owner or admin role in at least one workspace to authorize the CLI.",
    createWorkspace: "Create workspace",
    scopeCaption: "Permissions by area",
    areaColumn: "Area",
    readColumn: "Read",
    writeColumn: "Write",
    revokeHint: "You can revoke this key at any time in Workspace Settings → API keys.",
    approvedTitle: "CLI signed in",
    approvedBody: "You can close this tab and return to your terminal.",
    deniedTitle: "CLI sign-in denied",
    deniedBody: "No API key was created. You can close this tab.",
  },
  pl: {
    missingTitle: "Link autoryzacyjny CLI jest niekompletny",
    missingBody:
      "Uruchom ponownie `kvitbit login` w terminalu, aby utworzyć nowy link autoryzacyjny.",
    pageTitle: "Logowanie do Kvitbit CLI",
    heading: "Autoryzuj Kvitbit CLI",
    devicePrefix: "Nazwa urządzenia (podana przez CLI):",
    expiresPrefix: "Link wygasa:",
    phishingWarning:
      "Zatwierdzaj tylko wtedy, gdy polecenie `kvitbit login` zostało przed chwilą uruchomione na Twoim własnym komputerze. Nigdy nie zatwierdzaj linku, który ktoś Ci przesłał: zatwierdzenie da tej osobie klucz API do Twojej przestrzeni roboczej.",
    expiredTitle: "Ten link logowania do CLI wygasł lub został już użyty",
    expiredBody: "Uruchom `kvitbit login` w terminalu, aby wygenerować nowy link.",
    keyNameLabel: "Nazwa klucza API",
    keyNameHint:
      "Wyświetlana w Ustawieniach przestrzeni roboczej → Klucze API, gdzie możesz w każdej chwili unieważnić ten klucz.",
    noWorkspace:
      "Aby autoryzować CLI, potrzebujesz roli właściciela lub administratora w co najmniej jednej przestrzeni roboczej.",
    createWorkspace: "Utwórz przestrzeń roboczą",
    scopeCaption: "Uprawnienia według obszaru",
    areaColumn: "Obszar",
    readColumn: "Odczyt",
    writeColumn: "Zapis",
    revokeHint:
      "Ten klucz możesz w każdej chwili unieważnić w Ustawieniach przestrzeni roboczej → Klucze API.",
    approvedTitle: "Zalogowano w CLI",
    approvedBody: "Możesz zamknąć tę kartę i wrócić do terminala.",
    deniedTitle: "Odmówiono logowania do CLI",
    deniedBody: "Nie utworzono żadnego klucza API. Możesz zamknąć tę kartę.",
  },
  sk: {
    missingTitle: "Odkaz na autorizáciu CLI nie je úplný",
    missingBody: "V termináli znova spustite `kvitbit login` a vytvorte nový autorizačný odkaz.",
    pageTitle: "Prihlásenie do Kvitbit CLI",
    heading: "Autorizovať Kvitbit CLI",
    devicePrefix: "Názov zariadenia (uvádza ho CLI):",
    expiresPrefix: "Platnosť odkazu vyprší:",
    phishingWarning:
      "Schvaľujte len vtedy, ak ste práve spustili `kvitbit login` na vlastnom počítači. Nikdy neschvaľujte odkaz, ktorý vám niekto poslal: schválením mu dáte API kľúč k pracovnému priestoru.",
    expiredTitle: "Odkaz na prihlásenie CLI vypršal alebo už bol použitý",
    expiredBody: "Spustite v termináli znova `kvitbit login` a vygenerujte nový odkaz.",
    keyNameLabel: "Názov API kľúča",
    keyNameHint:
      "Zobrazí sa v Nastaveniach pracovného priestoru → API kľúče, kde ho môžete kedykoľvek zrušiť.",
    noWorkspace:
      "Na autorizáciu CLI potrebujete rolu vlastníka alebo správcu aspoň v jednom pracovnom priestore.",
    createWorkspace: "Vytvoriť pracovný priestor",
    scopeCaption: "Oprávnenia podľa oblasti",
    areaColumn: "Oblasť",
    readColumn: "Čítanie",
    writeColumn: "Zápis",
    revokeHint: "Kľúč môžete kedykoľvek zrušiť v Nastaveniach pracovného priestoru → API kľúče.",
    approvedTitle: "CLI je prihlásené",
    approvedBody: "Túto kartu môžete zavrieť a vrátiť sa do terminálu.",
    deniedTitle: "Prihlásenie CLI bolo zamietnuté",
    deniedBody: "Nebol vytvorený žiadny API kľúč. Túto kartu môžete zavrieť.",
  },
  uk: {
    missingTitle: "Посилання для авторизації CLI неповне",
    missingBody: "Запустіть `kvitbit login` у терміналі ще раз, щоб створити нове посилання.",
    pageTitle: "Вхід у Kvitbit CLI",
    heading: "Авторизувати Kvitbit CLI",
    devicePrefix: "Назва пристрою (повідомлена CLI):",
    expiresPrefix: "Термін дії посилання спливає:",
    phishingWarning:
      "Підтверджуйте лише тоді, коли ви щойно запустили `kvitbit login` на власному комп’ютері. Ніколи не підтверджуйте посилання, яке вам хтось надіслав: підтвердивши його, ви надасте цій особі ключ API до вашого робочого простору.",
    expiredTitle: "Термін дії цього посилання для входу в CLI сплив або його вже використано",
    expiredBody: "Запустіть `kvitbit login` у терміналі, щоб отримати нове посилання.",
    keyNameLabel: "Назва ключа API",
    keyNameHint:
      "Відображається в Налаштуваннях робочого простору → Ключі API, де ви будь-коли можете його відкликати.",
    noWorkspace:
      "Щоб авторизувати CLI, потрібна роль власника або адміністратора принаймні в одному робочому просторі.",
    createWorkspace: "Створити робочий простір",
    scopeCaption: "Дозволи за областями",
    areaColumn: "Область",
    readColumn: "Читання",
    writeColumn: "Запис",
    revokeHint:
      "Ви можете будь-коли відкликати цей ключ у Налаштуваннях робочого простору → Ключі API.",
    approvedTitle: "Вхід у CLI виконано",
    approvedBody: "Можете закрити цю вкладку й повернутися до термінала.",
    deniedTitle: "Вхід у CLI відхилено",
    deniedBody: "Ключ API не створено. Можете закрити цю вкладку.",
  },
  vi: {
    missingTitle: "Liên kết cấp quyền CLI chưa đầy đủ",
    missingBody: "Chạy lại `kvitbit login` trong terminal để tạo liên kết cấp quyền mới.",
    pageTitle: "Đăng nhập Kvitbit CLI",
    heading: "Cấp quyền cho Kvitbit CLI",
    devicePrefix: "Tên thiết bị (do CLI cung cấp):",
    expiresPrefix: "Liên kết hết hạn:",
    phishingWarning:
      "Chỉ chấp thuận nếu bạn vừa chạy `kvitbit login` trên máy tính của chính mình. Đừng bao giờ chấp thuận liên kết do người khác gửi cho bạn: chấp thuận sẽ cấp cho họ một khóa API vào không gian làm việc của bạn.",
    expiredTitle: "Liên kết đăng nhập CLI này đã hết hạn hoặc đã được sử dụng",
    expiredBody: "Chạy `kvitbit login` trong terminal để tạo liên kết mới.",
    keyNameLabel: "Tên khóa API",
    keyNameHint:
      "Hiển thị trong Cài đặt không gian làm việc → Khóa API, nơi bạn có thể thu hồi khóa bất cứ lúc nào.",
    noWorkspace:
      "Bạn cần vai trò chủ sở hữu hoặc quản trị viên trong ít nhất một không gian làm việc để cấp quyền cho CLI.",
    createWorkspace: "Tạo không gian làm việc",
    scopeCaption: "Quyền theo từng khu vực",
    areaColumn: "Khu vực",
    readColumn: "Đọc",
    writeColumn: "Ghi",
    revokeHint:
      "Bạn có thể thu hồi khóa này bất cứ lúc nào trong Cài đặt không gian làm việc → Khóa API.",
    approvedTitle: "CLI đã đăng nhập",
    approvedBody: "Bạn có thể đóng thẻ này và quay lại terminal.",
    deniedTitle: "Đã từ chối đăng nhập CLI",
    deniedBody: "Không có khóa API nào được tạo. Bạn có thể đóng thẻ này.",
  },
});

const FetchSession = defineApiCommand({
  message: Message,
  name: "CliAuthFetchSession",
  args: { token: Schema.String, seq: Remote.Seq },
  execute: ({ token, seq }) =>
    callApi(
      (client) => client.cliAuth.getSession({ params: { token } }),
      (session) => Message.GotSession({ seq, session }),
      (failure) => Message.FailedSession({ seq, failure }),
    ),
});

const DecideSession = defineApiCommand({
  message: Message,
  name: "CliAuthDecide",
  args: { token: Schema.String, seq: Remote.Seq, payload: CliAuthDecision },
  execute: ({ token, seq, payload }) =>
    callApi(
      (client) => client.cliAuth.decide({ params: { token }, payload }),
      (result) => Message.CompletedDecision({ seq, result }),
      (failure) => Message.FailedDecision({ seq, failure }),
    ),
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

const initPickerForWorkspace = (ws: CliAuthWorkspace | undefined): ViewModels.ScopePickerState => {
  if (ws === undefined) return { mode: "custom", selected: new Set(), grantable: new Set() };
  // Offer the whole role ceiling but preselect the narrowest grant.
  return ViewModels.ScopePicker.init(ws.grantableScopes, { access: "read" });
};

const initImpl = (route: Route, _ctx: PageContext): PageReturn<Model, Message> => {
  const session = Remote.load(Remote.idle);
  const seq = Remote.seqOf(session);
  const token = route.token ?? null;
  return {
    model: {
      route,
      token,
      session,
      selectedWorkspaceId: null,
      keyName: "",
      accessMode: "read",
      selectedScopes: [],
      grantableScopes: [],
      submitSeq: 0,
      submitting: false,
      submitFailure: null,
      outcome: null,
    },
    commands: token === null ? [] : [FetchSession({ token, seq })],
  };
};

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const applySession = (
  model: Model,
  { seq, session }: Extract<Message, { readonly _tag: "GotSession" }>,
): PageReturn<Model, Message> => {
  const nextRemote = Remote.succeed(model.session, seq, session);
  if (nextRemote._tag !== "Loaded") return { model: { ...model, session: nextRemote } };
  const firstWs = session.workspaces[0];
  const picker = initPickerForWorkspace(firstWs);
  return {
    model: applyPicker(
      {
        ...model,
        session: nextRemote,
        selectedWorkspaceId: firstWs?.id ?? null,
        keyName: session.defaultKeyName,
      },
      picker,
    ),
  };
};

const selectWorkspace = (
  model: Model,
  { workspaceId }: Extract<Message, { readonly _tag: "SelectedWorkspace" }>,
): PageReturn<Model, Message> => {
  const session = Remote.dataOf(model.session);
  if (session === undefined) return { model };
  const ws = Arr.findFirst(session.workspaces, (w) => w.id === workspaceId).pipe(
    Option.getOrUndefined,
  );
  const picker = initPickerForWorkspace(ws);
  return {
    model: applyPicker(
      { ...model, selectedWorkspaceId: ws?.id ?? null, submitFailure: null },
      picker,
    ),
  };
};

const approveSession = (model: Model): PageReturn<Model, Message> => {
  const trimmedName = Str.trim(model.keyName);
  if (model.token === null || model.selectedWorkspaceId === null || trimmedName.length === 0) {
    return { model };
  }
  const accessReq = ViewModels.toAccessRequest(pickerFromModel(model));
  if (Option.isNone(accessReq)) return { model };
  const seq = model.submitSeq + 1;
  const payload: CliAuthDecision = {
    _tag: "Approve",
    workspace: model.selectedWorkspaceId,
    name: trimmedName,
    grant: accessReq.value,
  };
  return {
    model: { ...model, submitSeq: seq, submitting: true, submitFailure: null },
    commands: [DecideSession({ token: model.token, seq, payload })],
  };
};

const updateImpl = (
  model: Model,
  message: Message,
  _ctx: PageContext,
): PageReturn<Model, Message> =>
  Message.match(message, {
    GotSession: (event) => applySession(model, event),
    FailedSession: ({ seq, failure }) => ({
      model: { ...model, session: Remote.fail(model.session, seq, failure) },
    }),
    ClickedRetry: () => {
      if (model.token === null) return { model };
      const session = Remote.load(model.session);
      const seq = Remote.seqOf(session);
      return {
        model: { ...model, session },
        commands: [FetchSession({ token: model.token, seq })],
      };
    },
    SelectedWorkspace: (event) => selectWorkspace(model, event),
    ChangedKeyName: ({ value }) => ({ model: { ...model, keyName: value, submitFailure: null } }),
    SelectedPreset: ({ mode }) => {
      const current = pickerFromModel(model);
      const next =
        mode === "custom"
          ? ViewModels.ScopePicker.chooseCustom(current)
          : ViewModels.ScopePicker.choosePreset(current, mode);
      return { model: applyPicker(model, next) };
    },
    ToggledScope: ({ scope }) => ({
      model: applyPicker(model, ViewModels.ScopePicker.toggle(pickerFromModel(model), scope)),
    }),
    ClickedApprove: () => approveSession(model),
    ClickedDeny: () => {
      if (model.token === null) return { model };
      const seq = model.submitSeq + 1;
      return {
        model: { ...model, submitSeq: seq, submitting: true, submitFailure: null },
        commands: [DecideSession({ token: model.token, seq, payload: { _tag: "Deny" } })],
      };
    },
    CompletedDecision: ({ seq, result }) => {
      if (seq !== model.submitSeq) return { model };
      return { model: { ...model, submitting: false, outcome: result } };
    },
    FailedDecision: ({ seq, failure }) => {
      if (seq !== model.submitSeq) return { model };
      return { model: { ...model, submitting: false, submitFailure: failure } };
    },
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, _ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (_model: Model, ctx: PageContext): string => local(ctx.locale, "pageTitle");

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const shellClass = "mx-auto flex w-full max-w-2xl flex-col gap-4.5 px-5 pt-7 pb-16";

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
          <tr key={row.area} class="[&:last-child>td]:border-b-0">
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

const outcomeView = (ctx: PageContext, outcome: CliAuthDecideResponse): Markup => (
  <div class={shellClass}>
    <Card>
      <div class={ui.stack}>
        <div class={ui.row}>
          <Icon name={outcome._tag === "Approved" ? "check" : "alert"} size={20} />
          <h1>
            {outcome._tag === "Approved"
              ? local(ctx.locale, "approvedTitle")
              : local(ctx.locale, "deniedTitle")}
          </h1>
        </div>
        {outcome._tag === "Approved" ? (
          <p class={ui.muted}>
            {`${outcome.workspaceName} · ${outcome.keyName}. ${local(ctx.locale, "approvedBody")}`}
          </p>
        ) : (
          <p class={ui.muted}>{local(ctx.locale, "deniedBody")}</p>
        )}
      </div>
    </Card>
  </div>
);

const unavailableView = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  failure: Failure,
): Markup => {
  const expired = failure.tag === "NotFound";
  return (
    <div class={shellClass}>
      <Card>
        <div class={ui.stack}>
          <div class={ui.row}>
            <Icon name="alert" size={20} />
            <h1>{expired ? local(ctx.locale, "expiredTitle") : t.t("common.state.error")}</h1>
          </div>
          <p class={ui.muted}>
            {expired ? local(ctx.locale, "expiredBody") : failureMessage(t, failure)}
          </p>
          {!expired && (
            <div class={ui.row}>
              <Button
                label={t.t("common.action.retry")}
                onClick={send(Message.ClickedRetry())}
                variant="primary"
              />
            </div>
          )}
        </div>
      </Card>
    </div>
  );
};

const workspaceCard = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  session: CliAuthSessionView,
) => (
  <Card>
    <div class={ui.stack}>
      <SelectField
        id="cli-auth-workspace"
        label={t.t("mcp.consent.workspace")}
        hint={t.t("mcp.consent.pickWorkspace")}
        value={model.selectedWorkspaceId ?? ""}
        options={Arr.map(session.workspaces, (ws) => ({
          value: ws.id,
          label: `${ws.name} (${t.translate(I18n.enumText({ name: "role", value: ws.role }))})`,
        }))}
        onChange={(workspaceId) =>
          Arr.some(session.workspaces, (ws) => ws.id === workspaceId)
            ? send(Message.SelectedWorkspace({ workspaceId: WorkspaceId.make(workspaceId) }))
            : undefined
        }
      />
      <TextField
        id="cli-auth-key-name"
        label={local(ctx.locale, "keyNameLabel")}
        hint={local(ctx.locale, "keyNameHint")}
        value={model.keyName}
        onInput={(value) => send(Message.ChangedKeyName({ value }))}
      />
    </div>
  </Card>
);

// A preset is offered only when its scopes fit the Workspace's grantable ceiling.
const presetItems = (model: Model) =>
  Arr.filter(
    ["read", "read_write", "custom"] as const,
    (m) => m === "custom" || ViewModels.presetAvailable(pickerFromModel(model), m),
  );

const permissionsCard = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  currentWs: CliAuthWorkspace | undefined,
  rows: ReturnType<typeof ViewModels.ScopePicker.rows>,
  canApprove: boolean,
) => (
  <Card>
    <CardTitle
      title={t.t("mcp.consent.permissions")}
      actions={
        currentWs !== undefined
          ? [
              <Badge
                label={t.translate(I18n.enumText({ name: "role", value: currentWs.role }))}
                tone="outline"
              />,
            ]
          : []
      }
    />
    <div class={ui.stack}>
      <Segmented
        label={t.t("mcp.consent.permissions")}
        selected={model.accessMode}
        items={Arr.map(presetItems(model), (m) => ({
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
      <p class={ui.footnote}>{local(ctx.locale, "revokeHint")}</p>
      <CardActions
        start={
          <Button
            label={t.t("mcp.consent.deny")}
            onClick={send(Message.ClickedDeny())}
            variant="secondary"
            disabled={model.submitting}
            testId="cli-auth-deny"
          />
        }
      >
        <Button
          label={t.t("mcp.consent.approve")}
          onClick={send(Message.ClickedApprove())}
          variant="primary"
          busy={model.submitting}
          disabled={!canApprove}
          testId="cli-auth-approve"
        />
      </CardActions>
    </div>
  </Card>
);

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  if (model.token === null) {
    return (
      <div class={shellClass}>
        <Card>
          <div class={ui.stack}>
            <h1 class="text-2xl leading-8">{local(ctx.locale, "missingTitle")}</h1>
            <p class={ui.muted}>{local(ctx.locale, "missingBody")}</p>
          </div>
        </Card>
      </div>
    );
  }
  if (model.outcome !== null) return outcomeView(ctx, model.outcome);

  if (model.session._tag === "Loading" || model.session._tag === "Idle") {
    return (
      <div class={shellClass} aria-busy={String(true)}>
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

  if (model.session._tag === "Failed") return unavailableView(ctx, send, t, model.session.failure);

  const session = model.session.data;
  const currentWs = Arr.findFirst(
    session.workspaces,
    (w) => w.id === model.selectedWorkspaceId,
  ).pipe(Option.getOrUndefined);
  const picker = pickerFromModel(model);
  const rows = ViewModels.ScopePicker.rows(picker);
  const canApprove =
    currentWs !== undefined &&
    Str.trim(model.keyName).length > 0 &&
    Option.isSome(ViewModels.toAccessRequest(picker)) &&
    !model.submitting;

  return (
    <div class={shellClass}>
      <Card>
        <div class="flex items-center gap-3.5">
          <span
            class="inline-flex size-11 flex-none items-center justify-center rounded-control bg-primary-container font-display text-lg text-on-primary-container"
            aria-hidden={String(true)}
          >
            &gt;_
          </span>
          <div class="flex flex-col gap-0.5">
            <h1>{local(ctx.locale, "heading")}</h1>
            <p class={cn(ui.small, ui.muted)}>
              {`${local(ctx.locale, "devicePrefix")} ${session.deviceName}`}
            </p>
            <p class={cn(ui.small, ui.muted)}>
              {`${local(ctx.locale, "expiresPrefix")} ${Format.formatDateTime({ locale: ctx.locale, instant: session.expiresAt })}`}
            </p>
          </div>
        </div>
      </Card>
      <Banner text={local(ctx.locale, "phishingWarning")} tone="info" />
      {model.submitFailure !== null && (
        <Banner text={failureMessage(t, model.submitFailure)} tone="error" />
      )}
      {session.workspaces.length === 0 ? (
        <Card>
          <div class={ui.stack}>
            <Banner text={local(ctx.locale, "noWorkspace")} tone="info" />
            <div class={ui.row}>
              <LinkButton
                label={local(ctx.locale, "createWorkspace")}
                href={href({ _tag: "Onboarding" })}
                variant="primary"
              />
              <Button
                label={t.t("mcp.consent.deny")}
                onClick={send(Message.ClickedDeny())}
                variant="ghost"
              />
            </div>
          </div>
        </Card>
      ) : (
        [
          workspaceCard(model, ctx, send, t, session),
          permissionsCard(model, ctx, send, t, currentWs, rows, canApprove),
        ]
      )}
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);
