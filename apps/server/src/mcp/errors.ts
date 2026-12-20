/**
 * Localized MCP tool error formatting (http-mcp-contracts section 6.8).
 * Core errors inside a tool become a tool result with `isError: true`,
 * `structuredContent: { error: <encoded tagged CoreError> }`, and localized text.
 */

import { McpToolError } from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
import {
  type Action,
  byLocale,
  type CoreError,
  type Locale,
  type Localized,
  type MemberCaller,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { logUnavailable } from "../logging/dependency";
import { emitPreAdmissionOutcome } from "../logging/diagnostics";

const emitConfirmationRejection = Effect.fnUntraced(function* (error: CoreError) {
  if (error._tag !== "Invalid") return;
  const code = error.issues[0]?.code;
  if (code === undefined || !Str.startsWith("mcp.confirmation_")(code)) return;
  yield* emitPreAdmissionOutcome({
    status: 200,
    failureClass:
      code === "mcp.confirmation_required" ? "confirmation_required" : "confirmation_denied",
    reason: code,
    commitCertainty: "none",
    recommendedAction: "correct",
    observationSource: "mcp_transport",
    channel: "mcp",
    route: "/mcp",
  });
});

const encodeError = Schema.encodeEffect(Schema.toCodecJson(McpToolError));
export const encodeToolError = (error: CoreError) =>
  encodeError({ error }).pipe(
    Effect.tap(() => logUnavailable(error)),
    Effect.tap(() => emitConfirmationRejection(error)),
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.JsonObject)),
    Effect.orDie,
  );

/** Actions with a Forbidden label; every Locale must name each one. */
type LabelledAction = Extract<
  Action,
  | "workspace.read"
  | "document.read"
  | "document.history"
  | "document.pdf"
  | "document.draft"
  | "document.edit"
  | "document.issue"
  | "document.send"
  | "document.lock"
  | "document.finalInvoice"
  | "document.correct"
  | "payment.read"
  | "payment.write"
  | "expense.read"
  | "expense.write"
  | "expense.attachment.read"
  | "contact.read"
  | "contact.write"
  | "priceList.read"
  | "template.read"
  | "share.read"
  | "report.run"
>;

type ActionLabels = Readonly<Record<LabelledAction, string>>;

