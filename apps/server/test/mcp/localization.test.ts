import { describe, expect, test } from "bun:test";
import {
  type Action,
  Conflict,
  type CoreError,
  Forbidden,
  Invalid,
  LOCALES,
  type Locale,
  type Localized,
  type MemberCaller,
  NotFound,
  type Role,
  type Scope,
  Unavailable,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { formatCoreErrorText } from "../../src/mcp/errors";
import { guideMarkdown } from "../../src/mcp/guide";

const codeSpans = (markdown: string): ReadonlySet<string> =>
  new Set(Arr.map(Arr.fromIterable(Str.matchAll(/`[^`]+`/g)(markdown)), (match) => match[0]));

const headings = (markdown: string): number =>
  Arr.filter(Str.split("\n")(markdown), Str.startsWith("## ")).length;

describe("kvitbit://guide", () => {
  const en = guideMarkdown("en");

  test("every Locale has its own guide", () => {
    const guides = Arr.map(LOCALES, (locale) => guideMarkdown(locale));
    expect(new Set(guides).size).toBe(LOCALES.length);
    for (const guide of guides) {
      expect(guide).toStartWith("# ");
      expect(headings(guide)).toBe(headings(en));
      for (const name of ["issue_document", "create_credit_note", "mcp.confirmation_expired"]) {
        expect(guide).toContain(`\`${name}\``);
      }
    }
  });

  test.each(["pl", "sk", "uk", "vi"] as const)(
    "%s keeps every code identifier of the English guide",
    (locale) => {
      expect(codeSpans(guideMarkdown(locale))).toEqual(codeSpans(en));
    },
  );

  test("translated guides open with their localized title", () => {
    const titles: Localized<string> = {
      cs: "# Průvodce Kvitbit MCP",
      en: "# Kvitbit MCP Guide",
      pl: "# Przewodnik po Kvitbit MCP",
      sk: "# Sprievodca Kvitbit MCP",
      uk: "# Посібник з Kvitbit MCP",
      vi: "# Hướng dẫn Kvitbit MCP",
    };
    for (const locale of LOCALES) {
      expect(Arr.headNonEmpty(Str.split("\n")(guideMarkdown(locale)))).toBe(titles[locale]);
    }
  });
});

const caller = (
  locale: Locale,
  role: Role,
  scopes: MemberCaller["scopes"] = "all",
): MemberCaller => ({
  _tag: "Member",
  userId: UserId.make("01950000-0000-7000-8000-000000000001"),
  workspaceId: WorkspaceId.make("01950000-0000-7000-8000-000000000002"),
  role,
  scopes,
  locale,
  channel: "mcp",
  client: null,
});

interface Case {
  readonly name: string;
  readonly role: Role;
  readonly scopes: "all" | ReadonlyArray<Scope>;
  readonly error: CoreError;
  readonly expected: Localized<string>;
}

const issue: Action = "document.issue";

