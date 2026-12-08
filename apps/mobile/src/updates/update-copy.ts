import type { LocalCopy } from "../i18n/i18n-context";

export const updateCopy = {
  accept: {
    en: "Update",
    cs: "Aktualizovat",
    pl: "Zaktualizuj",
    sk: "Aktualizovať",
    uk: "Оновити",
    vi: "Cập nhật",
  },
  required: {
    en: "Update Kvitbit to continue.",
    cs: "Pokračujte po aktualizaci Kvitbitu.",
    pl: "Zaktualizuj Kvitbit, aby kontynuować.",
    sk: "Ak chcete pokračovať, aktualizujte Kvitbit.",
    uk: "Оновіть Kvitbit, щоб продовжити.",
    vi: "Hãy cập nhật Kvitbit để tiếp tục.",
  },
  downloading: {
    en: "Downloading update…",
    cs: "Stahování aktualizace…",
    pl: "Pobieranie aktualizacji…",
    sk: "Sťahovanie aktualizácie…",
    uk: "Завантаження оновлення…",
    vi: "Đang tải bản cập nhật…",
  },
  working: {
    en: "Preparing update…",
    cs: "Příprava aktualizace…",
    pl: "Przygotowywanie aktualizacji…",
    sk: "Príprava aktualizácie…",
    uk: "Підготовка оновлення…",
    vi: "Đang chuẩn bị bản cập nhật…",
  },
  permission: {
    en: "Allow Kvitbit to install apps in Android settings.",
    cs: "Povolte Kvitbitu instalaci aplikací v nastavení Androidu.",
    pl: "Zezwól aplikacji Kvitbit na instalowanie aplikacji w ustawieniach Androida.",
    sk: "Povoľte aplikácii Kvitbit inštalovať aplikácie v nastaveniach Androidu.",
    uk: "Дозвольте Kvitbit установлювати застосунки в налаштуваннях Android.",
    vi: "Hãy cho phép Kvitbit cài đặt ứng dụng trong cài đặt Android.",
  },
  settings: {
    en: "Open settings",
    cs: "Otevřít nastavení",
    pl: "Otwórz ustawienia",
    sk: "Otvoriť nastavenia",
    uk: "Відкрити налаштування",
    vi: "Mở cài đặt",
  },
  error: {
    en: "The update failed. Try again.",
    cs: "Aktualizace se nezdařila. Zkuste to znovu.",
    pl: "Aktualizacja się nie powiodła. Spróbuj ponownie.",
    sk: "Aktualizácia sa nepodarila. Skúste to znova.",
    uk: "Не вдалося оновити. Спробуйте ще раз.",
    vi: "Cập nhật thất bại. Vui lòng thử lại.",
  },
  retry: {
    en: "Try again",
    cs: "Zkusit znovu",
    pl: "Spróbuj ponownie",
    sk: "Skúsiť znova",
    uk: "Спробувати знову",
    vi: "Thử lại",
  },
  fallback: {
    en: "Download in browser",
    cs: "Stáhnout v prohlížeči",
    pl: "Pobierz w przeglądarce",
    sk: "Stiahnuť v prehliadači",
    uk: "Завантажити в браузері",
    vi: "Tải xuống bằng trình duyệt",
  },
} as const satisfies Readonly<Record<string, LocalCopy>>;

export const updateStatus = {
  idle: { message: undefined, action: updateCopy.accept },
  working: { message: updateCopy.working, action: undefined },
  downloading: { message: updateCopy.downloading, action: undefined },
  permission: { message: updateCopy.permission, action: updateCopy.settings },
  error: { message: updateCopy.error, action: updateCopy.retry },
} as const;
