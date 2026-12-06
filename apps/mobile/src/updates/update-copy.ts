export const updateCopy = {
  accept: { en: "Update", cs: "Aktualizovat" },
  required: {
    en: "Update Kvitbit to continue.",
    cs: "Pokračujte po aktualizaci Kvitbitu.",
  },
  downloading: { en: "Downloading update…", cs: "Stahování aktualizace…" },
  working: { en: "Preparing update…", cs: "Příprava aktualizace…" },
  permission: {
    en: "Allow Kvitbit to install apps in Android settings.",
    cs: "Povolte Kvitbitu instalaci aplikací v nastavení Androidu.",
  },
  settings: { en: "Open settings", cs: "Otevřít nastavení" },
  error: {
    en: "The update failed. Try again.",
    cs: "Aktualizace se nezdařila. Zkuste to znovu.",
  },
  retry: { en: "Try again", cs: "Zkusit znovu" },
  fallback: { en: "Download in browser", cs: "Stáhnout v prohlížeči" },
} as const;

export const updateStatus = {
  idle: { message: undefined, action: updateCopy.accept },
  working: { message: updateCopy.working, action: undefined },
  downloading: { message: updateCopy.downloading, action: undefined },
  permission: { message: updateCopy.permission, action: updateCopy.settings },
  error: { message: updateCopy.error, action: updateCopy.retry },
} as const;
