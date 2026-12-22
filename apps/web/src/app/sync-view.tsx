/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Sync status of the shell (ADR-0014, ADR-0018 L3): an always-mounted header button with the
 * deferred or attention count that opens the list of edits waiting on the user, and the sign-out
 * consent when unsynced edits would be lost. State and Commands live in app/sync.ts; these views
 * render it and send Messages.
 */
import { ContactId, DocumentId } from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n, ViewModels } from "@kvitbit/ui-port";
import { hasReviewConflict } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Markup } from "../ui/html";
import { Icon } from "../ui/icons";
import { ActionButton, Button, Dialog, LinkButton } from "../ui/kit";
import { UiButton } from "../ui/sdk";
import { copy } from "./i18n";
import { intentKindLabel } from "./intent-labels";
import type { PageContext } from "./page";
import type { Locale } from "./prefs";
import { reviewCopy } from "./review-copy";
import { Message, type Model, type SyncIntent } from "./root";
import { href } from "./routing";

interface Props {
  readonly model: Model;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}

const text = copy({
  cs: {
    unsynced: "Nesynchronizované změny: {count}",
    attention: "Změny vyžadující pozornost: {count}",
    readOnly: "Jen pro čtení: zavřete starší karty aplikace",
    readThrough: "Bez offline režimu: změny se ukládají přímo na server",
    updatePending: "Aktualizace čeká na zavření ostatních karet",
    needsSession: "Pro synchronizaci se znovu přihlaste",
    backfillIncomplete: "Offline data se stále načítají. Starší záznamy ještě nemusí být dostupné.",
    backfillInterrupted: "Načítání offline dat bylo přerušeno. Starší záznamy nemusí být dostupné.",
    backfillQuota: "Offline data nejsou úplná, protože v zařízení došlo místo.",
    backfillDenied: "Offline data nejsou úplná, protože se změnil přístup k pracovnímu prostoru.",
    panelTitle: "Synchronizace",
    empty: "Žádná změna nečeká na vás.",
    discard: "Zahodit",
    resolve: "Zkusit znovu",
    hidden:
      "Další změny čekají v pracovním prostoru, ke kterému už nemáte přístup. Při odhlášení je můžete zahodit.",
    close: "Zavřít",
    Stale: "Záznam se mezitím změnil. Zahoďte změnu a upravte ho znovu.",
    Blocked: "Server změnu odmítl",
    Unconfirmed: "Nevíme, zda server změnu přijal",
    NeedsSignIn: "Přihlaste se znovu",
    signOutTitle: "Odhlásit a zahodit změny?",
    signOutBody:
      "Na tomto zařízení je {count} změn, které ještě nebyly synchronizovány. Odhlášením je ztratíte.",
    signOutConfirm: "Zahodit a odhlásit",
    signOutCancel: "Zůstat přihlášen",
  },
  en: {
    unsynced: "Unsynced changes: {count}",
    attention: "Changes that need attention: {count}",
    readOnly: "Read-only: close older tabs of the app",
    readThrough: "No offline mode: changes save straight to the server",
    updatePending: "An update waits for other tabs to close",
    needsSession: "Sign in again to sync",
    backfillIncomplete: "Offline data is still loading. Older records may not be available yet.",
    backfillInterrupted: "Offline data loading was interrupted. Older records may be unavailable.",
    backfillQuota: "Offline data is incomplete because device storage is full.",
    backfillDenied: "Offline data is incomplete because workspace access changed.",
    panelTitle: "Sync",
    empty: "No change is waiting on you.",
    discard: "Discard",
    resolve: "Try again",
    hidden:
      "More changes wait in a workspace you can no longer open. You can discard them when you sign out.",
    close: "Close",
    Stale: "The record changed in the meantime. Discard your change and edit it again.",
    Blocked: "The server refused the change",
    Unconfirmed: "Unknown whether the server applied the change",
    NeedsSignIn: "Sign in again",
    signOutTitle: "Sign out and discard changes?",
    signOutBody:
      "This device has {count} changes that have not synced yet. Signing out loses them.",
    signOutConfirm: "Discard and sign out",
    signOutCancel: "Stay signed in",
  },
  pl: {
    unsynced: "Niezsynchronizowane zmiany: {count}",
    attention: "Zmiany wymagające uwagi: {count}",
    readOnly: "Tylko do odczytu: zamknij starsze karty aplikacji",
    readThrough: "Bez trybu offline: zmiany zapisują się bezpośrednio na serwerze",
    updatePending: "Aktualizacja czeka na zamknięcie pozostałych kart",
    needsSession: "Zaloguj się ponownie, aby zsynchronizować",
    backfillIncomplete:
      "Dane offline są nadal pobierane. Starsze rekordy mogą być jeszcze niedostępne.",
    backfillInterrupted:
      "Pobieranie danych offline zostało przerwane. Starsze rekordy mogą być niedostępne.",
    backfillQuota: "Dane offline są niekompletne, ponieważ zabrakło miejsca na urządzeniu.",
    backfillDenied:
      "Dane offline są niekompletne, ponieważ zmienił się dostęp do obszaru roboczego.",
    panelTitle: "Synchronizacja",
    empty: "Żadna zmiana nie czeka na Ciebie.",
    discard: "Odrzuć",
    resolve: "Spróbuj ponownie",
    hidden:
      "Kolejne zmiany czekają w przestrzeni roboczej, do której nie masz już dostępu. Możesz je odrzucić przy wylogowaniu.",
    close: "Zamknij",
    Stale: "Rekord w międzyczasie się zmienił. Odrzuć swoją zmianę i edytuj go ponownie.",
    Blocked: "Serwer odrzucił zmianę",
    Unconfirmed: "Nie wiadomo, czy serwer przyjął zmianę",
    NeedsSignIn: "Zaloguj się ponownie",
    signOutTitle: "Wylogować i odrzucić zmiany?",
    signOutBody:
      "Na tym urządzeniu są niezsynchronizowane zmiany ({count}). Wylogowanie spowoduje ich utratę.",
    signOutConfirm: "Odrzuć i wyloguj",
    signOutCancel: "Pozostań zalogowany",
  },
  sk: {
    unsynced: "Nesynchronizované zmeny: {count}",
    attention: "Zmeny vyžadujúce pozornosť: {count}",
    readOnly: "Len na čítanie: zatvorte staršie karty aplikácie",
    readThrough: "Bez offline režimu: zmeny sa ukladajú priamo na server",
    updatePending: "Aktualizácia čaká na zatvorenie ostatných kariet",
    needsSession: "Na synchronizáciu sa znova prihláste",
    backfillIncomplete:
      "Offline údaje sa stále načítavajú. Staršie záznamy ešte nemusia byť dostupné.",
    backfillInterrupted:
      "Načítanie offline údajov bolo prerušené. Staršie záznamy nemusia byť dostupné.",
    backfillQuota: "Offline údaje nie sú úplné, pretože v zariadení došlo miesto.",
    backfillDenied: "Offline údaje nie sú úplné, pretože sa zmenil prístup k pracovnému priestoru.",
    panelTitle: "Synchronizácia",
    empty: "Žiadna zmena na vás nečaká.",
    discard: "Zahodiť",
    resolve: "Skúsiť znova",
    hidden:
      "Ďalšie zmeny čakajú v pracovnom priestore, ku ktorému už nemáte prístup. Pri odhlásení ich môžete zahodiť.",
    close: "Zavrieť",
    Stale: "Záznam sa medzitým zmenil. Zahoďte zmenu a upravte ho znova.",
    Blocked: "Server zmenu odmietol",
    Unconfirmed: "Nevieme, či server zmenu prijal",
    NeedsSignIn: "Prihláste sa znova",
    signOutTitle: "Odhlásiť a zahodiť zmeny?",
    signOutBody:
      "Na tomto zariadení sú nesynchronizované zmeny ({count}). Odhlásením ich stratíte.",
    signOutConfirm: "Zahodiť a odhlásiť",
    signOutCancel: "Zostať prihlásený",
  },
  uk: {
    unsynced: "Несинхронізовані зміни: {count}",
    attention: "Зміни, що потребують уваги: {count}",
    readOnly: "Лише читання: закрийте старіші вкладки застосунку",
    readThrough: "Без офлайн-режиму: зміни зберігаються безпосередньо на сервері",
    updatePending: "Оновлення чекає, доки закриються інші вкладки",
    needsSession: "Увійдіть знову, щоб синхронізувати",
    backfillIncomplete:
      "Офлайн-дані ще завантажуються. Старіші записи поки можуть бути недоступні.",
    backfillInterrupted:
      "Завантаження офлайн-даних перервано. Старіші записи можуть бути недоступні.",
    backfillQuota: "Офлайн-дані неповні, бо на пристрої закінчилося місце.",
    backfillDenied: "Офлайн-дані неповні, бо змінився доступ до робочого простору.",
    panelTitle: "Синхронізація",
    empty: "Жодна зміна не чекає на вас.",
    discard: "Відхилити",
    resolve: "Спробувати ще раз",
    hidden:
      "Інші зміни чекають у робочому просторі, до якого ви більше не маєте доступу. Ви можете відхилити їх під час виходу.",
    close: "Закрити",
    Stale: "Запис тим часом змінився. Відхиліть свою зміну та відредагуйте його знову.",
    Blocked: "Сервер відхилив зміну",
    Unconfirmed: "Невідомо, чи сервер прийняв зміну",
    NeedsSignIn: "Увійдіть знову",
    signOutTitle: "Вийти й відхилити зміни?",
    signOutBody:
      "На цьому пристрої є несинхронізовані зміни ({count}). Вихід призведе до їх втрати.",
    signOutConfirm: "Відхилити й вийти",
    signOutCancel: "Залишитися в системі",
  },
  vi: {
    unsynced: "Thay đổi chưa đồng bộ: {count}",
    attention: "Thay đổi cần chú ý: {count}",
    readOnly: "Chỉ đọc: hãy đóng các thẻ cũ của ứng dụng",
    readThrough: "Không có chế độ ngoại tuyến: thay đổi được lưu thẳng lên máy chủ",
    updatePending: "Bản cập nhật đang chờ các thẻ khác đóng lại",
    needsSession: "Đăng nhập lại để đồng bộ",
    backfillIncomplete: "Dữ liệu ngoại tuyến vẫn đang tải. Có thể chưa mở được các bản ghi cũ.",
    backfillInterrupted:
      "Tải dữ liệu ngoại tuyến đã bị gián đoạn. Có thể không mở được các bản ghi cũ.",
    backfillQuota: "Dữ liệu ngoại tuyến chưa đầy đủ vì thiết bị đã hết dung lượng.",
    backfillDenied:
      "Dữ liệu ngoại tuyến chưa đầy đủ vì quyền truy cập không gian làm việc đã thay đổi.",
    panelTitle: "Đồng bộ",
    empty: "Không có thay đổi nào đang chờ bạn.",
    discard: "Hủy bỏ",
    resolve: "Thử lại",
    hidden:
      "Còn thay đổi đang chờ trong một không gian làm việc mà bạn không còn quyền truy cập. Bạn có thể hủy chúng khi đăng xuất.",
    close: "Đóng",
    Stale: "Bản ghi đã thay đổi trong lúc đó. Hãy hủy thay đổi của bạn và chỉnh sửa lại.",
    Blocked: "Máy chủ đã từ chối thay đổi",
    Unconfirmed: "Không rõ máy chủ đã áp dụng thay đổi hay chưa",
    NeedsSignIn: "Đăng nhập lại",
    signOutTitle: "Đăng xuất và hủy thay đổi?",
    signOutBody: "Thiết bị này có {count} thay đổi chưa được đồng bộ. Đăng xuất sẽ làm mất chúng.",
    signOutConfirm: "Hủy và đăng xuất",
    signOutCancel: "Giữ đăng nhập",
  },
});