/** Infinitive phrases that complete each locale's Forbidden sentences in `ERROR_COPY`. */
const ACTION_LABELS: Localized<ActionLabels> = {
  cs: {
    "workspace.read": "číst údaje pracovního prostoru",
    "document.read": "číst doklady",
    "document.history": "číst historii dokladu",
    "document.pdf": "stahovat PDF dokladů",
    "document.draft": "vytvářet koncepty",
    "document.edit": "upravovat doklady",
    "document.issue": "vystavovat doklady",
    "document.send": "odesílat doklady",
    "document.lock": "uzamykat doklady",
    "document.finalInvoice": "vystavovat konečné faktury",
    "document.correct": "vystavovat opravné daňové doklady",
    "payment.read": "číst platby",
    "payment.write": "evidovat platby",
    "expense.read": "číst náklady",
    "expense.write": "evidovat náklady",
    "expense.attachment.read": "číst přílohy nákladů",
    "contact.read": "číst kontakty",
    "contact.write": "ukládat kontakty",
    "priceList.read": "číst ceník",
    "template.read": "číst šablony faktur",
    "share.read": "číst sdílené odkazy",
    "report.run": "spouštět přehledy",
  },
  en: {
    "workspace.read": "read Workspace details",
    "document.read": "read documents",
    "document.history": "read document history",
    "document.pdf": "download document PDFs",
    "document.draft": "create drafts",
    "document.edit": "edit documents",
    "document.issue": "issue documents",
    "document.send": "send documents",
    "document.lock": "lock documents",
    "document.finalInvoice": "create final invoices",
    "document.correct": "create credit notes",
    "payment.read": "read payments",
    "payment.write": "record payments",
    "expense.read": "read expenses",
    "expense.write": "record expenses",
    "expense.attachment.read": "read expense attachments",
    "contact.read": "read contacts",
    "contact.write": "save contacts",
    "priceList.read": "read price list items",
    "template.read": "read invoice templates",
    "share.read": "read share links",
    "report.run": "run reports",
  },
  pl: {
    "workspace.read": "przeglądać dane przestrzeni roboczej",
    "document.read": "przeglądać dokumenty",
    "document.history": "przeglądać historię dokumentu",
    "document.pdf": "pobierać pliki PDF dokumentów",
    "document.draft": "tworzyć wersje robocze",
    "document.edit": "edytować dokumenty",
    "document.issue": "wystawiać dokumenty",
    "document.send": "wysyłać dokumenty",
    "document.lock": "blokować dokumenty",
    "document.finalInvoice": "wystawiać faktury końcowe",
    "document.correct": "wystawiać faktury korygujące",
    "payment.read": "przeglądać płatności",
    "payment.write": "rejestrować płatności",
    "expense.read": "przeglądać wydatki",
    "expense.write": "rejestrować wydatki",
    "expense.attachment.read": "przeglądać załączniki wydatków",
    "contact.read": "przeglądać kontakty",
    "contact.write": "zapisywać kontakty",
    "priceList.read": "przeglądać cennik",
    "template.read": "przeglądać szablony faktur",
    "share.read": "przeglądać linki do udostępnienia",
    "report.run": "generować raporty",
  },
  sk: {
    "workspace.read": "čítať údaje pracovného priestoru",
    "document.read": "čítať doklady",
    "document.history": "čítať históriu dokladu",
    "document.pdf": "sťahovať PDF dokladov",
    "document.draft": "vytvárať koncepty",
    "document.edit": "upravovať doklady",
    "document.issue": "vystavovať doklady",
    "document.send": "odosielať doklady",
    "document.lock": "uzamykať doklady",
    "document.finalInvoice": "vystavovať vyúčtovacie faktúry",
    "document.correct": "vystavovať opravné daňové doklady",
    "payment.read": "čítať platby",
    "payment.write": "evidovať platby",
    "expense.read": "čítať náklady",
    "expense.write": "evidovať náklady",
    "expense.attachment.read": "čítať prílohy nákladov",
    "contact.read": "čítať kontakty",
    "contact.write": "ukladať kontakty",
    "priceList.read": "čítať cenník",
    "template.read": "čítať šablóny faktúr",
    "share.read": "čítať zdieľané odkazy",
    "report.run": "spúšťať prehľady",
  },
  uk: {
    "workspace.read": "переглядати дані робочого простору",
    "document.read": "переглядати документи",
    "document.history": "переглядати історію документа",
    "document.pdf": "завантажувати PDF документів",
    "document.draft": "створювати чернетки",
    "document.edit": "редагувати документи",
    "document.issue": "виставляти документи",
    "document.send": "надсилати документи",
    "document.lock": "блокувати документи",
    "document.finalInvoice": "виставляти підсумкові рахунки",
    "document.correct": "виставляти коригувальні податкові документи",
    "payment.read": "переглядати платежі",
    "payment.write": "записувати платежі",
    "expense.read": "переглядати витрати",
    "expense.write": "записувати витрати",
    "expense.attachment.read": "переглядати вкладення до витрат",
    "contact.read": "переглядати контакти",
    "contact.write": "зберігати контакти",
    "priceList.read": "переглядати прайс-лист",
    "template.read": "переглядати шаблони рахунків",
    "share.read": "переглядати посилання для доступу",
    "report.run": "формувати звіти",
  },
  vi: {
    "workspace.read": "xem thông tin không gian làm việc",
    "document.read": "xem chứng từ",
    "document.history": "xem lịch sử chứng từ",
    "document.pdf": "tải xuống PDF chứng từ",
    "document.draft": "tạo bản nháp",
    "document.edit": "chỉnh sửa chứng từ",
    "document.issue": "phát hành chứng từ",
    "document.send": "gửi chứng từ",
    "document.lock": "khóa chứng từ",
    "document.finalInvoice": "phát hành hóa đơn quyết toán",
    "document.correct": "phát hành hóa đơn điều chỉnh",
    "payment.read": "xem các khoản thanh toán",
    "payment.write": "ghi nhận thanh toán",
    "expense.read": "xem chi phí",
    "expense.write": "ghi nhận chi phí",
    "expense.attachment.read": "xem tệp đính kèm của chi phí",
    "contact.read": "xem liên hệ",
    "contact.write": "lưu liên hệ",
    "priceList.read": "xem bảng giá",
    "template.read": "xem mẫu hóa đơn",
    "share.read": "xem liên kết chia sẻ",
    "report.run": "chạy báo cáo",
  },
};

