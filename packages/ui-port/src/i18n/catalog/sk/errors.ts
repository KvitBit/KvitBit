import type { LocaleSection } from "../../types";
import type { errors as en } from "../en/errors";

export const errors = {
  "error.network": "Nedá sa spojiť s Kvitbitom. Skontrolujte pripojenie a skúste to znova.",
  "error.offline": "Ste offline.",
  "error.pendingSync": "Počkajte, kým sa odošlú čakajúce zmeny, a skúste to znova.",
  "error.timeout": "Server neodpovedal včas. Skúste to, prosím, znova.",
  "error.cancelled": "Požiadavka bola zrušená.",
  "error.unknown": "Na našej strane sa niečo pokazilo. Skúste to, prosím, znova.",
  "error.unknownWithId": "Na našej strane sa niečo pokazilo. ID požiadavky: {requestId}",
  "error.invalid": "Niektoré polia si vyžadujú vašu pozornosť.",
  "error.review.archived": "Tento kontakt bol archivovaný.",
  "error.review.issued": "Tento doklad už nie je koncept.",
  "error.review.unknown": "Hodnota nie je dostupná. Voľba Aktuálne ponechá hodnotu na serveri.",
  "error.notFound": "Táto položka neexistuje alebo bola odstránená.",
  "error.forbidden": "Vaša rola túto akciu neumožňuje.",
  "error.unauthorized.missing": "Ak chcete pokračovať, prihláste sa.",
  "error.unauthorized.invalid": "Vaše prihlásenie už neplatí. Prihláste sa, prosím, znova.",
  "error.unauthorized.expired": "Platnosť prihlásenia vypršala. Prihláste sa, prosím, znova.",
  "error.unauthorized.credential_not_allowed":
    "Tento spôsob prihlásenia sa pre túto akciu nedá použiť.",
  "error.unauthorized.reauthentication_required":
    "Z bezpečnostných dôvodov sa, prosím, prihláste znova.",
  "error.invalidBotProof": "Overenie, že nie ste robot, vypršalo. Skúste to znova.",
  "error.originRejected": "Požiadavka prišla z nedôveryhodnej stránky a bola zablokovaná.",
  "error.preconditionFailed": "Medzitým to zmenil niekto iný.",
  "error.preconditionRequired":
    "Aplikácia je zastaraná. Načítajte stránku znova a skúste to ešte raz.",
  "error.payloadTooLarge": "Súbor je príliš veľký. Limit je {megabytes} MB.",
  "error.rateLimited": "Príliš veľa pokusov. Skúste to znova o {seconds} s.",
  "error.conflict.revision_changed": "Medzitým to zmenil niekto iný. Načítajte najnovšiu verziu.",
  "error.conflict.document_locked": "Tento doklad je uzamknutý proti úpravám.",
  "error.conflict.illegal_transition": "Túto akciu v aktuálnom stave nemožno vykonať.",
  "error.conflict.duplicate": "Toto už existuje.",
  "error.conflict.idempotency_mismatch":
    "Táto požiadavka už bola odoslaná s inými údajmi. Načítajte stránku a skúste to znova.",
  "error.unavailable.company_registry": "Register ARES neodpovedá. Údaje môžete vyplniť ručne.",
  "error.unavailable.exchange_rates": "Kurzy ČNB teraz nie sú k dispozícii.",
  "error.unavailable.blob_storage": "Úložisko súborov teraz nie je k dispozícii. Skúste to neskôr.",
  "error.unavailable.database": "Kvitbit je dočasne nedostupný. Skúste to o chvíľu.",
  "error.unavailable.address_book": "Adresár sa nepodarilo načítať. Skúste to o chvíľu.",
  "error.unavailable.retryIn": "Skúste to znova o {seconds} s.",
  "error.staleRevision.title": "Stránka nie je aktuálna",
  "error.staleRevision.body":
    "Niekto iný uložil zmeny. Načítajte najnovšiu verziu a svoje úpravy urobte znova.",
} as const satisfies LocaleSection<"sk", typeof en>;