const backfillLine = (status: Model["sync"]["status"], locale: Locale): string | null => {
  if (status.backfill === "incomplete") return text(locale, "backfillIncomplete");
  if (status.backfill === "interrupted") return text(locale, "backfillInterrupted");
  if (status.backfill === "quota") return text(locale, "backfillQuota");
  if (status.backfill === "denied") return text(locale, "backfillDenied");
  return null;
};

/** One line of state for the header button's label, or `null` when everything is in sync. */
const statusLine = (model: Model, locale: Locale): string | null => {
  const { status } = model.sync;
  if (status.needsSession) return text(locale, "needsSession");
  const backfill = backfillLine(status, locale);
  if (backfill !== null) return backfill;
  if (status.attention > 0) return text(locale, "attention", { count: status.attention });
  // Durable `unsynced` also counts this tab's in-progress sends; only sign-out reads it.
  if (status.deferred > 0) return text(locale, "unsynced", { count: status.deferred });
  if (status.mode === "readOnly") return text(locale, "readOnly");
  if (status.updatePending) return text(locale, "updatePending");
  return status.mode === "readThrough" ? text(locale, "readThrough") : null;
};

const stateLabel = (intent: SyncIntent, locale: Locale): string => {
  if (
    intent.comparison !== undefined ||
    (intent.state === "Stale" && hasReviewConflict(intent.kind))
  )
    return I18n.translator(locale).t("error.staleRevision.title");
  switch (intent.state) {
    case "Stale":
    case "Blocked":
    case "Unconfirmed":
    case "NeedsSignIn":
      return text(locale, intent.state);
    case "InFlight":
      return I18n.translator(locale).t("common.state.sending");
    default:
      return I18n.translator(locale).t("common.state.waitingToSync");
  }
};