const cases: ReadonlyArray<Case> = [
  {
    name: "Forbidden on a read-only grant",
    role: "member",
    scopes: ["documents:read"],
    error: Forbidden.make({ action: issue }),
    expected: {
      cs: "Toto připojení je pouze pro čtení. Znovu připojte Kvitbit s přístupem pro čtení i zápis, abyste mohli vystavovat doklady.",
      en: "This connection is read only. Reconnect Kvitbit with read and write access to issue documents.",
      pl: "To połączenie jest tylko do odczytu. Połącz ponownie Kvitbit z dostępem do odczytu i zapisu, aby móc wystawiać dokumenty.",
      sk: "Toto pripojenie je iba na čítanie. Znova pripojte Kvitbit s prístupom na čítanie aj zápis, aby ste mohli vystavovať doklady.",
      uk: "Це підключення лише для читання. Повторно підключіть Kvitbit із доступом на читання й запис, щоб мати змогу виставляти документи.",
      vi: "Kết nối này chỉ có quyền đọc. Hãy kết nối lại Kvitbit với quyền đọc và ghi để phát hành chứng từ.",
    },
  },
  {
    name: "Forbidden on a grant missing the scope",
    role: "member",
    scopes: ["documents:read", "contacts:write"],
    error: Forbidden.make({ action: "document.correct" }),
    expected: {
      cs: "Toto připojení nemá oprávnění vystavovat opravné daňové doklady. Znovu připojte Kvitbit s potřebným přístupem.",
      en: "This connection does not have access to create credit notes. Reconnect Kvitbit with the required scopes.",
      pl: "To połączenie nie ma uprawnień, aby wystawiać faktury korygujące. Połącz ponownie Kvitbit z wymaganymi uprawnieniami.",
      sk: "Toto pripojenie nemá oprávnenie vystavovať opravné daňové doklady. Znova pripojte Kvitbit s potrebným prístupom.",
      uk: "Це підключення не має дозволу виставляти коригувальні податкові документи. Повторно підключіть Kvitbit із потрібними областями доступу.",
      vi: "Kết nối này không có quyền phát hành hóa đơn điều chỉnh. Hãy kết nối lại Kvitbit với các phạm vi cần thiết.",
    },
  },
  {
    name: "Forbidden by role",
    role: "accountant",
    scopes: "all",
    error: Forbidden.make({ action: issue }),
    expected: {
      cs: "Vaše role v tomto pracovním prostoru (accountant) nemůže vystavovat doklady.",
      en: "Your role in this Workspace (accountant) cannot issue documents.",
      pl: "Twoja rola w tej przestrzeni roboczej (accountant) nie ma uprawnień, aby wystawiać dokumenty.",
      sk: "Vaša rola v tomto pracovnom priestore (accountant) nemôže vystavovať doklady.",
      uk: "Ваша роль у цьому робочому просторі (accountant) не дозволяє виставляти документи.",
      vi: "Vai trò của bạn trong không gian làm việc này (accountant) không được phép phát hành chứng từ.",
    },
  },
  {
    name: "NotFound",
    role: "owner",
    scopes: "all",
    error: NotFound.make({ entity: "Contact", id: "c-1" }),
    expected: {
      cs: "Záznam Contact (c-1) nebyl nalezen.",
      en: "Contact (c-1) was not found.",
      pl: "Nie znaleziono rekordu Contact (c-1).",
      sk: "Záznam Contact (c-1) sa nenašiel.",
      uk: "Запис Contact (c-1) не знайдено.",
      vi: "Không tìm thấy bản ghi Contact (c-1).",
    },
  },
  {
    name: "Conflict with a detail",
    role: "owner",
    scopes: "all",
    error: Conflict.make({ reason: "duplicate", detail: "payment.has_tax_document" }),
    expected: {
      cs: "Duplicitní záznam (payment.has_tax_document).",
      en: "Duplicate record (payment.has_tax_document).",
      pl: "Zduplikowany rekord (payment.has_tax_document).",
      sk: "Duplicitný záznam (payment.has_tax_document).",
      uk: "Дублікат запису (payment.has_tax_document).",
      vi: "Bản ghi trùng lặp (payment.has_tax_document).",
    },
  },
  {
    name: "Conflict on a stale revision",
    role: "owner",
    scopes: "all",
    error: Conflict.make({ reason: "revision_changed" }),
    expected: {
      cs: "Záznam byl mezitím změněn (aktuální revize neznámá). Načtěte jej znovu.",
      en: "The record changed since you last read it (current revision unknown). Read it again before retrying.",
      pl: "Rekord zmienił się od ostatniego odczytu (bieżąca wersja nieznana). Odczytaj go ponownie przed kolejną próbą.",
      sk: "Záznam sa medzitým zmenil (aktuálna verzia neznáma). Načítajte ho znova.",
      uk: "Запис змінився після вашого останнього читання (поточна версія невідома). Прочитайте його ще раз, перш ніж повторити спробу.",
      vi: "Bản ghi đã thay đổi kể từ lần bạn đọc gần nhất (phiên bản hiện tại không xác định). Hãy đọc lại trước khi thử lại.",
    },
  },
  {
    name: "Invalid",
    role: "owner",
    scopes: "all",
    error: Invalid.make({
      issues: [{ path: ["lines", 0, "vat"], code: "vat.not_allowed_for_regime" }],
    }),
    expected: {
      cs: "Neplatný požadavek: lines.0.vat: vat.not_allowed_for_regime.",
      en: "Invalid request: lines.0.vat: vat.not_allowed_for_regime.",
      pl: "Nieprawidłowe żądanie: lines.0.vat: vat.not_allowed_for_regime.",
      sk: "Neplatná požiadavka: lines.0.vat: vat.not_allowed_for_regime.",
      uk: "Некоректний запит: lines.0.vat: vat.not_allowed_for_regime.",
      vi: "Yêu cầu không hợp lệ: lines.0.vat: vat.not_allowed_for_regime.",
    },
  },
  {
    name: "Unavailable",
    role: "owner",
    scopes: "all",
    error: Unavailable.make({ dependency: "exchange_rates" }),
    expected: {
      cs: "Služba exchange_rates je dočasně nedostupná. Zkuste to prosím později.",
      en: "Service exchange_rates is temporarily unavailable. Please try again later.",
      pl: "Usługa exchange_rates jest chwilowo niedostępna. Spróbuj ponownie później.",
      sk: "Služba exchange_rates je dočasne nedostupná. Skúste to, prosím, neskôr.",
      uk: "Сервіс exchange_rates тимчасово недоступний. Спробуйте пізніше.",
      vi: "Dịch vụ exchange_rates tạm thời không khả dụng. Vui lòng thử lại sau.",
    },
  },
];

describe("MCP tool error text", () => {
  for (const { name, role, scopes, error, expected } of cases) {
    test.each([...LOCALES])(`${name} in %s`, (locale) => {
      expect(error.pipe(formatCoreErrorText(caller(locale, role, scopes)))).toBe(expected[locale]);
    });
  }

  test("every Locale localizes every Conflict reason differently from English", () => {
    const reasons = [
      "revision_changed",
      "document_locked",
      "illegal_transition",
      "duplicate",
      "idempotency_mismatch",
    ] as const;
    for (const locale of Arr.filter(LOCALES, (candidate) => candidate !== "en")) {
      for (const reason of reasons) {
        const error = Conflict.make({ reason, currentRevision: 3 });
        const text = error.pipe(formatCoreErrorText(caller(locale, "owner")));
        expect(text).not.toBe(error.pipe(formatCoreErrorText(caller("en", "owner"))));
      }
    }
  });
});
