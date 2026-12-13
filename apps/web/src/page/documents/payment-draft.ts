import { PaymentMethod } from "@kvitbit/domain";
import { LocalStore, type PaymentDraftRequest } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const Draft = Schema.Struct({
  amount: Schema.String,
  paidOn: Schema.String,
  method: PaymentMethod,
  revision: Schema.Int,
});

export const localPayment = Effect.fn("web.localPayment")(function* (request: PaymentDraftRequest) {
  const store = yield* LocalStore;
  return yield* store.paymentDraft(request);
});

export const draftCopy = {
  en: {
    save: "Save draft on this device",
    hint: "Drafts exclude notes. Confirm online to record the payment. It won’t be sent automatically.",
    saved: "Draft saved on this device.",
    restored: "Draft restored. Check the payment history before confirming.",
    unavailable: "Couldn’t save a draft on this device. Keep this dialog open.",
    readFailed: "Couldn’t load the local draft. Check the payment history before confirming.",
    stale: "The document changed. Check the balance and payment details before confirming.",
    review: "I’ve checked the changes",
    clearFailed: "The local draft may still be on this device. Don’t record this payment again.",
  },
  cs: {
    save: "Uložit koncept na zařízení",
    hint: "Koncept neobsahuje poznámku. Platbu potvrďte online. Automaticky se neodešle.",
    saved: "Koncept uložen na tomto zařízení.",
    restored: "Koncept obnoven. Před potvrzením zkontrolujte historii plateb.",
    unavailable: "Koncept na tomto zařízení nelze uložit. Nechte dialog otevřený.",
    readFailed: "Koncept nelze načíst. Před potvrzením zkontrolujte historii plateb.",
    stale: "Doklad se změnil. Před potvrzením zkontrolujte zůstatek a údaje o platbě.",
    review: "Změny jsem zkontroloval(a)",
    clearFailed: "Koncept mohl zůstat na zařízení. Platbu znovu nezaznamenávejte.",
  },
  sk: {
    save: "Uložiť koncept na zariadení",
    hint: "Koncept neobsahuje poznámku. Platbu potvrďte online. Automaticky sa neodošle.",
    saved: "Koncept uložený na tomto zariadení.",
    restored: "Koncept obnovený. Pred potvrdením skontrolujte históriu platieb.",
    unavailable: "Koncept sa na zariadení nedá uložiť. Nechajte dialóg otvorený.",
    readFailed: "Koncept sa nedá načítať. Pred potvrdením skontrolujte históriu platieb.",
    stale: "Doklad sa zmenil. Pred potvrdením skontrolujte zostatok a údaje o platbe.",
    review: "Zmeny som skontroloval(a)",
    clearFailed: "Koncept mohol zostať na zariadení. Platbu znova nezaznamenávajte.",
  },
  pl: {
    save: "Zapisz szkic na urządzeniu",
    hint: "Szkic nie zawiera notatki. Potwierdź płatność online. Nie zostanie wysłana automatycznie.",
    saved: "Szkic zapisany na tym urządzeniu.",
    restored: "Przywrócono szkic. Przed potwierdzeniem sprawdź historię płatności.",
    unavailable: "Nie można zapisać szkicu na urządzeniu. Pozostaw okno otwarte.",
    readFailed: "Nie można wczytać szkicu. Przed potwierdzeniem sprawdź historię płatności.",
    stale: "Dokument się zmienił. Przed potwierdzeniem sprawdź saldo i szczegóły płatności.",
    review: "Sprawdzono zmiany",
    clearFailed: "Szkic mógł pozostać na urządzeniu. Nie rejestruj ponownie tej płatności.",
  },
  uk: {
    save: "Зберегти чернетку на пристрої",
    hint: "Чернетка не містить приміток. Підтвердьте платіж онлайн. Він не надішлеться автоматично.",
    saved: "Чернетку збережено на цьому пристрої.",
    restored: "Чернетку відновлено. Перед підтвердженням перевірте історію платежів.",
    unavailable: "Не вдалося зберегти чернетку на пристрої. Залиште вікно відкритим.",
    readFailed: "Не вдалося відкрити чернетку. Перед підтвердженням перевірте історію платежів.",
    stale: "Документ змінився. Перед підтвердженням перевірте залишок і дані платежу.",
    review: "Зміни перевірено",
    clearFailed: "Чернетка могла залишитися на пристрої. Не реєструйте цей платіж повторно.",
  },
  vi: {
    save: "Lưu bản nháp trên thiết bị",
    hint: "Bản nháp không lưu ghi chú. Hãy xác nhận trực tuyến để ghi nhận thanh toán. Hệ thống sẽ không tự gửi.",
    saved: "Đã lưu bản nháp trên thiết bị này.",
    restored: "Đã khôi phục bản nháp. Kiểm tra lịch sử thanh toán trước khi xác nhận.",
    unavailable: "Không thể lưu bản nháp trên thiết bị này. Hãy giữ hộp thoại mở.",
    readFailed: "Không thể tải bản nháp. Kiểm tra lịch sử thanh toán trước khi xác nhận.",
    stale: "Chứng từ đã thay đổi. Kiểm tra số dư và chi tiết thanh toán trước khi xác nhận.",
    review: "Tôi đã kiểm tra thay đổi",
    clearFailed: "Bản nháp có thể vẫn còn trên thiết bị. Không ghi nhận lại khoản thanh toán này.",
  },
};