const ATTENTION_STATES: ReadonlySet<SyncIntent["state"]> = new Set([
  "Stale",
  "Blocked",
  "Unconfirmed",
  "NeedsSignIn",
]);

/**
 * The header counts every scope of the user, but the panel lists the workspaces the session
 * still has; intents of a lost workspace are discarded at sign-out.
 */
const hiddenAttention = (model: Model): boolean =>
  model.sync.status.attention >
  Arr.filter(model.sync.intents, (row) => ATTENTION_STATES.has(row.state)).length;

const Comparison = (comparison: NonNullable<SyncIntent["comparison"]>, locale: Locale): Markup => {
  const { t } = I18n.translator(locale);
  return (
    <div class="grid gap-2 text-sm sm:grid-cols-2">
      <div>
        {t("templates.conflict.current")} · {comparison.revision}
        <pre class="whitespace-pre-wrap break-all">{comparison.current}</pre>
      </div>
      <div>
        {t("templates.conflict.attempted")}
        <pre class="whitespace-pre-wrap break-all">
          {comparison.attempted ?? t("templates.schedule.detach")}
        </pre>
      </div>
    </div>
  );
};

const rowLabel = (model: Model, intent: SyncIntent, locale: Locale) => {
  const operation = intentKindLabel(locale, intent.kind);
  const scope = intent.scope;
  if (scope._tag !== "Workspace" || model.session._tag !== "SignedIn") return operation;
  const workspace = Arr.findFirst(
    model.session.workspaces,
    (item) => item.id === scope.workspaceId,
  );
  const title = Option.isSome(workspace) ? `${workspace.value.name} · ${operation}` : operation;
  return intent.targetId === null ? title : `${title} · ${intent.targetId}`;
};

