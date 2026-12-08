import type { LocaleSection } from "../../types";
import type { publicScreens as en } from "../en/public";

export const publicScreens = {
  "public.mcp.title": "Kvitbit MCP — dokumentacja",
  "public.mcp.remote": "Zdalny serwer MCP",
  "public.mcp.connect":
    "Połącz klienta MCP z /mcp w tej witrynie przez Streamable HTTP. Metadane chronionego zasobu OAuth wskazują serwer autoryzacji i zakresy, o które możesz poprosić. Przy każdej operacji w przestrzeni roboczej sprawdzana jest też twoja rola.",
  "public.mcp.oauth": "Metadane chronionego zasobu OAuth",
  "public.mcp.serverCard": "Karta serwera MCP",
  "public.mcp.scopes": "Zakresy uprawnień OAuth",
  "public.mcp.tools": "Zdalne narzędzia",
  "public.mcp.resources": "Zdalne zasoby",
  "public.mcp.other": "Inne możliwości integracji",
  "public.mcp.rest": "Dokumentacja REST API",
  "public.mcp.markdown": "Wersja tej strony w formacie Markdown",
  "public.mcp.browser":
    "Przeglądarki obsługujące WebMCP mogą odczytywać informacje o witrynie i bieżącej stronie, otwierać strony publiczne i wyświetlać możliwości zdalnego serwera MCP.",
  "public.mcp.workspace":
    "W aktywnej przestrzeni roboczej zalogowany użytkownik może odczytywać przestrzenie robocze, dokumenty, kontakty, wydatki i raporty oraz wyszukiwać firmy w ARES. Narzędzie do wersji roboczych zapisuje niewystawioną fakturę i otwiera jej edytor do sprawdzenia.",
  "public.landing.documentTitle": "Fakturowanie dla czeskich specjalistów IT",
  "public.landing.title": "Fakturowanie dla czeskich freelancerów i małych firm",
  "public.landing.subtitle":
    "Wystawiaj poprawne faktury w kilka sekund — z komputera, telefonu lub asystenta AI.",
  "public.landing.cta.signUp": "Zacznij za darmo",
  "public.landing.cta.signIn": "Mam już konto",
  "public.landing.feature.compliance.title": "Zgodność z przepisami czeskimi i unijnymi",
  "public.landing.feature.compliance.body":
    "Wszystkie trzy reżimy podatkowe, adnotacje wymagane przez prawo, faktury korygujące i faktury zaliczkowe.",
  "public.landing.feature.ares.title": "Wyszukiwanie w ARES",
  "public.landing.feature.ares.body": "Wpisz IČO, a dane firmy uzupełnią się same.",
  "public.landing.feature.qr.title": "Płatności QR",
  "public.landing.feature.qr.body": "QR Platba dla CZK i EPC QR dla EUR na każdej fakturze.",
  "public.landing.feature.fx.title": "Waluty obce",
  "public.landing.feature.fx.body": "Dzienne kursy ČNB stosowane dokładnie tak, jak wymaga prawo.",
  "public.landing.feature.mobile.title": "Przede wszystkim w telefonie",
  "public.landing.feature.mobile.body":
    "Fotografuj paragony, wysyłaj faktury i rejestruj płatności w drodze.",
  "public.landing.feature.mcp.title": "Współpracuje z asystentami AI",
  "public.landing.feature.mcp.body":
    "Podłącz Claude lub innego klienta MCP z dokładnie takimi uprawnieniami, jakie wybierzesz.",
  "public.landing.selfHosted":
    "Gotowy do samodzielnego hostingu: uruchom Kvitbit na własnym serwerze.",
  "public.landing.signUpDisabled":
    "Rejestracja w tej instalacji jest wyłączona. Poproś administratora o zaproszenie.",
  "public.landing.language": "Język",

  "public.legal.terms": "Regulamin",
  "public.legal.privacy": "Polityka prywatności",
  "public.legal.cookies": "Pliki cookie",
  "public.legal.loadFailed": "Nie udało się wczytać tej strony.",
  "public.legal.fallbackLink": "Otwórz wersję uproszczoną",
  "public.footer.copyright": "© {year} Kvitbit",

  "public.androidDownload.title": "Kvitbit na Androida",
  "public.androidDownload.subtitle":
    "Zainstaluj aplikację bezpośrednio lub aktualizuj ją przez Obtainium.",
  "public.androidDownload.download": "Pobierz APK",
  "public.androidDownload.version": "Wersja {version}",
  "public.androidDownload.size": "Rozmiar {size}",
  "public.androidDownload.checksum": "Suma kontrolna SHA-256",
  "public.androidDownload.copyChecksum": "Kopiuj sumę kontrolną",
  "public.androidDownload.signingCert": "Odcisk certyfikatu podpisu",
  "public.androidDownload.obtainium.title": "Automatyczne aktualizacje przez Obtainium",
  "public.androidDownload.obtainium.body":
    "Dodaj Kvitbit do Obtainium, aby otrzymywać aktualizacje zaraz po ich wydaniu.",
  "public.androidDownload.obtainium.cta": "Dodaj do Obtainium",
  "public.androidDownload.notPublished":
    "Nie wydano jeszcze żadnej wersji na Androida. Skorzystaj z mobilnej aplikacji webowej poniżej lub dodaj Kvitbit do Obtainium, aby automatycznie otrzymać pierwszą wersję.",
  "public.androidDownload.releaseFailed":
    "Informacje o wersji są teraz niedostępne. Nadal możesz korzystać z Obtainium.",

  "public.error.not_found.title": "Nie znaleziono strony",
  "public.error.not_found.body": "Adres może zawierać literówkę albo strona została usunięta.",
  "public.error.no_access.title": "Brak dostępu",
  "public.error.no_access.body":
    "Nie jesteś członkiem tej przestrzeni roboczej albo odebrano ci dostęp.",
  "public.error.no_access.switch": "Przełącz przestrzeń roboczą",
  "public.error.server.title": "Coś poszło nie tak",
  "public.error.server.body": "Nie udało się zrealizować żądania. Spróbuj ponownie.",
  "public.error.server.requestId": "ID żądania: {requestId}",
  "public.error.offline.title": "Jesteś offline",
  "public.error.offline.body": "Połącz się z internetem, aby kontynuować.",

  "share.view.title": "{kind} {number}",
  "share.view.from": "Sprzedawca: {issuer}",
  "share.view.amountDue": "Do zapłaty",
  "share.view.dueOn": "Termin płatności {date}",
  "share.view.issuedOn": "Wystawiono {date}",
  "share.view.payWithQr": "Zapłać kodem QR",
  "share.view.scanHint": "Zeskanuj kod w aplikacji bankowej.",
  "share.view.bankDetails": "Dane do płatności",
  "share.view.copyIban": "Kopiuj IBAN",
  "share.view.copyVs": "Kopiuj symbol zmienny",
  "share.view.copyAmount": "Kopiuj kwotę",
  "share.view.notTaxDocument": "To jest faktura proforma, a nie dokument podatkowy.",
  "share.view.creditNoteFor": "Faktura korygująca do dokumentu {number}",
  "share.view.paidThanks": "Opłacono. Dziękujemy!",
  "share.view.cancelled": "Ten dokument został anulowany.",
  "share.view.gone.title": "Ten link nie jest już dostępny",
  "share.view.gone.body": "Poproś nadawcę o nowy link.",
  "share.view.language": "Język dokumentu",
  "share.view.downloadFailed": "Nie udało się pobrać pliku PDF. Spróbuj ponownie.",
  "share.view.issuerPreview": "Przeglądasz własny dokument. Wyświetlenia nie są liczone.",
  "share.view.poweredBy": "Wysłano przez Kvitbit",

  "mcp.consent.title": "{client} prosi o dostęp do Kvitbit",
  "mcp.consent.redirectHost": "Po zatwierdzeniu wrócisz do {host}.",
  "mcp.consent.workspace": "Przestrzeń robocza",
  "mcp.consent.pickWorkspace": "Wybierz przestrzeń roboczą, z której może korzystać ta aplikacja",
  "mcp.consent.permissions": "Uprawnienia",
  "mcp.consent.approve": "Zezwól na dostęp",
  "mcp.consent.deny": "Odmów",
  "mcp.consent.noWorkspace": "Najpierw utwórz przestrzeń roboczą.",
  "mcp.consent.roleCannotGrant":
    "Twoja rola nie pozwala przyznać uprawnień, o które prosi ta aplikacja.",
  "mcp.consent.accountantReadOnly": "Jako księgowy możesz przyznać tylko dostęp do odczytu.",
  "mcp.consent.unknownRedirect":
    "Adres powrotu tej aplikacji nie jest zarejestrowany. Nie można przyznać dostępu.",
  "mcp.consent.revokeHint":
    "Dostęp możesz cofnąć w dowolnej chwili w sekcji Ustawienia > Połączone aplikacje.",
  "mcp.consent.expired": "To żądanie wygasło. Rozpocznij łączenie ponownie w aplikacji.",

  "invitation.landing.title": "Dołącz do przestrzeni {workspace}",
  "invitation.landing.body": "{inviter} zaprasza cię do przestrzeni {workspace} z rolą {role}.",
  "invitation.landing.accept": "Przyjmij zaproszenie",
  "invitation.landing.signInToAccept": "Zaloguj się, aby przyjąć",
  "invitation.landing.signUpToAccept": "Załóż konto, aby przyjąć",
  "invitation.landing.wrongAccount":
    "To zaproszenie wysłano na adres {email}. Aby je przyjąć, zaloguj się tym adresem.",
  "invitation.landing.expired": "To zaproszenie wygasło. Poproś o nowe.",
  "invitation.landing.revoked": "To zaproszenie zostało cofnięte.",
  "invitation.landing.accepted": "To zaproszenie zostało już przyjęte.",
  "invitation.landing.open": "Otwórz przestrzeń roboczą",
  "invitation.landing.notFound": "To zaproszenie nie istnieje.",
} as const satisfies LocaleSection<"pl", typeof en>;
