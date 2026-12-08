import type { LocaleSection } from "../../types";
import type { auth as en } from "../en/auth";

export const auth = {
  "auth.signUp.title": "Vytvorte si účet",
  "auth.signUp.subtitle": "Zadarmo, bez platobnej karty.",
  "auth.signUp.methodPassword": "Použiť heslo",
  "auth.signUp.methodPasskey": "Použiť prístupový kľúč",
  "auth.signUp.passwordHint": "Aspoň 10 znakov.",
  "auth.signUp.acceptTerms": "Súhlasím s obchodnými podmienkami a zásadami ochrany osobných údajov",
  "auth.signUp.submit": "Vytvoriť účet",
  "auth.signUp.haveAccount": "Už máte účet?",
  "auth.signUp.invitationNote": "Pripojíte sa k pracovnému priestoru, do ktorého vás pozvali.",

  "auth.signIn.title": "Prihlásenie do Kvitbitu",
  "auth.signIn.submit": "Prihlásiť sa",
  "auth.signIn.methodPassword": "Heslo",
  "auth.signIn.methodMagicLink": "Odkaz e-mailom",
  "auth.signIn.methodPasskey": "Prístupový kľúč",
  "auth.signIn.withPasskey": "Prihlásiť sa prístupovým kľúčom",
  "auth.signIn.withMagicLink": "Poslať prihlasovací odkaz e-mailom",
  "auth.signIn.withPassword": "Prihlásiť sa heslom",
  "auth.signIn.sendLink": "Poslať odkaz",
  "auth.signIn.forgotPassword": "Zabudli ste heslo?",
  "auth.signIn.noAccount": "Ste v Kvitbite noví?",
  "auth.signIn.or": "alebo",

  "auth.checkEmail.title": "Skontrolujte e-mail",
  "auth.checkEmail.body":
    "Poslali sme odkaz na {email}. Ak chcete pokračovať, otvorte ho na tomto zariadení.",
  "auth.checkEmail.resend": "Poslať e-mail znova",
  "auth.checkEmail.resendIn": "Znova odoslať môžete o {seconds} s",
  "auth.checkEmail.resent": "E-mail bol odoslaný znova.",
  "auth.checkEmail.wrongEmail": "Nesprávna adresa? Vráťte sa späť",

  "auth.link.verifying": "Prihlasujeme vás…",
  "auth.link.expired.title": "Platnosť odkazu vypršala",
  "auth.link.expired.body": "Odkazy fungujú len raz a po čase vypršia. Vyžiadajte si nový.",
  "auth.link.sendNew": "Poslať nový odkaz",
  "auth.link.verified": "Váš e-mail je potvrdený.",

  "auth.resetPassword.title": "Obnovenie hesla",
  "auth.resetPassword.requestBody": "Zadajte svoj e-mail a pošleme vám odkaz na obnovenie.",
  "auth.resetPassword.send": "Poslať odkaz na obnovenie",
  "auth.resetPassword.newPassword": "Nové heslo",
  "auth.resetPassword.confirmPassword": "Nové heslo znova",
  "auth.resetPassword.submit": "Nastaviť nové heslo",
  "auth.resetPassword.done": "Heslo bolo zmenené. Teraz sa môžete prihlásiť.",

  "auth.botProof.verifying": "Prebieha kontrola proti botom",
  "auth.botProof.progress": "Prebieha kontrola proti botom… {percent} %",
  "auth.botProof.verified": "Kontrola proti botom prebehla úspešne",
  "auth.botProof.failed": "Kontrola proti botom zlyhala",

  "auth.passkey.prompt": "Potvrďte odtlačkom prsta, tvárou alebo bezpečnostným kľúčom.",
  "auth.passkey.unsupported": "Toto zariadenie nepodporuje prístupové kľúče.",
  "auth.genericError": "Prihlásenie sa nepodarilo. Skontrolujte údaje a skúste to znova.",
} as const satisfies LocaleSection<"sk", typeof en>;