const reviewPath = (model: Model, intent: SyncIntent) => {
  const { scope, kind, targetId } = intent;
  if (
    intent.state !== "Stale" ||
    !hasReviewConflict(kind) ||
    scope._tag !== "Workspace" ||
    model.session._tag !== "SignedIn" ||
    model.sync.status.needsSession
  )
    return;
  const workspace = Option.getOrUndefined(
    Arr.findFirst(model.session.workspaces, (w) => w.id === scope.workspaceId),
  );
  const action = kind === "contacts.update" ? "contact.write" : "document.edit";
  if (workspace === undefined || workspace.closed || !ViewModels.roleCan(workspace.role, action))
    return;
  const ws = workspace.slug;
  if (kind === "contacts.update" && Schema.is(ContactId)(targetId))
    return href({ _tag: "Contact", ws, id: targetId, mode: "edit" });
  if (kind === "documents.editDraft" && Schema.is(DocumentId)(targetId))
    return href({ _tag: "DocumentEdit", ws, id: targetId });
};

const ReviewLink = ({
  model,
  intent,
  ctx,
}: Pick<Props, "model" | "ctx"> & { intent: SyncIntent }) => {
  const path = reviewPath(model, intent);
  if (
    path === undefined ||
    Option.getOrUndefined(
      Arr.findFirst(model.sync.intents, (row) => reviewPath(model, row) === path),
    )?.intentId !== intent.intentId
  )
    return null;
  return <LinkButton label={reviewCopy.text(ctx.locale, "open")} href={path} small={true} />;
};

