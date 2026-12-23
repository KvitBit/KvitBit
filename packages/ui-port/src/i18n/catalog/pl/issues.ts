import type { LocaleSection } from "../../types";
import type { issues as en } from "../en/issues";

export const issues = {
  "issue.ico.checksum": "Ten numer IČO jest nieprawidłowy. Sprawdź cyfry.",
  "issue.vat.not_allowed_for_regime":
    "Ten sposób rozliczenia VAT nie jest dostępny dla Twojego statusu VAT.",
  "issue.document.buyer_vat_id_required":
    "Dla tego sposobu rozliczenia VAT wymagany jest numer VAT klienta.",
  "issue.document.lines_required": "Dodaj co najmniej jedną pozycję.",
  "issue.document.due_before_issue":
    "Termin płatności nie może być wcześniejszy niż data wystawienia.",
  "issue.credit_note.exceeds_original":
    "Faktura korygująca nie może przekraczać kwoty dokumentu pierwotnego.",
  "issue.final_invoice.proforma_unpaid": "Faktura proforma nie została jeszcze opłacona.",
  "issue.payment.currency_mismatch": "Waluta płatności musi być zgodna z walutą dokumentu.",
  "issue.payment.has_tax_document":
    "Do tej płatności wystawiono fakturę zaliczkową. Najpierw anuluj ją fakturą korygującą.",
  "issue.numbering.pattern_invalid":
    "Wzorzec numeracji jest nieprawidłowy. Musi zawierać licznik, np. NNNN, na przykład YYYY-NNNN.",
  "issue.qr.field_too_long": "Jedna z danych płatności jest za długa dla kodu QR.",
  "issue.fx.rate_missing": "Dla tej daty nie jest dostępny kurs wymiany.",
  "issue.fx.manual_rate_invalid": "Wpisz dodatni kurs wymiany i ilość.",
  "issue.fx.manual_not_allowed_for_czk": "Dla CZK nie można ustawić ręcznego kursu wymiany.",
  "issue.attachment.too_large": "Plik jest za duży.",
  "issue.attachment.type_rejected": "Ten typ pliku nie jest obsługiwany.",
  "issue.schedule.cadence_invalid": "Interwał powtarzania jest nieprawidłowy.",
  "issue.schedule.issue_as_invalid":
    "Harmonogram cykliczny może wystawiać tylko faktury lub faktury proforma.",
  "issue.schedule.auto_send_invalid": "Wybierz prawidłową opcję automatycznego wysyłania.",
  "issue.schedule.template_name_required": "Podaj nazwę szablonu.",
  "issue.tax_profile.birth_date_or_number_required":
    "Podaj datę urodzenia lub numer PESEL / rodné číslo.",
  "issue.tax_profile.birth_date_in_future": "Data urodzenia nie może być w przyszłości.",
  "issue.tax_profile.child_id_duplicate": "Każde dziecko musi mieć unikalny identyfikator.",
  "issue.tax_profile.child_unknown": "To dziecko nie widnieje w profilu podatkowym.",
  "issue.tax_profile.child_order_months_exceed":
    "Suma miesięcy dla tej kolejności dziecka nie może przekroczyć 12 w roku.",
  "issue.tax_profile.ztpp_months_exceed_months":
    "Miesiące ZTP/P nie mogą przekroczyć łącznej liczby miesięcy.",
  "issue.tax_profile.spouse_required":
    "Uzupełnij dane małżonka przed wykazaniem miesięcy na małżonka.",
  "issue.tax_profile.disability_required":
    "Wybierz stopień niepełnosprawności przed wykazaniem miesięcy.",
  "issue.address_book.in_use":
    "Ta książka adresowa jest nadal aktywna lub powiązana z zsynchronizowanymi kontaktami.",
  "issue.address_book.not_remote": "Ten kontakt nie jest powiązany ze zdalną książką adresową.",
  "issue.address_book.url_refused":
    "Adres URL książki adresowej został odrzucony ze względów bezpieczeństwa.",
  "issue.contact.particulars_read_only":
    "Danych zsynchronizowanych ze zdalnej książki adresowej nie można tu edytować.",
  "issue.report.period_invalid": "Wybierz prawidłowy okres raportu.",
  "issue.report.export_invalid": "Parametry eksportu są nieprawidłowe.",
  "issue.expense.vat_invalid": "Dane VAT kosztu są nieprawidłowe.",
  "issue.schedule.missed_occurrences":
    "Harmonogram został wstrzymany, ponieważ pominięto kilka terminów.",
  "issue.schedule.contact_email_required":
    "Dodaj do kontaktu adres e-mail do faktur, zanim zaczniesz automatycznie wysyłać dokumenty cykliczne.",
  "issue.workspace.slug_invalid": "Używaj tylko małych liter, cyfr i łączników.",
  "issue.workspace.slug_taken": "Ten adres jest już zajęty.",
  "issue.member.owner_cannot_leave":
    "Właściciel nie może opuścić przestrzeni. Najpierw przekaż własność.",
  "issue.invitation.not_pending": "To zaproszenie nie oczekuje już na odpowiedź.",
  "issue.bank_account.in_use": "Ten rachunek bankowy jest używany w dokumentach lub jako domyślny.",
  "issue.bank_account.replacement_invalid":
    "Jako zastępczy wybierz inny rachunek w tej samej walucie.",
  "issue.branding.image_too_large": "Obraz jest za duży. Limit wynosi 2 MB.",
  "issue.branding.image_type_rejected": "Użyj obrazu PNG lub JPEG.",
  "issue.branding.accent_invalid": "Wpisz kolor w formacie #RRGGBB.",
  "issue.theme.json_invalid": "Ten plik nie jest prawidłowym eksportem z Material Theme Builder.",
  "issue.theme.too_large": "Plik motywu jest za duży. Limit wynosi 64 KB.",
  "issue.theme.seed_invalid": "Wpisz kolor bazowy w formacie #RRGGBB.",
  "issue.theme.low_contrast": "Niektóre kolory w tym motywie mają niski kontrast.",
  "issue.reminder.document_settled":
    "Dokument jest już rozliczony, więc przypomnienie nie zostało wysłane.",
  "issue.expense.incomplete": "W wydatku brakuje wymaganych danych.",
  "issue.expense.variable_symbol_invalid": "Symbol zmienny musi składać się z 1 do 10 cyfr.",
  "issue.bank_movement.currency_mismatch":
    "Waluta przypisania musi być zgodna z walutą operacji bankowej.",
  "issue.bank_movement.direction_mismatch":
    "Operacje przychodzące przypisuje się do dokumentów, a wychodzące do wydatków.",
  "issue.bank_movement.amount_exceeds_remaining":
    "Przypisana kwota przekracza pozostałą nieprzypisaną kwotę.",
  "issue.bank_movement.allocations_required": "Dodaj co najmniej jeden cel przypisania.",
  "issue.bank_movement.duplicate_target": "Każdy dokument lub wydatek można wskazać tylko raz.",
  "issue.bank_movement.cannot_ignore_allocated":
    "Operacji z powiązanymi płatnościami nie można zignorować. Zignoruj resztę lub najpierw usuń płatności.",
  "issue.bank_movement.no_remainder": "Ta operacja nie ma nieprzypisanej reszty do zignorowania.",
  "issue.bank_movement.cannot_reopen":
    "Ponownie otworzyć można tylko zignorowaną operację lub operację ze zignorowaną resztą.",
  "issue.bank_mail_feed.not_configured":
    "Odbiór e-maili bankowych nie jest skonfigurowany na tym serwerze.",
  "issue.bank_mail_feed.bank_account_archived":
    "Zarchiwizowane rachunki bankowe nie mogą korzystać z odbioru e-maili bankowych.",
  "issue.bank_mail_feed.allowed_sender_invalid": "Wpisz poprawny adres e-mail lub domenę.",
  "issue.export.not_ready": "Eksport jest jeszcze przygotowywany.",
  "issue.page.cursor_mismatch": "Lista się zmieniła. Wczytaj ją od początku.",
  "issue.request.malformed": "Nie udało się zrozumieć żądania.",
  "issue.mcp.confirmation_invalid": "Potwierdzenie jest nieprawidłowe.",
  "issue.mcp.confirmation_mismatch": "Potwierdzenie nie pasuje do żądanej czynności.",
  "issue.mcp.confirmation_expired": "Potwierdzenie wygasło. Poproś ponownie.",
  "issue.mcp.confirmation_required": "Ta czynność wymaga Twojego potwierdzenia.",

  "issue.form.required": "To pole jest wymagane.",
  "issue.form.invalid": "Sprawdź tę wartość.",
  "issue.form.validation_unavailable": "Walidacja jest niedostępna. Spróbuj ponownie.",
  "issue.form.decimal_invalid": "Wpisz liczbę, np. 1 234,50.",
  "issue.form.integer_invalid": "Wpisz liczbę całkowitą.",
  "issue.form.email_invalid": "Wpisz prawidłowy adres e-mail.",
  "issue.form.date_invalid": "Wpisz prawidłową datę.",
  "issue.form.date_range_invalid": "Data końcowa nie może być wcześniejsza niż początkowa.",
  "issue.form.url_invalid": "Wpisz prawidłowy adres strony.",
  "issue.form.too_long": "Użyj maksymalnie {max} znaków.",
  "issue.form.min_value": "Wartość musi wynosić co najmniej {min}.",
  "issue.form.max_value": "Wartość może wynosić najwyżej {max}.",
  "issue.form.positive_required": "Wartość musi być większa od zera.",
  "issue.form.ico_format": "IČO ma 8 cyfr.",
  "issue.form.dic_invalid": "Wpisz czeski numer DIČ jako CZ i 8–10 cyfr.",
  "issue.form.vat_id_invalid": "Ten numer VAT nie odpowiada formatowi używanemu w kraju {country}.",
  "issue.form.vat_id_country_unknown": "Zacznij numer VAT od kodu kraju UE, na przykład CZ lub DE.",
  "issue.form.iban_invalid": "Wpisz prawidłowy IBAN.",
  "issue.form.bic_invalid": "Wpisz prawidłowy BIC (8 lub 11 znaków).",
  "issue.form.bank_account_invalid":
    "Wpisz prawidłowy czeski numer rachunku, np. 19-2000145399/0800.",
  "issue.form.hex_color_invalid": "Wpisz kolor w formacie #RRGGBB.",
  "issue.form.password_mismatch": "Hasła nie są zgodne.",
  "issue.form.password_too_short": "Użyj co najmniej {min} znaków.",
  "issue.form.terms_required": "Zaakceptuj warunki, aby kontynuować.",
  "issue.form.confirmation_mismatch": "Tekst się nie zgadza.",
  "issue.form.file_too_large": "Plik jest większy niż {megabytes} MB.",
  "issue.form.file_type_rejected": "Ten typ pliku nie jest obsługiwany.",
  "issue.form.scopes_required": "Wybierz co najmniej jedno uprawnienie.",
  "issue.form.vat_sum_mismatch":
    "Zestawienie VAT nie sumuje się do kwoty całkowitej. Różnica: {difference}.",

  "issue.auth.invalid_credentials": "Adres e-mail lub hasło jest nieprawidłowe.",
  "issue.auth.email_not_verified": "Najpierw potwierdź swój adres e-mail. Wysłaliśmy Ci link.",
  "issue.auth.email_taken": "Konto z tym adresem e-mail już istnieje. Zaloguj się.",
  "issue.auth.password_weak":
    "Wybierz silniejsze hasło: co najmniej 10 znaków, trudne do odgadnięcia.",
  "issue.auth.password_breached": "To hasło pojawiło się w wycieku danych. Wybierz inne.",
  "issue.auth.password_wrong": "Obecne hasło jest nieprawidłowe.",
  "issue.auth.bot_proof_required": "Dokończ weryfikację, że nie jesteś robotem.",
  "issue.auth.link_expired": "Ten link wygasł lub został już użyty.",
  "issue.auth.passkey_failed":
    "Nie udało się użyć klucza dostępu. Spróbuj ponownie lub wybierz inną metodę logowania.",
  "issue.auth.passkey_unsupported":
    "To urządzenie lub ta przeglądarka nie obsługuje kluczy dostępu.",
  "issue.auth.last_sign_in_method": "Nie możesz usunąć jedynej metody logowania.",
  "issue.auth.sole_owner":
    "Jesteś jedynym właścicielem przestrzeni roboczej. Najpierw przekaż własność lub ją zamknij.",
  "issue.auth.email_unchanged": "To już jest Twój adres e-mail.",
} as const satisfies LocaleSection<"pl", typeof en>;