const actionLabel = (action: Action, locale: Locale): string => {
  const labels: Partial<Record<Action, string>> = byLocale(locale, ACTION_LABELS);
  return labels[action] ?? action;
};

/** One locale's tool error sentences; `suffix` is `""` or ` (<detail>)`. */
interface ErrorCopy {
  readonly readOnly: (label: string) => string;
  readonly missingScope: (label: string) => string;
  readonly roleForbidden: (role: string, label: string) => string;
  readonly notFound: (entity: string, id: string) => string;
  readonly invalid: (details: string) => string;
  readonly revisionChanged: (revision: number | undefined) => string;
  readonly documentLocked: string;
  readonly illegalTransition: (suffix: string) => string;
  readonly duplicate: (suffix: string) => string;
  readonly idempotencyMismatch: string;
  readonly conflict: string;
  readonly unavailable: (dependency: string) => string;
}

const ERROR_COPY: Localized<ErrorCopy> = {
  cs: {
    readOnly: (label) =>
      `Toto připojení je pouze pro čtení. Znovu připojte Kvitbit s přístupem pro čtení i zápis, abyste mohli ${label}.`,
    missingScope: (label) =>
      `Toto připojení nemá oprávnění ${label}. Znovu připojte Kvitbit s potřebným přístupem.`,
    roleForbidden: (role, label) =>
      `Vaše role v tomto pracovním prostoru (${role}) nemůže ${label}.`,
    notFound: (entity, id) => `Záznam ${entity} (${id}) nebyl nalezen.`,
    invalid: (details) => `Neplatný požadavek: ${details}.`,
    revisionChanged: (revision) =>
      `Záznam byl mezitím změněn (aktuální revize ${revision ?? "neznámá"}). Načtěte jej znovu.`,
    documentLocked: "Doklad je uzamčen a nelze jej upravit.",
    illegalTransition: (suffix) => `Operaci nelze v aktuálním stavu dokladu provést${suffix}.`,
    duplicate: (suffix) => `Duplicitní záznam${suffix}.`,
    idempotencyMismatch: "Stejný klíč idempotence byl již použit s jinými parametry.",
    conflict: "Konflikt.",
    unavailable: (dependency) =>
      `Služba ${dependency} je dočasně nedostupná. Zkuste to prosím později.`,
  },
  en: {
    readOnly: (label) =>
      `This connection is read only. Reconnect Kvitbit with read and write access to ${label}.`,
    missingScope: (label) =>
      `This connection does not have access to ${label}. Reconnect Kvitbit with the required scopes.`,
    roleForbidden: (role, label) => `Your role in this Workspace (${role}) cannot ${label}.`,
    notFound: (entity, id) => `${entity} (${id}) was not found.`,
    invalid: (details) => `Invalid request: ${details}.`,
    revisionChanged: (revision) =>
      `The record changed since you last read it (current revision ${revision ?? "unknown"}). Read it again before retrying.`,
    documentLocked: "The document is locked and cannot be modified.",
    illegalTransition: (suffix) => `Operation is not allowed in the current state${suffix}.`,
    duplicate: (suffix) => `Duplicate record${suffix}.`,
    idempotencyMismatch: "The same idempotency key was already used with different arguments.",
    conflict: "Conflict.",
    unavailable: (dependency) =>
      `Service ${dependency} is temporarily unavailable. Please try again later.`,
  },
  pl: {
    readOnly: (label) =>
      `To połączenie jest tylko do odczytu. Połącz ponownie Kvitbit z dostępem do odczytu i zapisu, aby móc ${label}.`,
    missingScope: (label) =>
      `To połączenie nie ma uprawnień, aby ${label}. Połącz ponownie Kvitbit z wymaganymi uprawnieniami.`,
    roleForbidden: (role, label) =>
      `Twoja rola w tej przestrzeni roboczej (${role}) nie ma uprawnień, aby ${label}.`,
    notFound: (entity, id) => `Nie znaleziono rekordu ${entity} (${id}).`,
    invalid: (details) => `Nieprawidłowe żądanie: ${details}.`,
    revisionChanged: (revision) =>
      `Rekord zmienił się od ostatniego odczytu (bieżąca wersja ${revision ?? "nieznana"}). Odczytaj go ponownie przed kolejną próbą.`,
    documentLocked: "Dokument jest zablokowany i nie można go zmienić.",
    illegalTransition: (suffix) =>
      `Tej operacji nie można wykonać w obecnym stanie dokumentu${suffix}.`,
    duplicate: (suffix) => `Zduplikowany rekord${suffix}.`,
    idempotencyMismatch: "Ten sam klucz idempotencji został już użyty z innymi argumentami.",
    conflict: "Konflikt.",
    unavailable: (dependency) =>
      `Usługa ${dependency} jest chwilowo niedostępna. Spróbuj ponownie później.`,
  },
  sk: {
    readOnly: (label) =>
      `Toto pripojenie je iba na čítanie. Znova pripojte Kvitbit s prístupom na čítanie aj zápis, aby ste mohli ${label}.`,
    missingScope: (label) =>
      `Toto pripojenie nemá oprávnenie ${label}. Znova pripojte Kvitbit s potrebným prístupom.`,
    roleForbidden: (role, label) =>
      `Vaša rola v tomto pracovnom priestore (${role}) nemôže ${label}.`,
    notFound: (entity, id) => `Záznam ${entity} (${id}) sa nenašiel.`,
    invalid: (details) => `Neplatná požiadavka: ${details}.`,
    revisionChanged: (revision) =>
      `Záznam sa medzitým zmenil (aktuálna verzia ${revision ?? "neznáma"}). Načítajte ho znova.`,
    documentLocked: "Doklad je uzamknutý a nemožno ho upraviť.",
    illegalTransition: (suffix) => `Operáciu nemožno v aktuálnom stave dokladu vykonať${suffix}.`,
    duplicate: (suffix) => `Duplicitný záznam${suffix}.`,
    idempotencyMismatch: "Rovnaký kľúč idempotencie už bol použitý s inými parametrami.",
    conflict: "Konflikt.",
    unavailable: (dependency) =>
      `Služba ${dependency} je dočasne nedostupná. Skúste to, prosím, neskôr.`,
  },
  uk: {
    readOnly: (label) =>
      `Це підключення лише для читання. Повторно підключіть Kvitbit із доступом на читання й запис, щоб мати змогу ${label}.`,
    missingScope: (label) =>
      `Це підключення не має дозволу ${label}. Повторно підключіть Kvitbit із потрібними областями доступу.`,
    roleForbidden: (role, label) =>
      `Ваша роль у цьому робочому просторі (${role}) не дозволяє ${label}.`,
    notFound: (entity, id) => `Запис ${entity} (${id}) не знайдено.`,
    invalid: (details) => `Некоректний запит: ${details}.`,
    revisionChanged: (revision) =>
      `Запис змінився після вашого останнього читання (поточна версія ${revision ?? "невідома"}). Прочитайте його ще раз, перш ніж повторити спробу.`,
    documentLocked: "Документ заблоковано, його не можна змінити.",
    illegalTransition: (suffix) => `У поточному стані документа ця операція неможлива${suffix}.`,
    duplicate: (suffix) => `Дублікат запису${suffix}.`,
    idempotencyMismatch: "Той самий ключ ідемпотентності вже використано з іншими аргументами.",
    conflict: "Конфлікт.",
    unavailable: (dependency) => `Сервіс ${dependency} тимчасово недоступний. Спробуйте пізніше.`,
  },
  vi: {
    readOnly: (label) =>
      `Kết nối này chỉ có quyền đọc. Hãy kết nối lại Kvitbit với quyền đọc và ghi để ${label}.`,
    missingScope: (label) =>
      `Kết nối này không có quyền ${label}. Hãy kết nối lại Kvitbit với các phạm vi cần thiết.`,
    roleForbidden: (role, label) =>
      `Vai trò của bạn trong không gian làm việc này (${role}) không được phép ${label}.`,
    notFound: (entity, id) => `Không tìm thấy bản ghi ${entity} (${id}).`,
    invalid: (details) => `Yêu cầu không hợp lệ: ${details}.`,
    revisionChanged: (revision) =>
      `Bản ghi đã thay đổi kể từ lần bạn đọc gần nhất (phiên bản hiện tại ${revision ?? "không xác định"}). Hãy đọc lại trước khi thử lại.`,
    documentLocked: "Chứng từ đã bị khóa và không thể chỉnh sửa.",
    illegalTransition: (suffix) =>
      `Không thể thực hiện thao tác này ở trạng thái hiện tại của chứng từ${suffix}.`,
    duplicate: (suffix) => `Bản ghi trùng lặp${suffix}.`,
    idempotencyMismatch: "Khóa idempotency này đã được dùng với các đối số khác.",
    conflict: "Xung đột.",
    unavailable: (dependency) =>
      `Dịch vụ ${dependency} tạm thời không khả dụng. Vui lòng thử lại sau.`,
  },
};

