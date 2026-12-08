import type { LocaleSection } from "../../types";
import type { auth as en } from "../en/auth";

export const auth = {
  "auth.signUp.title": "Załóż konto",
  "auth.signUp.subtitle": "Za darmo, bez karty płatniczej.",
  "auth.signUp.methodPassword": "Użyj hasła",
  "auth.signUp.methodPasskey": "Użyj klucza dostępu",
  "auth.signUp.passwordHint": "Co najmniej 10 znaków.",
  "auth.signUp.acceptTerms": "Akceptuję regulamin i politykę prywatności",
  "auth.signUp.submit": "Załóż konto",
  "auth.signUp.haveAccount": "Masz już konto?",
  "auth.signUp.invitationNote": "Dołączysz do przestrzeni roboczej, do której cię zaproszono.",

  "auth.signIn.title": "Zaloguj się do Kvitbit",
  "auth.signIn.submit": "Zaloguj się",
  "auth.signIn.methodPassword": "Hasło",
  "auth.signIn.methodMagicLink": "Link e-mailem",
  "auth.signIn.methodPasskey": "Klucz dostępu",
  "auth.signIn.withPasskey": "Zaloguj się kluczem dostępu",
  "auth.signIn.withMagicLink": "Wyślij mi link do logowania",
  "auth.signIn.withPassword": "Zaloguj się hasłem",
  "auth.signIn.sendLink": "Wyślij link",
  "auth.signIn.forgotPassword": "Nie pamiętasz hasła?",
  "auth.signIn.noAccount": "Nie masz jeszcze konta w Kvitbit?",
  "auth.signIn.or": "lub",

  "auth.checkEmail.title": "Sprawdź skrzynkę e-mail",
  "auth.checkEmail.body":
    "Wysłaliśmy link na adres {email}. Otwórz go na tym urządzeniu, aby kontynuować.",
  "auth.checkEmail.resend": "Wyślij e-mail ponownie",
  "auth.checkEmail.resendIn": "Ponowne wysłanie możliwe za {seconds} s",
  "auth.checkEmail.resent": "E-mail wysłany ponownie.",
  "auth.checkEmail.wrongEmail": "Zły adres? Wróć",

  "auth.link.verifying": "Logowanie…",
  "auth.link.expired.title": "Ten link wygasł",
  "auth.link.expired.body": "Link działa tylko raz i po pewnym czasie wygasa. Poproś o nowy.",
  "auth.link.sendNew": "Wyślij nowy link",
  "auth.link.verified": "Twój adres e-mail został potwierdzony.",

  "auth.resetPassword.title": "Resetowanie hasła",
  "auth.resetPassword.requestBody": "Podaj swój e-mail, a wyślemy ci link do zresetowania hasła.",
  "auth.resetPassword.send": "Wyślij link resetujący",
  "auth.resetPassword.newPassword": "Nowe hasło",
  "auth.resetPassword.confirmPassword": "Powtórz nowe hasło",
  "auth.resetPassword.submit": "Ustaw nowe hasło",
  "auth.resetPassword.done": "Hasło zostało zmienione. Możesz się teraz zalogować.",

  "auth.botProof.verifying": "Weryfikacja antybotowa",
  "auth.botProof.progress": "Weryfikacja antybotowa… {percent} %",
  "auth.botProof.verified": "Weryfikacja antybotowa zakończona",
  "auth.botProof.failed": "Weryfikacja antybotowa nie powiodła się",

  "auth.passkey.prompt": "Potwierdź odciskiem palca, twarzą lub kluczem bezpieczeństwa.",
  "auth.passkey.unsupported": "To urządzenie nie obsługuje kluczy dostępu.",
  "auth.genericError": "Logowanie nie powiodło się. Sprawdź dane i spróbuj ponownie.",
} as const satisfies LocaleSection<"pl", typeof en>;
