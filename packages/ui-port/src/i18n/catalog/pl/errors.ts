import type { LocaleSection } from "../../types";
import type { errors as en } from "../en/errors";

export const errors = {
  "error.network":
    "Nie można połączyć się z serwerem Kvitbit. Sprawdź połączenie i spróbuj ponownie.",
  "error.offline": "Jesteś offline.",
  "error.pendingSync": "Poczekaj, aż oczekujące zmiany zostaną wysłane, i spróbuj ponownie.",
  "error.timeout": "Serwer nie odpowiedział na czas. Spróbuj ponownie.",
  "error.cancelled": "Żądanie zostało anulowane.",
  "error.unknown": "Coś poszło nie tak po naszej stronie. Spróbuj ponownie.",
  "error.unknownWithId": "Coś poszło nie tak po naszej stronie. ID żądania: {requestId}",
  "error.invalid": "Niektóre pola wymagają uwagi.",
  "error.review.archived": "Ten kontakt został zarchiwizowany.",
  "error.review.issued": "Ten dokument nie jest już wersją roboczą.",
  "error.review.unknown":
    "Wartość jest niedostępna. Wybierz najnowszą wersję, aby zachować wartość na serwerze.",
  "error.notFound": "Ten element nie istnieje lub został usunięty.",
  "error.forbidden": "Twoja rola nie pozwala na tę czynność.",
  "error.unauthorized.missing": "Zaloguj się, aby kontynuować.",
  "error.unauthorized.invalid": "Twoja sesja jest już nieważna. Zaloguj się ponownie.",
  "error.unauthorized.expired": "Twoja sesja wygasła. Zaloguj się ponownie.",
  "error.unauthorized.credential_not_allowed":
    "Tego sposobu logowania nie można użyć do tej czynności.",
  "error.unauthorized.reauthentication_required":
    "Ze względów bezpieczeństwa zaloguj się ponownie.",
  "error.invalidBotProof": "Weryfikacja, że nie jesteś robotem, wygasła. Spróbuj ponownie.",
  "error.originRejected": "Żądanie pochodziło z niezaufanej strony i zostało zablokowane.",
  "error.preconditionFailed": "W międzyczasie ktoś inny to zmienił.",
  "error.preconditionRequired": "Aplikacja jest nieaktualna. Odśwież stronę i spróbuj ponownie.",
  "error.payloadTooLarge": "Plik jest za duży. Limit wynosi {megabytes} MB.",
  "error.rateLimited": "Zbyt wiele prób. Spróbuj ponownie za {seconds} s.",
  "error.conflict.revision_changed":
    "W międzyczasie ktoś inny to zmienił. Odśwież, aby zobaczyć najnowszą wersję.",
  "error.conflict.document_locked": "Ten dokument jest zablokowany do edycji.",
  "error.conflict.illegal_transition": "Tej czynności nie można wykonać w obecnym stanie.",
  "error.conflict.duplicate": "To już istnieje.",
  "error.conflict.idempotency_mismatch":
    "To żądanie zostało już wysłane z innymi danymi. Odśwież stronę i spróbuj ponownie.",
  "error.unavailable.company_registry":
    "Rejestr ARES nie odpowiada. Dane możesz uzupełnić ręcznie.",
  "error.unavailable.exchange_rates": "Kursy ČNB są teraz niedostępne.",
  "error.unavailable.blob_storage": "Magazyn plików jest teraz niedostępny. Spróbuj później.",
  "error.unavailable.database": "Kvitbit jest chwilowo niedostępny. Spróbuj za chwilę.",
  "error.unavailable.address_book": "Nie udało się wczytać książki adresowej. Spróbuj za chwilę.",
  "error.unavailable.retryIn": "Spróbuj ponownie za {seconds} s.",
  "error.staleRevision.title": "Ta strona jest nieaktualna",
  "error.staleRevision.body":
    "Ktoś inny zapisał zmiany. Odśwież, aby kontynuować od najnowszej wersji, a potem wprowadź swoje zmiany ponownie.",
} as const satisfies LocaleSection<"pl", typeof en>;