const hasAnyWriteScope = (caller: MemberCaller): boolean => {
  if (caller.scopes === "all") return true;
  return Arr.some(caller.scopes, (scope) => Str.endsWith(":write")(scope));
};

/**
 * Formats a `Forbidden{action}` message per section 6.8:
 * - Role allows the action, grant does not -> explains read-only / reconnect with write access.
 * - Role does not allow the action -> names the role in this Workspace.
 */
const formatForbiddenText = (action: Action, caller: MemberCaller): string => {
  const copy = byLocale(caller.locale, ERROR_COPY);
  const label = actionLabel(action, caller.locale);
  if (!can({ ...caller, scopes: "all" }, action)) return copy.roleForbidden(caller.role, label);
  return hasAnyWriteScope(caller) ? copy.missingScope(label) : copy.readOnly(label);
};

const detailSuffix = (detail: string | undefined): string =>
  detail === undefined ? "" : ` (${detail})`;

const formatConflictText = (copy: ErrorCopy, error: Extract<CoreError, { _tag: "Conflict" }>) => {
  switch (error.reason) {
    case "revision_changed":
      return copy.revisionChanged(error.currentRevision);
    case "document_locked":
      return copy.documentLocked;
    case "illegal_transition":
      return copy.illegalTransition(detailSuffix(error.detail));
    case "duplicate":
      return copy.duplicate(detailSuffix(error.detail));
    case "idempotency_mismatch":
      return copy.idempotencyMismatch;
    default:
      return copy.conflict;
  }
};

