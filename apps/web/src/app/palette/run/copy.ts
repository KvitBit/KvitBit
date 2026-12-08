/**
 * Toast copy for palette runners. Palette copy is Czech and English only (`copyLocale`: sk reads
 * cs, other locales en), so it lives here rather than in the full i18n catalogs.
 */

import { copyLocale } from "@kvitbit/ui-port/commands";
import * as Fn from "effect/Function";

import type { Locale } from "../../prefs";

const en = {
  issued: "Document issued",
  discarded: "Draft discarded",
  discardQueued: "The draft will be discarded once you are back online",
  sent: "The document is on its way",
  pdfSaved: "PDF downloaded",
  paymentRecorded: "Payment recorded",
  locked: "Document locked",
  unlocked: "Document unlocked",
  cancelled: "Document cancelled",
  finalIssued: "Final invoice issued",
  shareCopied: "Share link created and copied",
  shareCreated: "Share link created",
  shareRevoked: "Share link revoked",
  contactArchived: "Contact archived",
  contactUpdated: "Contact details updated",
  contactCurrent: "Contact details are up to date",
  contactMissing: "The company was not found in the registry",
  contactSaved: "Contact saved",
  expenseRemoved: "Expense deleted",
  itemArchived: "Price list item archived",
  scheduleResumed: "Schedule resumed",
  draftCreated: "Draft created from the template",
  templateArchived: "Template archived",
  invited: "Invitation sent",
  exportStarted: "Export started. The archive will be ready on the Reports page.",
  fxRate: "CNB rate",
  left: "You left the workspace",
  sessionsRevoked: "Other sessions signed out",
  passkeyAdded: "Passkey added",
  joined: "Invitation accepted",
  allRead: "All notifications marked read",
  pushSent: "Test notification sent",
  pushNotDelivered: "The test notification could not be delivered",
  noPushDevices: "No device receives notifications yet",
} as const;

export type ToastKey = keyof typeof en;

const cs: Readonly<Record<ToastKey, string>> = {
  issued: "Doklad vystaven",
  discarded: "Koncept zahozen",
  discardQueued: "Koncept se zahodí, až budete znovu online",
  sent: "Doklad se odesílá",
  pdfSaved: "PDF staženo",
  paymentRecorded: "Platba zaznamenána",
  locked: "Doklad uzamčen",
  unlocked: "Doklad odemčen",
  cancelled: "Doklad stornován",
  finalIssued: "Konečná faktura vystavena",
  shareCopied: "Odkaz ke sdílení vytvořen a zkopírován",
  shareCreated: "Odkaz ke sdílení vytvořen",
  shareRevoked: "Odkaz ke sdílení zrušen",
  contactArchived: "Kontakt archivován",
  contactUpdated: "Údaje kontaktu aktualizovány",
  contactCurrent: "Údaje kontaktu jsou aktuální",
  contactMissing: "Firma nebyla v rejstříku nalezena",
  contactSaved: "Kontakt uložen",
  expenseRemoved: "Náklad smazán",
  itemArchived: "Položka ceníku archivována",
  scheduleResumed: "Plán obnoven",
  draftCreated: "Koncept ze šablony vytvořen",
  templateArchived: "Šablona archivována",
  invited: "Pozvánka odeslána",
  exportStarted: "Export zahájen. Archiv bude připraven v přehledech.",
  fxRate: "Kurz ČNB",
  left: "Opustili jste pracovní prostor",
  sessionsRevoked: "Ostatní relace odhlášeny",
  passkeyAdded: "Přístupový klíč přidán",
  joined: "Pozvánka přijata",
  allRead: "Všechna oznámení označena jako přečtená",
  pushSent: "Zkušební oznámení odesláno",
  pushNotDelivered: "Zkušební oznámení se nepodařilo doručit",
  noPushDevices: "Oznámení zatím nedostává žádné zařízení",
};

export const toast: {
  (key: ToastKey): (locale: Locale) => string;
  (locale: Locale, key: ToastKey): string;
} = Fn.dual(2, (locale: Locale, key: ToastKey): string =>
  copyLocale(locale) === "cs" ? cs[key] : en[key],
);
