import type { LocaleSection } from "../../types";
import type { errors as en } from "../en/errors";

export const errors = {
  "error.network": "Не вдається з’єднатися з Kvitbit. Перевірте з’єднання та спробуйте ще раз.",
  "error.offline": "Ви офлайн.",
  "error.pendingSync": "Зачекайте, доки очікувані зміни буде надіслано, і спробуйте ще раз.",
  "error.timeout": "Сервер надто довго не відповідав. Спробуйте ще раз.",
  "error.cancelled": "Запит скасовано.",
  "error.unknown": "На нашому боці сталася помилка. Спробуйте ще раз.",
  "error.unknownWithId": "На нашому боці сталася помилка. ID запиту: {requestId}",
  "error.invalid": "Деякі поля потребують вашої уваги.",
  "error.review.archived": "Цей контакт заархівовано.",
  "error.review.issued": "Цей документ більше не є чернеткою.",
  "error.review.unknown":
    "Значення недоступне. Виберіть останню версію, щоб зберегти значення на сервері.",
  "error.notFound": "Цей елемент не існує або його видалено.",
  "error.forbidden": "Ваша роль не дозволяє цю дію.",
  "error.unauthorized.missing": "Щоб продовжити, увійдіть.",
  "error.unauthorized.invalid": "Ваш сеанс більше не дійсний. Увійдіть знову.",
  "error.unauthorized.expired": "Термін дії сеансу минув. Увійдіть знову.",
  "error.unauthorized.credential_not_allowed":
    "Ці облікові дані не можна використати для цієї дії.",
  "error.unauthorized.reauthentication_required": "З міркувань безпеки увійдіть знову.",
  "error.invalidBotProof": "Перевірка, що ви людина, застаріла. Спробуйте ще раз.",
  "error.originRejected": "Запит надійшов з ненадійної сторінки і був заблокований.",
  "error.preconditionFailed": "Тим часом це змінив хтось інший.",
  "error.preconditionRequired":
    "Застаріла версія застосунку. Перезавантажте сторінку та спробуйте ще раз.",
  "error.payloadTooLarge": "Файл завеликий. Ліміт — {megabytes} МБ.",
  "error.rateLimited": "Забагато спроб. Спробуйте знову через {seconds} с.",
  "error.conflict.revision_changed":
    "Тим часом це змінив хтось інший. Перезавантажте, щоб побачити актуальну версію.",
  "error.conflict.document_locked": "Цей документ заблоковано для редагування.",
  "error.conflict.illegal_transition": "У поточному стані ця дія неможлива.",
  "error.conflict.duplicate": "Такий запис уже існує.",
  "error.conflict.idempotency_mismatch":
    "Цей запит уже надсилали з іншими даними. Перезавантажте сторінку та спробуйте ще раз.",
  "error.unavailable.company_registry":
    "Реєстр компаній ARES не відповідає. Дані можна заповнити вручну.",
  "error.unavailable.exchange_rates": "Курси ЧНБ зараз недоступні.",
  "error.unavailable.blob_storage": "Сховище файлів зараз недоступне. Спробуйте пізніше.",
  "error.unavailable.database": "Kvitbit тимчасово недоступний. Спробуйте за хвилину.",
  "error.unavailable.address_book":
    "Не вдалося зв’язатися з адресною книгою. Спробуйте за хвилину.",
  "error.unavailable.retryIn": "Спробуйте знову через {seconds} с.",
  "error.staleRevision.title": "Ця сторінка застаріла",
  "error.staleRevision.body":
    "Хтось інший зберіг зміни. Перезавантажте сторінку, щоб продовжити з актуальної версії, а потім повторіть свої зміни.",
} as const satisfies LocaleSection<"uk", typeof en>;
