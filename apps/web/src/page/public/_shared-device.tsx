/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * The shared-device choice and the unsynced warning on every page that starts a sign-in (sign-in,
 * sign-up, invitation). The choice lives device-wide in `KeyValue` and holds no user data, so a
 * shared browser pre-checks the box for the next person. The warning never says whose changes
 * wait here or how many.
 */

import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { copy } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import type { Markup } from "../../ui/html";
import { Banner, Checkbox } from "../../ui/kit";

const SHARED_DEVICE_KEY = "kvitbit.shared-device";

/** The remembered choice; absent means a personal device. */
export const loadSharedDevice = Effect.flatMap(LocalStore, (store) =>
  store.keyValue.get("local", SHARED_DEVICE_KEY),
).pipe(Effect.map(Option.exists((value) => value === "1")));

/** Whether any account's changes wait in this browser. */
export const loadDeviceUnsynced = Effect.flatMap(LocalStore, (store) => store.deviceUnsynced);

export const rememberSharedDevice = Effect.fn("rememberSharedDevice")(function* (checked: boolean) {
  const { keyValue } = yield* LocalStore;
  yield* checked
    ? keyValue.set("local", SHARED_DEVICE_KEY, "1")
    : keyValue.remove("local", SHARED_DEVICE_KEY);
});

const text = copy({
  cs: {
    label: "Toto je sdílené zařízení",
    hint: "Data se neuchovají pro práci offline a po zavření prohlížeče budete odhlášeni.",
    unsynced:
      "V tomto prohlížeči jsou nesynchronizované změny. Přihlaste se stejným účtem a odešlou se; přihlášení k jinému účtu je smaže.",
  },
  en: {
    label: "This is a shared device",
    hint: "No data is kept for offline use, and you're signed out when the browser closes.",
    unsynced:
      "This browser has unsynced changes. Sign in with the same account to send them; another account deletes them.",
  },
  pl: {
    label: "To jest urządzenie współdzielone",
    hint: "Dane nie są przechowywane do pracy offline, a po zamknięciu przeglądarki nastąpi wylogowanie.",
    unsynced:
      "W tej przeglądarce są niezsynchronizowane zmiany. Zaloguj się na to samo konto, aby je wysłać; logowanie na inne konto je usunie.",
  },
  sk: {
    label: "Toto je zdieľané zariadenie",
    hint: "Údaje sa neuchovajú na prácu offline a po zatvorení prehliadača budete odhlásení.",
    unsynced:
      "V tomto prehliadači sú nesynchronizované zmeny. Prihláste sa rovnakým účtom a odošlú sa; prihlásenie do iného účtu ich vymaže.",
  },
  uk: {
    label: "Це спільний пристрій",
    hint: "Дані не зберігаються для роботи офлайн, а після закриття браузера ви вийдете з облікового запису.",
    unsynced:
      "У цьому браузері є несинхронізовані зміни. Увійдіть у той самий обліковий запис, щоб надіслати їх; вхід в інший обліковий запис їх видалить.",
  },
  vi: {
    label: "Đây là thiết bị dùng chung",
    hint: "Không lưu dữ liệu để dùng ngoại tuyến, và bạn sẽ bị đăng xuất khi đóng trình duyệt.",
    unsynced:
      "Trình duyệt này có thay đổi chưa đồng bộ. Đăng nhập cùng tài khoản để gửi chúng; đăng nhập tài khoản khác sẽ xóa chúng.",
  },
});

export const deviceUnsyncedBanner = (o: {
  readonly show: boolean;
  readonly locale: PageContext["locale"];
}): Markup | null => (o.show ? <Banner text={text(o.locale, "unsynced")} tone="warning" /> : null);

export const sharedDeviceBox = (o: {
  readonly id: string;
  readonly locale: PageContext["locale"];
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onToggle: (checked: boolean) => Action;
}): Markup => (
  <Checkbox
    id={o.id}
    label={text(o.locale, "label")}
    hint={text(o.locale, "hint")}
    checked={o.checked}
    onToggle={o.onToggle}
    disabled={o.disabled}
  />
);
