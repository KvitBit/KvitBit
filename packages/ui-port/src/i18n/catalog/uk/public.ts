import type { LocaleSection } from "../../types";
import type { publicScreens as en } from "../en/public";

export const publicScreens = {
  "public.mcp.title": "Документація Kvitbit MCP",
  "public.mcp.remote": "Віддалений MCP",
  "public.mcp.connect":
    "Підключіть свій MCP-клієнт до /mcp на цьому сайті через Streamable HTTP. Метадані захищеного ресурсу OAuth вказують сервер авторизації та області доступу, які можна запитати. Під час кожної операції в робочому просторі також перевіряється ваша роль.",
  "public.mcp.oauth": "Метадані захищеного ресурсу OAuth",
  "public.mcp.serverCard": "Картка сервера MCP",
  "public.mcp.scopes": "Області доступу OAuth",
  "public.mcp.tools": "Віддалені інструменти",
  "public.mcp.resources": "Віддалені ресурси",
  "public.mcp.other": "Інші варіанти інтеграції",
  "public.mcp.rest": "Документація REST API",
  "public.mcp.markdown": "Версія цієї сторінки у форматі Markdown",
  "public.mcp.browser":
    "Браузери з підтримкою WebMCP можуть читати інформацію про сайт і сторінку, відкривати публічні сторінки та показувати можливості віддаленого MCP.",
  "public.mcp.workspace":
    "В активному робочому просторі користувач, який увійшов, може переглядати робочі простори, документи, контакти, витрати та звіти, а також шукати компанії в ARES. Інструмент чернеток зберігає невиставлений рахунок і відкриває його в редакторі для перевірки.",
  "public.landing.documentTitle": "Виставлення рахунків для IT-фахівців у Чехії",
  "public.landing.title": "Виставлення рахунків для фрилансерів і малих компаній у Чехії",
  "public.landing.subtitle":
    "Виставляйте рахунки відповідно до вимог законодавства за лічені секунди з комп’ютера, телефона або ШІ-асистента.",
  "public.landing.cta.signUp": "Почати безкоштовно",
  "public.landing.cta.signIn": "У мене вже є обліковий запис",
  "public.landing.feature.compliance.title": "Відповідає вимогам Чехії та ЄС",
  "public.landing.feature.compliance.body":
    "Усі три податкові режими, обов’язкові реквізити, коригувальні податкові документи та податкові документи до отриманих платежів.",
  "public.landing.feature.ares.title": "Пошук в ARES",
  "public.landing.feature.ares.body": "Введіть IČO, і дані компанії заповняться автоматично.",
  "public.landing.feature.qr.title": "QR-платежі",
  "public.landing.feature.qr.body": "QR Platba для CZK та EPC QR для EUR на кожному рахунку.",
  "public.landing.feature.fx.title": "Іноземні валюти",
  "public.landing.feature.fx.body": "Щоденні обмінні курси ЧНБ, застосовані так, як вимагає закон.",
  "public.landing.feature.mobile.title": "Насамперед для телефона",
  "public.landing.feature.mobile.body":
    "Фотографуйте чеки, надсилайте рахунки й записуйте платежі в дорозі.",
  "public.landing.feature.mcp.title": "Працює з ШІ-асистентами",
  "public.landing.feature.mcp.body":
    "Підключіть Claude або інший MCP-клієнт саме з тими дозволами, які ви виберете.",
  "public.landing.selfHosted":
    "Можна розгорнути самостійно: запускайте Kvitbit на власному сервері.",
  "public.landing.signUpDisabled":
    "Реєстрацію в цій інсталяції вимкнено. Попросіть запрошення в адміністратора.",
  "public.landing.language": "Мова",

  "public.legal.terms": "Умови використання",
  "public.legal.privacy": "Політика конфіденційності",
  "public.legal.cookies": "Файли cookie",
  "public.legal.loadFailed": "Не вдалося завантажити цю сторінку.",
  "public.legal.fallbackLink": "Відкрити спрощену версію",
  "public.footer.copyright": "© {year} Kvitbit",

  "public.androidDownload.title": "Kvitbit для Android",
  "public.androidDownload.subtitle":
    "Установіть застосунок напряму або отримуйте оновлення через Obtainium.",
  "public.androidDownload.download": "Завантажити APK",
  "public.androidDownload.version": "Версія {version}",
  "public.androidDownload.size": "Розмір {size}",
  "public.androidDownload.checksum": "Контрольна сума SHA-256",
  "public.androidDownload.copyChecksum": "Копіювати контрольну суму",
  "public.androidDownload.signingCert": "Відбиток сертифіката підпису",
  "public.androidDownload.obtainium.title": "Автоматичні оновлення через Obtainium",
  "public.androidDownload.obtainium.body":
    "Додайте Kvitbit в Obtainium, щоб отримувати оновлення одразу після виходу.",
  "public.androidDownload.obtainium.cta": "Додати в Obtainium",
  "public.androidDownload.notPublished":
    "Версію для Android ще не опубліковано. Скористайтеся мобільною вебверсією нижче або додайте Kvitbit в Obtainium, щоб автоматично отримати перший випуск.",
  "public.androidDownload.releaseFailed":
    "Інформація про випуск зараз недоступна. Ви все одно можете скористатися Obtainium.",

  "public.error.not_found.title": "Сторінку не знайдено",
  "public.error.not_found.body": "Можливо, в адресі є помилка або сторінку видалено.",
  "public.error.no_access.title": "Немає доступу",
  "public.error.no_access.body":
    "Ви не є учасником цього робочого простору або ваш доступ було скасовано.",
  "public.error.no_access.switch": "Змінити робочий простір",
  "public.error.server.title": "Щось пішло не так",
  "public.error.server.body": "Не вдалося виконати ваш запит. Спробуйте ще раз.",
  "public.error.server.requestId": "ID запиту: {requestId}",
  "public.error.offline.title": "Ви не в мережі",
  "public.error.offline.body": "Підключіться до інтернету, щоб продовжити.",

  "share.view.title": "{kind} {number}",
  "share.view.from": "Постачальник: {issuer}",
  "share.view.amountDue": "До сплати",
  "share.view.dueOn": "Термін оплати: {date}",
  "share.view.issuedOn": "Виставлено {date}",
  "share.view.payWithQr": "Оплатити за QR-кодом",
  "share.view.scanHint": "Відскануйте код у банківському застосунку.",
  "share.view.bankDetails": "Платіжні реквізити",
  "share.view.copyIban": "Копіювати IBAN",
  "share.view.copyVs": "Копіювати варіабельний символ",
  "share.view.copyAmount": "Копіювати суму",
  "share.view.notTaxDocument": "Це рахунок-проформа, а не податковий документ.",
  "share.view.creditNoteFor": "Коригувальний податковий документ до документа {number}",
  "share.view.paidThanks": "Оплачено. Дякуємо!",
  "share.view.cancelled": "Цей документ скасовано.",
  "share.view.gone.title": "Це посилання більше недоступне",
  "share.view.gone.body": "Попросіть відправника надіслати нове посилання.",
  "share.view.language": "Мова документа",
  "share.view.downloadFailed": "Не вдалося завантажити PDF. Спробуйте ще раз.",
  "share.view.issuerPreview": "Ви переглядаєте власний документ. Перегляди не враховуються.",
  "share.view.poweredBy": "Надіслано через Kvitbit",

  "mcp.consent.title": "{client} запитує доступ до Kvitbit",
  "mcp.consent.redirectHost": "Після схвалення ви повернетеся на {host}.",
  "mcp.consent.workspace": "Робочий простір",
  "mcp.consent.pickWorkspace": "Виберіть робочий простір, яким може користуватися цей застосунок",
  "mcp.consent.permissions": "Дозволи",
  "mcp.consent.approve": "Дозволити доступ",
  "mcp.consent.deny": "Відхилити",
  "mcp.consent.noWorkspace": "Спочатку створіть робочий простір.",
  "mcp.consent.roleCannotGrant": "Ваша роль тут не дозволяє надати те, що запитує цей застосунок.",
  "mcp.consent.accountantReadOnly": "Як бухгалтер ви можете надати лише доступ на читання.",
  "mcp.consent.unknownRedirect":
    "Адресу повернення цього застосунку не зареєстровано. Надати доступ неможливо.",
  "mcp.consent.revokeHint":
    "Ви можете будь-коли відкликати доступ у розділі «Налаштування» → «Підключені застосунки».",
  "mcp.consent.expired": "Термін дії запиту минув. Почніть підключення в застосунку знову.",

  "invitation.landing.title": "Приєднатися до робочого простору {workspace}",
  "invitation.landing.body":
    "{inviter} запрошує вас приєднатися до робочого простору {workspace} з роллю {role}.",
  "invitation.landing.accept": "Прийняти запрошення",
  "invitation.landing.signInToAccept": "Увійдіть, щоб прийняти",
  "invitation.landing.signUpToAccept": "Створіть обліковий запис, щоб прийняти",
  "invitation.landing.wrongAccount":
    "Це запрошення надіслано на {email}. Щоб прийняти його, увійдіть із цією адресою.",
  "invitation.landing.expired": "Термін дії цього запрошення минув. Попросіть нове.",
  "invitation.landing.revoked": "Це запрошення відкликано.",
  "invitation.landing.accepted": "Це запрошення вже прийнято.",
  "invitation.landing.open": "Відкрити робочий простір",
  "invitation.landing.notFound": "Такого запрошення не існує.",
} as const satisfies LocaleSection<"uk", typeof en>;