const IntentRow = ({ model, intent, ctx, send }: { intent: SyncIntent } & Props): Markup => (
  <li class="flex flex-col gap-1.5 border-b border-outline-variant py-2 last:border-b-0">
    <span class="text-sm font-medium break-all">{rowLabel(model, intent, ctx.locale)}</span>
    <span class="text-xs text-on-surface-variant">{stateLabel(intent, ctx.locale)}</span>
    {intent.comparison !== undefined && Comparison(intent.comparison, ctx.locale)}
    <span class="flex flex-wrap gap-2">
      <ReviewLink model={model} intent={intent} ctx={ctx} />
      {(intent.state === "Blocked" || intent.comparison?.canRetry === true) &&
        Button({
          label: text(ctx.locale, "resolve"),
          variant: "secondary",
          small: true,
          onClick: send(Message.ClickedResolveIntent({ intent })),
        })}
      {Button({
        label: text(ctx.locale, "discard"),
        variant: "ghost",
        small: true,
        // A send in progress may already have reached the server; discard after it settles.
        disabled: intent.state === "InFlight",
        onClick: send(Message.ClickedDiscardIntent({ intent })),
      })}
    </span>
  </li>
);

const SyncPanel = ({ model, ctx, send }: Props): Markup =>
  Dialog({
    id: "kb-sync-panel",
    title: text(ctx.locale, "panelTitle"),
    onClose: send(Message.ClosedSyncPanel()),
    body: [
      <div class="flex flex-col gap-3">
        {model.sync.status.backfill !== undefined && model.sync.status.backfill !== "complete" && (
          <p class="text-sm text-on-surface-variant" data-slot="sync-backfill" role="status">
            {backfillLine(model.sync.status, ctx.locale)}
          </p>
        )}
        {hiddenAttention(model) && (
          <p class="text-sm text-on-surface-variant" data-slot="sync-hidden">
            {text(ctx.locale, "hidden")}
          </p>
        )}
        {model.sync.intents.length === 0 ? (
          <p class="text-sm text-on-surface-variant">{text(ctx.locale, "empty")}</p>
        ) : (
          <ul class="flex flex-col" data-slot="sync-intents">
            {Arr.map(model.sync.intents, (intent) => (
              <IntentRow model={model} intent={intent} ctx={ctx} send={send} />
            ))}
          </ul>
        )}
      </div>,
    ],
    actions: [
      Button({
        label: text(ctx.locale, "close"),
        variant: "secondary",
        onClick: send(Message.ClosedSyncPanel()),
      }),
    ],
  });

