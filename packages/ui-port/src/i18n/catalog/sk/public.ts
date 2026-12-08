import type { LocaleSection } from "../../types";
import type { publicScreens as en } from "../en/public";

export const publicScreens = {
  "public.mcp.title": "Kvitbit MCP — dokumentácia",
  "public.mcp.remote": "Vzdialené MCP",
  "public.mcp.connect":
    "Pripojte klienta MCP k /mcp na tomto webe cez Streamable HTTP. Metadáta chráneného prostriedku OAuth uvádzajú autorizačný server a rozsahy, o ktoré môžete požiadať. Pri každej operácii v pracovnom priestore sa kontroluje aj vaša rola.",
  "public.mcp.oauth": "Metadáta chráneného prostriedku OAuth",
  "public.mcp.serverCard": "Karta servera MCP",
  "public.mcp.scopes": "Rozsahy oprávnení OAuth",
  "public.mcp.tools": "Vzdialené nástroje",
  "public.mcp.resources": "Vzdialené zdroje",
  "public.mcp.other": "Ďalšie možnosti integrácie",
  "public.mcp.rest": "Dokumentácia REST API",
  "public.mcp.markdown": "Verzia tejto stránky v Markdowne",
  "public.mcp.browser":
    "V prehliadači s podporou WebMCP môžu asistenti čítať informácie o webe a aktuálnej stránke, otvárať verejné stránky a zobraziť možnosti vzdialeného MCP.",
  "public.mcp.workspace":
    "Prihlásený používateľ s aktívnym pracovným priestorom môže čítať informácie o pracovných priestoroch, dokladoch, kontaktoch, nákladoch a prehľadoch a vyhľadávať firmy v ARES. Nástroj na koncept uloží nevystavenú faktúru a otvorí jej editor na kontrolu.",
  "public.landing.documentTitle": "Fakturácia pre českých IT profesionálov",
  "public.landing.title": "Fakturácia pre českých živnostníkov a malé firmy",
  "public.landing.subtitle":
    "Vystavte správnu faktúru za pár sekúnd z počítača, telefónu alebo AI asistenta.",
  "public.landing.cta.signUp": "Začať zadarmo",
  "public.landing.cta.signIn": "Už mám účet",
  "public.landing.feature.compliance.title": "V súlade s českými a únijnými predpismi",
  "public.landing.feature.compliance.body":
    "Všetky tri daňové režimy, zákonné náležitosti, opravné daňové doklady aj daňové doklady k prijatej platbe.",
  "public.landing.feature.ares.title": "Vyhľadávanie v ARES",
  "public.landing.feature.ares.body": "Zadajte IČO a údaje o firme sa vyplnia samy.",
  "public.landing.feature.qr.title": "QR platby",
  "public.landing.feature.qr.body": "QR Platba pre CZK a EPC QR pre EUR na každej faktúre.",
  "public.landing.feature.fx.title": "Cudzie meny",
  "public.landing.feature.fx.body": "Denné kurzy ČNB použité presne tak, ako to vyžaduje zákon.",
  "public.landing.feature.mobile.title": "Predovšetkým v telefóne",
  "public.landing.feature.mobile.body":
    "Odfoťte účtenku, odošlite faktúru a zapíšte platbu kdekoľvek.",
  "public.landing.feature.mcp.title": "Spolupracuje s AI asistentmi",
  "public.landing.feature.mcp.body":
    "Pripojte Claude alebo iného MCP klienta presne s oprávneniami, ktoré zvolíte.",
  "public.landing.selfHosted":
    "Pripravené aj na vlastný hosting: prevádzkujte Kvitbit na svojom serveri.",
  "public.landing.signUpDisabled":
    "Registrácia je na tejto inštalácii vypnutá. Požiadajte prevádzkovateľa o pozvánku.",
  "public.landing.language": "Jazyk",

  "public.legal.terms": "Obchodné podmienky",
  "public.legal.privacy": "Ochrana osobných údajov",
  "public.legal.cookies": "Cookies",
  "public.legal.loadFailed": "Túto stránku sa nepodarilo načítať.",
  "public.legal.fallbackLink": "Otvoriť jednoduchú verziu",
  "public.footer.copyright": "© {year} Kvitbit",

  "public.androidDownload.title": "Kvitbit pre Android",
  "public.androidDownload.subtitle":
    "Nainštalujte aplikáciu priamo alebo ju aktualizujte cez Obtainium.",
  "public.androidDownload.download": "Stiahnuť APK",
  "public.androidDownload.version": "Verzia {version}",
  "public.androidDownload.size": "Veľkosť {size}",
  "public.androidDownload.checksum": "Kontrolný súčet SHA-256",
  "public.androidDownload.copyChecksum": "Kopírovať kontrolný súčet",
  "public.androidDownload.signingCert": "Odtlačok podpisového certifikátu",
  "public.androidDownload.obtainium.title": "Automatické aktualizácie cez Obtainium",
  "public.androidDownload.obtainium.body":
    "Pridajte si Kvitbit do Obtainia a aktualizácie dostanete hneď po vydaní.",
  "public.androidDownload.obtainium.cta": "Pridať do Obtainia",
  "public.androidDownload.notPublished":
    "Zatiaľ nebola vydaná žiadna verzia pre Android. Použite mobilnú webovú aplikáciu nižšie alebo si pridajte Kvitbit do Obtainia, aby ste prvú verziu dostali automaticky.",
  "public.androidDownload.releaseFailed":
    "Informácie o verzii teraz nie sú k dispozícii. Obtainium môžete použiť aj tak.",

  "public.error.not_found.title": "Stránka sa nenašla",
  "public.error.not_found.body": "V adrese je možno preklep alebo stránka bola odstránená.",
  "public.error.no_access.title": "Bez prístupu",
  "public.error.no_access.body":
    "Nie ste členom tohto pracovného priestoru alebo vám bol prístup odobratý.",
  "public.error.no_access.switch": "Prepnúť pracovný priestor",
  "public.error.server.title": "Niečo sa pokazilo",
  "public.error.server.body": "Požiadavku sa nepodarilo dokončiť. Skúste to, prosím, znova.",
  "public.error.server.requestId": "ID požiadavky: {requestId}",
  "public.error.offline.title": "Ste offline",
  "public.error.offline.body": "Ak chcete pokračovať, pripojte sa na internet.",

  "share.view.title": "{kind} {number}",
  "share.view.from": "Dodávateľ: {issuer}",
  "share.view.amountDue": "Na úhradu",
  "share.view.dueOn": "Splatnosť {date}",
  "share.view.issuedOn": "Vystavené {date}",
  "share.view.payWithQr": "Zaplaťte QR kódom",
  "share.view.scanHint": "Naskenujte kód v bankovej aplikácii.",
  "share.view.bankDetails": "Platobné údaje",
  "share.view.copyIban": "Kopírovať IBAN",
  "share.view.copyVs": "Kopírovať variabilný symbol",
  "share.view.copyAmount": "Kopírovať sumu",
  "share.view.notTaxDocument": "Toto je zálohová faktúra, nie daňový doklad.",
  "share.view.creditNoteFor": "Opravný daňový doklad k dokladu {number}",
  "share.view.paidThanks": "Uhradené. Ďakujeme!",
  "share.view.cancelled": "Tento doklad bol stornovaný.",
  "share.view.gone.title": "Tento odkaz už nie je dostupný",
  "share.view.gone.body": "Požiadajte odosielateľa o nový odkaz.",
  "share.view.language": "Jazyk dokladu",
  "share.view.downloadFailed": "PDF sa nepodarilo stiahnuť. Skúste to znova.",
  "share.view.issuerPreview": "Prezeráte si vlastný doklad. Zobrazenia sa nezapočítavajú.",
  "share.view.poweredBy": "Odoslané cez Kvitbit",

  "mcp.consent.title": "{client} žiada o prístup ku Kvitbitu",
  "mcp.consent.redirectHost": "Po schválení sa vrátite na {host}.",
  "mcp.consent.workspace": "Pracovný priestor",
  "mcp.consent.pickWorkspace": "Zvoľte pracovný priestor, ktorý môže aplikácia používať",
  "mcp.consent.permissions": "Oprávnenia",
  "mcp.consent.approve": "Povoliť prístup",
  "mcp.consent.deny": "Zamietnuť",
  "mcp.consent.noWorkspace": "Najprv si vytvorte pracovný priestor.",
  "mcp.consent.roleCannotGrant": "Vaša rola tu nemôže udeliť to, čo aplikácia požaduje.",
  "mcp.consent.accountantReadOnly": "Ako účtovník môžete udeliť iba prístup na čítanie.",
  "mcp.consent.unknownRedirect":
    "Návratová adresa aplikácie nie je zaregistrovaná. Prístup nemožno udeliť.",
  "mcp.consent.revokeHint":
    "Prístup môžete kedykoľvek odobrať v Nastaveniach, v časti Pripojené aplikácie.",
  "mcp.consent.expired": "Platnosť žiadosti vypršala. Spustite pripojenie v aplikácii znova.",

  "invitation.landing.title": "Pozvánka do pracovného priestoru {workspace}",
  "invitation.landing.body":
    "{inviter} vás pozýva do pracovného priestoru {workspace} s rolou {role}.",
  "invitation.landing.accept": "Prijať pozvánku",
  "invitation.landing.signInToAccept": "Na prijatie sa prihláste",
  "invitation.landing.signUpToAccept": "Na prijatie si vytvorte účet",
  "invitation.landing.wrongAccount":
    "Pozvánka bola odoslaná na {email}. Na prijatie sa prihláste touto adresou.",
  "invitation.landing.expired": "Platnosť pozvánky vypršala. Požiadajte o novú.",
  "invitation.landing.revoked": "Táto pozvánka bola zrušená.",
  "invitation.landing.accepted": "Táto pozvánka už bola prijatá.",
  "invitation.landing.open": "Otvoriť pracovný priestor",
  "invitation.landing.notFound": "Táto pozvánka neexistuje.",
} as const satisfies LocaleSection<"sk", typeof en>;
