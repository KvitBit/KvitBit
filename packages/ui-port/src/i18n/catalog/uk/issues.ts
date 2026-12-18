import type { LocaleSection } from "../../types";
import type { issues as en } from "../en/issues";

export const issues = {
  // domain IssueCode (@kvitbit/domain action.ts)
  "issue.ico.checksum": "Цей IČO недійсний. Перевірте цифри.",
  "issue.vat.not_allowed_for_regime": "Цей режим ПДВ недоступний для вашого податкового режиму.",
  "issue.document.buyer_vat_id_required": "Для цього режиму ПДВ потрібен податковий номер клієнта.",
  "issue.document.lines_required": "Додайте принаймні одну позицію.",
  "issue.document.due_before_issue": "Термін оплати не може бути раніше дати виставлення.",
  "issue.credit_note.exceeds_original":
    "Коригувальний податковий документ не може перевищувати суму початкового документа.",
  "issue.final_invoice.proforma_unpaid": "Рахунок-проформу ще не оплачено.",
  "issue.payment.currency_mismatch": "Валюта платежу має збігатися з валютою документа.",
  "issue.payment.has_tax_document":
    "До цього платежу виставлено податковий документ до отриманого платежу. Спершу анулюйте його коригувальним податковим документом.",
  "issue.numbering.pattern_invalid":
    "Шаблон номера недійсний. Він має містити лічильник (NNNN), наприклад YYYY-NNNN.",
  "issue.qr.field_too_long": "Один із платіжних реквізитів задовгий для QR-коду.",
  "issue.fx.rate_missing": "Для цієї дати немає обмінного курсу.",
  "issue.fx.manual_rate_invalid": "Введіть додатні обмінний курс і кількість.",
  "issue.fx.manual_not_allowed_for_czk": "Для CZK не можна задати обмінний курс вручну.",
  "issue.attachment.too_large": "Файл завеликий.",
  "issue.attachment.type_rejected": "Цей тип файлу не підтримується.",
  "issue.schedule.cadence_invalid": "Інтервал повторення недійсний.",
  "issue.schedule.issue_as_invalid":
    "Регулярний розклад може виставляти лише рахунки або рахунки-проформи.",
  "issue.schedule.auto_send_invalid": "Виберіть дійсний варіант автоматичного надсилання.",
  "issue.schedule.template_name_required": "Введіть назву шаблону.",
  "issue.tax_profile.birth_date_or_number_required":
    "Введіть дату народження або ідентифікаційний номер.",
  "issue.tax_profile.birth_date_in_future": "Дата народження не може бути в майбутньому.",
  "issue.tax_profile.child_id_duplicate": "Кожна дитина повинна мати унікальний ідентифікатор.",
  "issue.tax_profile.child_unknown": "Ця дитина не зазначена у податковому профілі.",
  "issue.tax_profile.child_order_months_exceed":
    "Сума місяців для цієї черговості дитини не може перевищувати 12 на рік.",
  "issue.tax_profile.ztpp_months_exceed_months":
    "Місяці ZTP/P не можуть перевищувати загальну кількість місяців.",
  "issue.tax_profile.spouse_required":
    "Додайте дані чоловіка або дружини перед зазначенням місяців.",
  "issue.tax_profile.disability_required": "Виберіть групу інвалідності перед зазначенням місяців.",
  "issue.address_book.in_use":
    "Ця адресна книга активна або на неї посилаються синхронізовані контакти.",
  "issue.address_book.not_remote": "Цей контакт не пов'язаний із віддаленою адресною книгою.",
  "issue.address_book.url_refused": "URL адресної книги відхилено з міркувань безпеки.",
  "issue.contact.particulars_read_only":
    "Дані, синхронізовані з віддаленої адресної книги, тут не можна редагувати.",
  "issue.report.period_invalid": "Виберіть дійсний період звіту.",
  "issue.report.export_invalid": "Параметри експорту недійсні.",
  "issue.expense.vat_invalid": "Дані ПДВ для витрати недійсні.",
  "issue.schedule.missed_occurrences":
    "Розклад призупинено, бо кілька запланованих виставлень було пропущено.",
  "issue.schedule.contact_email_required":
    "Щоб автоматично надсилати регулярні документи, додайте контакту email-адресу для рахунків.",
  "issue.workspace.slug_invalid": "Використовуйте лише малі латинські літери, цифри та дефіси.",
  "issue.workspace.slug_taken": "Ця адреса вже зайнята.",
  "issue.member.owner_cannot_leave": "Власник не може вийти. Спершу передайте право власності.",
  "issue.invitation.not_pending": "Це запрошення вже неактуальне.",
  "issue.bank_account.in_use":
    "Цей банківський рахунок використовується в документах або як типовий.",
  "issue.bank_account.replacement_invalid":
    "Як заміну виберіть інший банківський рахунок у тій самій валюті.",
  "issue.branding.image_too_large": "Зображення завелике. Ліміт — 2 МБ.",
  "issue.branding.image_type_rejected": "Використайте зображення PNG або JPEG.",
  "issue.branding.accent_invalid": "Введіть колір у форматі #RRGGBB.",
  "issue.theme.json_invalid": "Цей файл не є коректним експортом із Material Theme Builder.",
  "issue.theme.too_large": "Файл теми завеликий. Ліміт — 64 КБ.",
  "issue.theme.seed_invalid": "Введіть базовий колір у форматі #RRGGBB.",
  "issue.theme.low_contrast": "Деякі кольори цієї теми мають низький контраст.",
  "issue.reminder.document_settled": "Документ уже оплачено, тому нагадування не надіслано.",
  "issue.expense.incomplete": "У витраті бракує обов’язкових даних.",
  "issue.expense.variable_symbol_invalid": "Змінний символ має містити від 1 до 10 цифр.",
  "issue.bank_movement.currency_mismatch":
    "Валюта розподілу має збігатися з валютою банківської операції.",
  "issue.bank_movement.direction_mismatch":
    "Вхідні операції прив’язуються до документів, а вихідні — до витрат.",
  "issue.bank_movement.amount_exceeds_remaining":
    "Розподілена сума перевищує залишок нерозподіленої суми.",
  "issue.bank_movement.allocations_required": "Додайте принаймні один цільовий запис.",
  "issue.bank_movement.duplicate_target": "Кожен документ або витрату можна вказати лише раз.",
  "issue.bank_movement.cannot_ignore_allocated":
    "Операцію з прив’язаними платежами не можна ігнорувати. Проігноруйте залишок або спочатку видаліть платежі.",
  "issue.bank_movement.no_remainder": "У цієї операції немає нерозподіленого залишку.",
  "issue.bank_movement.cannot_reopen":
    "Повторно відкрити можна лише проігноровану операцію або операцію із закритим залишком.",
  "issue.bank_mail_feed.not_configured":
    "Поштовий прийом банківських платежів не налаштовано на сервері.",
  "issue.bank_mail_feed.bank_account_archived":
    "Архівні банківські рахунки не можуть використовувати поштовий прийом платежів.",
  "issue.bank_mail_feed.allowed_sender_invalid":
    "Введіть коректну адресу електронної пошти або домен.",
  "issue.export.not_ready": "Експорт ще готується.",
  "issue.page.cursor_mismatch": "Список змінився. Завантажте його знову з початку.",
  "issue.request.malformed": "Запит не вдалося розпізнати.",
  "issue.mcp.confirmation_invalid": "Підтвердження недійсне.",
  "issue.mcp.confirmation_mismatch": "Підтвердження не відповідає запитаній дії.",
  "issue.mcp.confirmation_expired": "Термін дії підтвердження минув. Запитайте ще раз.",
  "issue.mcp.confirmation_required": "Ця дія потребує вашого підтвердження.",

  // UI-only form codes (spec rule F1)
  "issue.form.required": "Це поле обов’язкове.",
  "issue.form.invalid": "Перевірте це значення.",
  "issue.form.validation_unavailable": "Перевірка недоступна. Спробуйте ще раз.",
  "issue.form.decimal_invalid": "Введіть число, наприклад 1 234,50.",
  "issue.form.integer_invalid": "Введіть ціле число.",
  "issue.form.email_invalid": "Введіть коректну email-адресу.",
  "issue.form.date_invalid": "Введіть коректну дату.",
  "issue.form.date_range_invalid": "Дата завершення не може бути раніше дати початку.",
  "issue.form.url_invalid": "Введіть коректну вебадресу.",
  "issue.form.too_long": "Використайте не більше {max} символів.",
  "issue.form.min_value": "Значення має бути не менше {min}.",
  "issue.form.max_value": "Значення має бути не більше {max}.",
  "issue.form.positive_required": "Значення має бути більше нуля.",
  "issue.form.ico_format": "IČO складається з 8 цифр.",
  "issue.form.dic_invalid": "Введіть чеський DIČ у форматі CZ і 8–10 цифр.",
  "issue.form.vat_id_invalid": "Цей номер платника ПДВ не відповідає формату, що діє в {country}.",
  "issue.form.vat_id_country_unknown":
    "Почніть номер платника ПДВ з коду країни ЄС, наприклад CZ або DE.",
  "issue.form.iban_invalid": "Введіть коректний IBAN.",
  "issue.form.bic_invalid": "Введіть коректний BIC (8 або 11 символів).",
  "issue.form.bank_account_invalid":
    "Введіть коректний номер чеського банківського рахунку, наприклад 19-2000145399/0800.",
  "issue.form.hex_color_invalid": "Введіть колір у форматі #RRGGBB.",
  "issue.form.password_mismatch": "Паролі не збігаються.",
  "issue.form.password_too_short": "Використайте щонайменше {min} символів.",
  "issue.form.terms_required": "Щоб продовжити, прийміть умови.",
  "issue.form.confirmation_mismatch": "Текст не збігається.",
  "issue.form.file_too_large": "Файл більший за {megabytes} МБ.",
  "issue.form.file_type_rejected": "Цей тип файлу не підтримується.",
  "issue.form.scopes_required": "Виберіть принаймні один дозвіл.",
  "issue.form.vat_sum_mismatch":
    "Розподіл ПДВ не збігається із загальною сумою. Різниця: {difference}.",

  // Better Auth outcomes mapped by the auth adapter (spec 5)
  "issue.auth.invalid_credentials": "Неправильна email-адреса або пароль.",
  "issue.auth.email_not_verified": "Спершу підтвердьте email-адресу. Ми надіслали вам посилання.",
  "issue.auth.email_taken": "Обліковий запис із цією email-адресою вже існує. Увійдіть у нього.",
  "issue.auth.password_weak":
    "Виберіть надійніший пароль: щонайменше 10 символів, який нелегко вгадати.",
  "issue.auth.password_breached": "Цей пароль трапився у витоку даних. Виберіть інший.",
  "issue.auth.password_wrong": "Поточний пароль неправильний.",
  "issue.auth.bot_proof_required": "Пройдіть перевірку, що ви людина.",
  "issue.auth.link_expired": "Термін дії цього посилання минув або його вже використано.",
  "issue.auth.passkey_failed":
    "Не вдалося використати ключ доступу. Спробуйте ще раз або виберіть інший спосіб входу.",
  "issue.auth.passkey_unsupported": "Цей пристрій або браузер не підтримує ключі доступу.",
  "issue.auth.last_sign_in_method": "Не можна видалити ваш єдиний спосіб входу.",
  "issue.auth.sole_owner":
    "Ви єдиний власник робочого простору. Спершу передайте право власності або закрийте його.",
  "issue.auth.email_unchanged": "Це вже ваша email-адреса.",
} as const satisfies LocaleSection<"uk", typeof en>;