type IndicatorTone = "idle" | "deferred" | "attention";

const indicatorTone = (status: Model["sync"]["status"], backfill: string | null): IndicatorTone => {
  if (status.attention > 0 || backfill !== null) return "attention";
  return status.deferred > 0 ? "deferred" : "idle";
};

const badgeCount = (status: Model["sync"]["status"]): number =>
  status.attention > 0 ? status.attention : status.deferred;

const ICONS = { idle: "check", deferred: "upload", attention: "alert" } as const;

/**
 * Header button, always mounted in its reserved slot (ADR-0018 L3): sends in progress, idle and
 * deferred states change only its icon and absolutely positioned badge, so header siblings never
 * shift. The badge shows `attention`, else `deferred`; durable `unsynced` only guards sign-out.
 */
export const SyncIndicator = ({ model, ctx, send }: Props): Markup => {
  const line = statusLine(model, ctx.locale);
  const backfill = backfillLine(model.sync.status, ctx.locale);
  const tone = indicatorTone(model.sync.status, backfill);
  const count = badgeCount(model.sync.status);
  return (
    <div class="relative" data-slot="sync-status" data-state={line === null ? "idle" : tone}>
      <UiButton onAction={send(Message.ToggledSyncPanel())}>
        <ActionButton
          look="iconGhost"
          data-variant="ghost"
          aria-label={line ?? text(ctx.locale, "panelTitle")}
          aria-haspopup="dialog"
          aria-expanded={String(model.sync.panelOpen)}
          data-testid="sync-status"
        >
          <span class={line === null ? "opacity-50" : undefined}>
            <Icon name={ICONS[line === null ? "idle" : tone]} />
          </span>
          {count > 0 && (
            <span
              class={
                tone === "attention"
                  ? "absolute -top-0.5 -right-0.5 min-w-4.5 rounded-full bg-error px-1 text-center text-xs leading-4.5 text-on-error"
                  : "absolute -top-0.5 -right-0.5 min-w-4.5 rounded-full bg-surface-container-high px-1 text-center text-xs leading-4.5 text-on-surface-variant"
              }
              aria-hidden="true"
            >
              {String(count)}
            </span>
          )}
        </ActionButton>
      </UiButton>
      {backfill !== null && (
        <span
          class="ml-2 hidden max-w-48 truncate align-middle text-xs text-on-surface-variant md:inline-block"
          data-slot="sync-backfill-indicator"
          title={backfill}
        >
          {backfill}
        </span>
      )}
      {model.sync.panelOpen && <SyncPanel model={model} ctx={ctx} send={send} />}
    </div>
  );
};

/** Consent before sign-out deletes unsynced edits (ADR-0014 invariant 5). */
export const SignOutConsent = ({ model, ctx, send }: Props): Markup | null =>
  model.sync.signOut === "confirming"
    ? Dialog({
        id: "kb-sign-out-consent",
        alert: true,
        title: text(ctx.locale, "signOutTitle"),
        onClose: send(Message.CancelledSignOut()),
        body: [
          <p class="text-sm">
            {text(ctx.locale, "signOutBody", { count: model.sync.unsyncedAtSignOut })}
          </p>,
        ],
        actions: [
          Button({
            label: text(ctx.locale, "signOutCancel"),
            variant: "secondary",
            onClick: send(Message.CancelledSignOut()),
          }),
          Button({
            label: text(ctx.locale, "signOutConfirm"),
            variant: "danger",
            onClick: send(Message.ConfirmedDiscardSignOut()),
            testId: "sign-out-discard",
          }),
        ],
      })
    : null;