const formatIssues = (error: Extract<CoreError, { _tag: "Invalid" }>): string =>
  Arr.join(
    Arr.map(error.issues, (issue) =>
      issue.path.length > 0
        ? `${Arr.join(Arr.map(issue.path, String), ".")}: ${issue.code}`
        : issue.code,
    ),
    "; ",
  );

export const formatCoreErrorText =
  (caller: MemberCaller) =>
  (error: CoreError): string => {
    const copy = byLocale(caller.locale, ERROR_COPY);
    switch (error._tag) {
      case "Forbidden":
        return formatForbiddenText(error.action, caller);
      case "NotFound":
        return copy.notFound(error.entity, error.id);
      case "Invalid":
        return copy.invalid(formatIssues(error));
      case "Conflict":
        return formatConflictText(copy, error);
      case "Unavailable":
        return copy.unavailable(error.dependency);
    }
  };

export interface McpToolCallResult {
  readonly isError: boolean;
  readonly content: ReadonlyArray<
    | { readonly type: "text"; readonly text: string }
    | {
        readonly type: "resource_link";
        readonly uri: string;
        readonly name: string;
        readonly mimeType: string;
        readonly description?: string;
      }
    | {
        readonly type: "resource";
        readonly resource: {
          readonly uri: string;
          readonly mimeType: string;
          readonly blob: string;
        };
      }
  >;
  readonly structuredContent?: Schema.JsonObject;
}

export const coreErrorToolResult = (caller: MemberCaller) => (error: CoreError) =>
  encodeToolError(error).pipe(
    Effect.map(
      (structuredContent): McpToolCallResult => ({
        isError: true,
        content: [{ type: "text", text: formatCoreErrorText(caller)(error) }],
        structuredContent,
      }),
    ),
  );
