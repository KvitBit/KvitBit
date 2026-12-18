/**
 * The palette chrome's own copy (the command titles and section names live in
 * `@kvitbit/ui-port/commands`). Covers all 6 UI locales (`cs`, `en`, `pl`, `sk`, `uk`, `vi`).
 */

import type { Localized } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

import type { Locale } from "../prefs";

const en = {
  title: "Command palette",
  trigger: "Search",
  triggerLabel: "Search and run commands",
  results: "{count} results",
  oneResult: "1 result",
  noResults: "No results",
  noActions: "Nothing to do with this record yet",
  running: "Running…",
  done: "Done",
  cancel: "Cancel",
  paramPrompt: "Type {label} and press Enter",
  paramMissing: "Fill in {label} first",
  workspace: "Workspace",
  pendingRecord: "This record is waiting to sync",
  close: "Close",
  feedbackUnavailable: "Feedback is not turned on for this account",
} as const;

type Key = keyof typeof en;

const cs: Readonly<Record<Key, string>> = {
  title: "Paleta příkazů",
  trigger: "Hledat",
  triggerLabel: "Hledat a spouštět příkazy",
  results: "Výsledků: {count}",
  oneResult: "1 výsledek",
  noResults: "Žádné výsledky",
  noActions: "S tímto záznamem zatím nelze nic dělat",
  running: "Probíhá…",
  done: "Hotovo",
  cancel: "Zrušit",
  paramPrompt: "Zadejte {label} a stiskněte Enter",
  paramMissing: "Nejdřív vyplňte {label}",
  workspace: "Pracovní prostor",
  pendingRecord: "Záznam čeká na synchronizaci",
  close: "Zavřít",
  feedbackUnavailable: "Zpětná vazba není pro tento účet zapnutá",
};

const pl: Readonly<Record<Key, string>> = {
  title: "Paleta poleceń",
  trigger: "Szukaj",
  triggerLabel: "Szukaj i uruchamiaj polecenia",
  results: "Wyników: {count}",
  oneResult: "1 wynik",
  noResults: "Brak wyników",
  noActions: "Dla tego rekordu nie ma jeszcze żadnych akcji",
  running: "Wykonywanie…",
  done: "Gotowe",
  cancel: "Anuluj",
  paramPrompt: "Wpisz {label} i naciśnij Enter",
  paramMissing: "Najpierw wpisz {label}",
  workspace: "Przestrzeń robocza",
  pendingRecord: "Ten rekord oczekuje na synchronizację",
  close: "Zamknij",
  feedbackUnavailable: "Opinie nie są włączone dla tego konta",
};

const sk: Readonly<Record<Key, string>> = {
  title: "Paleta príkazov",
  trigger: "Hľadať",
  triggerLabel: "Hľadať a spúšťať príkazy",
  results: "Výsledkov: {count}",
  oneResult: "1 výsledok",
  noResults: "Žiadne výsledky",
  noActions: "S týmto záznamom zatiaľ nemožno nič robiť",
  running: "Prebieha…",
  done: "Hotovo",
  cancel: "Zrušiť",
  paramPrompt: "Zadajte {label} a stlačte Enter",
  paramMissing: "Najskôr vyplňte {label}",
  workspace: "Pracovný priestor",
  pendingRecord: "Záznam čaká na synchronizáciu",
  close: "Zavrieť",
  feedbackUnavailable: "Spätná väzba nie je pre tento účet zapnutá",
};

const uk: Readonly<Record<Key, string>> = {
  title: "Палітра команд",
  trigger: "Пошук",
  triggerLabel: "Пошук і запуск команд",
  results: "Результатів: {count}",
  oneResult: "1 результат",
  noResults: "Нічого не знайдено",
  noActions: "Для цього запису поки немає доступних дій",
  running: "Виконання…",
  done: "Готово",
  cancel: "Скасувати",
  paramPrompt: "Введіть {label} і натисніть Enter",
  paramMissing: "Спочатку заповніть {label}",
  workspace: "Робочий простір",
  pendingRecord: "Цей запис очікує синхронізації",
  close: "Закрити",
  feedbackUnavailable: "Зворотний зв’язок вимкнено для цього облікового запису",
};

const vi: Readonly<Record<Key, string>> = {
  title: "Bảng lệnh",
  trigger: "Tìm kiếm",
  triggerLabel: "Tìm kiếm và chạy lệnh",
  results: "{count} kết quả",
  oneResult: "1 kết quả",
  noResults: "Không có kết quả",
  noActions: "Chưa có thao tác nào cho bản ghi này",
  running: "Đang chạy…",
  done: "Xong",
  cancel: "Hủy",
  paramPrompt: "Nhập {label} và nhấn Enter",
  paramMissing: "Hãy điền {label} trước",
  workspace: "Không gian làm việc",
  pendingRecord: "Bản ghi này đang chờ đồng bộ",
  close: "Đóng",
  feedbackUnavailable: "Phản hồi chưa được bật cho tài khoản này",
};

const TEXT: Localized<Readonly<Record<Key, string>>> = { cs, en, pl, sk, uk, vi };

/** Chrome text with `{name}` placeholders filled in (split and join keep `$&` literal). */
export const chrome =
  (locale: Locale) =>
  (key: Key, params: Readonly<Record<string, string>> = {}): string =>
    Arr.reduce(Rec.toEntries(params), TEXT[locale][key], (filled, [name, value]) =>
      Arr.join(Str.split(`{${name}}`)(filled), value),
    );
