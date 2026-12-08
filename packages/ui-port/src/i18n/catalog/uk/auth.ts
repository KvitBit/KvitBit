import type { LocaleSection } from "../../types";
import type { auth as en } from "../en/auth";

export const auth = {
  "auth.signUp.title": "Створіть обліковий запис",
  "auth.signUp.subtitle": "Безкоштовно, без банківської картки.",
  "auth.signUp.methodPassword": "Використати пароль",
  "auth.signUp.methodPasskey": "Використати ключ доступу",
  "auth.signUp.passwordHint": "Щонайменше 10 символів.",
  "auth.signUp.acceptTerms": "Я погоджуюся з умовами використання та політикою конфіденційності",
  "auth.signUp.submit": "Створити обліковий запис",
  "auth.signUp.haveAccount": "Уже маєте обліковий запис?",
  "auth.signUp.invitationNote": "Ви приєднаєтеся до робочого простору, до якого вас запросили.",

  "auth.signIn.title": "Вхід до Kvitbit",
  "auth.signIn.submit": "Увійти",
  "auth.signIn.methodPassword": "Пароль",
  "auth.signIn.methodMagicLink": "Посилання на пошту",
  "auth.signIn.methodPasskey": "Ключ доступу",
  "auth.signIn.withPasskey": "Увійти за допомогою ключа доступу",
  "auth.signIn.withMagicLink": "Надіслати посилання для входу на пошту",
  "auth.signIn.withPassword": "Увійти з паролем",
  "auth.signIn.sendLink": "Надіслати посилання",
  "auth.signIn.forgotPassword": "Забули пароль?",
  "auth.signIn.noAccount": "Уперше в Kvitbit?",
  "auth.signIn.or": "або",

  "auth.checkEmail.title": "Перевірте пошту",
  "auth.checkEmail.body":
    "Ми надіслали посилання на {email}. Відкрийте його на цьому пристрої, щоб продовжити.",
  "auth.checkEmail.resend": "Надіслати лист повторно",
  "auth.checkEmail.resendIn": "Надіслати повторно можна через {seconds} с",
  "auth.checkEmail.resent": "Лист надіслано повторно.",
  "auth.checkEmail.wrongEmail": "Неправильна адреса? Повернутися",

  "auth.link.verifying": "Виконуємо вхід…",
  "auth.link.expired.title": "Термін дії посилання минув",
  "auth.link.expired.body":
    "Посилання діють один раз і через деякий час стають недійсними. Запросіть нове.",
  "auth.link.sendNew": "Надіслати нове посилання",
  "auth.link.verified": "Вашу email-адресу підтверджено.",

  "auth.resetPassword.title": "Скидання пароля",
  "auth.resetPassword.requestBody":
    "Введіть свою email-адресу, і ми надішлемо посилання для скидання пароля.",
  "auth.resetPassword.send": "Надіслати посилання",
  "auth.resetPassword.newPassword": "Новий пароль",
  "auth.resetPassword.confirmPassword": "Повторіть новий пароль",
  "auth.resetPassword.submit": "Встановити новий пароль",
  "auth.resetPassword.done": "Пароль змінено. Тепер ви можете увійти.",

  "auth.botProof.verifying": "Перевірка, що ви не бот",
  "auth.botProof.progress": "Перевірка, що ви не бот… {percent} %",
  "auth.botProof.verified": "Перевірку пройдено",
  "auth.botProof.failed": "Перевірку не пройдено",

  "auth.passkey.prompt": "Підтвердьте відбитком пальця, обличчям або ключем безпеки.",
  "auth.passkey.unsupported": "Цей пристрій не підтримує ключі доступу.",
  "auth.genericError": "Не вдалося увійти. Перевірте дані та спробуйте ще раз.",
} as const satisfies LocaleSection<"uk", typeof en>;
