import type { ImportStatus } from "@kvitbit/api-contract";
import type { Localized } from "@kvitbit/domain/contract";
import type { DeliveryObservation } from "../api/errors";

export type ImportState = typeof ImportStatus.Type.state;
type ImportAction = typeof ImportStatus.Type.action;
export type ImportStatusLookupError = "forbidden" | "unavailable" | "transport";

export interface ImportOutcomeCopy {
  readonly states: Readonly<Record<ImportState, string>>;
  readonly headlines: Readonly<Record<ImportState | "unconfirmed" | "not_started", string>>;
  readonly actions: Readonly<Record<ImportAction, string>>;
  readonly delivery: Readonly<Record<DeliveryObservation, string>>;
  readonly lookupErrors: Readonly<Record<ImportStatusLookupError, string>>;
  readonly operations: Readonly<Record<string, string>>;
  readonly reasons: Readonly<Record<string, string>>;
  readonly checkStatus: string;
  readonly checkingStatus: string;
  readonly copyReference: string;
  readonly copiedReference: string;
  readonly copyFailed: string;
  readonly referenceLabel: string;
  readonly attemptLabel: string;
  readonly actionLabel: string;
  readonly operationLabel: string;
  readonly lastConfirmedLabel: string;
  readonly reasonLabel: string;
  readonly deliveryLabel: string;
  readonly recoveredNotice: string;
  readonly uncertaintyWithCount: (unknown: number, committed: number) => string;
  readonly uncertaintyUnresolved: (committed: number) => string;
  readonly uncertaintyNoStatus: string;
  readonly preAdmissionSafe: string;
  readonly preparedNotStarted: string;
  readonly forbiddenAction: string;
  readonly noExportUploadNotice: string;
  readonly startCorrection: string;
  readonly correctionNotice: string;
  readonly backToPreview: string;
  readonly nextSaved: string;
  readonly dismiss: string;
  readonly counts: {
    readonly selected: string;
    readonly committed: string;
    readonly created: string;
    readonly fulfilled: string;
    readonly skipped: string;
    readonly blocked: string;
    readonly stopped: string;
    readonly pending: string;
    readonly inProgress: string;
    readonly unknown: string;
    readonly replayed: string;
    readonly matched: string;
  };
}

const en: ImportOutcomeCopy = {
  states: {
    prepared: "Prepared",
    running: "Running",
    completed: "Completed",
    stopped: "Stopped",
    unresolved: "Unresolved",
  },
  headlines: {
    prepared: "Import prepared, not started",
    running: "Import is still running",
    completed: "Import complete",
    stopped: "Import stopped",
    unresolved: "Import outcome unresolved",
    unconfirmed: "Import outcome unconfirmed",
    not_started: "Import did not start",
  },
  actions: {
    wait: "Wait for the server to finish and check status again. Do not start another import yet.",
    review: "Review the saved records and reported items before making further changes.",
    reconcile:
      "Check what was already saved in your workspace and check status again before importing again so you avoid duplicates.",
    support:
      "Contact support and share the reference below. Do not upload or email your export file — the reference is enough to investigate.",
    done: "All selected items finished.",
  },
  delivery: {
    response_received: "The server returned an error response.",
    response_undecodable:
      "The server responded, but this app could not read the response. Earlier changes may already be saved.",
    transport_failure:
      "The connection ended before a response arrived. Disconnecting does not cancel work on the server.",
    local_cancellation:
      "The request was interrupted on this device. Interrupting the request does not cancel work that already reached the server.",
  },
  lookupErrors: {
    forbidden: "Import status evidence is unavailable or you no longer have permission to view it.",
    unavailable:
      "Could not load the latest import status from the server right now. Check status again shortly.",
    transport:
      "Could not reach the server to check the import status. Check your connection and check status again.",
  },
  operations: {
    "contact.lookup": "Match contact",
    "contact.create": "Create contact",
    "contact.upsert": "Save contact",
    "contact.save": "Save contact",
    "document.lookup": "Check existing document",
    "document.create": "Create document",
    "document.import": "Import document",
    "document.issue": "Issue document",
    "document.edit": "Update document number",
    "document.renumber": "Update document number",
    "document.cancel": "Cancel document",
    "payment.lookup": "Check existing payment",
    "payment.record": "Record payment",
    "expense.lookup": "Check existing expense",
    "expense.record": "Record expense",
    finalize: "Finalize import",
    "import.finalize": "Finalize import",
  },
  reasons: {
    duplicate_number: "Duplicate document number in workspace",
    revision_changed: "A record changed while the import was running",
    document_locked: "Document is locked",
    idempotency_mismatch: "This import handle was already used or its selection changed",
    illegal_transition: "Record is in a state that does not allow this change",
    database: "Database temporarily unavailable",
    exchange_rates: "Exchange rate service temporarily unavailable",
    company_registry: "Company registry temporarily unavailable",
    email: "Email service temporarily unavailable",
    storage: "File storage temporarily unavailable",
    local_storage: "Could not save recovery data in local storage on this device",
    forbidden: "Missing permission for this workspace",
    not_found: "Required record was not found",
    interrupted: "Execution was interrupted on the server",
    unknown: "Unexpected server error",
    payload_too_large: "Export file exceeds the maximum upload size",
    rate_limited: "Too many requests — wait a moment before checking again",
    offline: "No network connection",
    timeout: "The request timed out",
  },
  checkStatus: "Check status",
  checkingStatus: "Checking status…",
  copyReference: "Copy reference",
  copiedReference: "Copied",
  copyFailed: "Copy failed",
  referenceLabel: "Support reference",
  attemptLabel: "Attempt ID",
  actionLabel: "Recommended next step",
  operationLabel: "Stopped at step",
  lastConfirmedLabel: "Last confirmed step",
  reasonLabel: "Observed reason",
  deliveryLabel: "Connection status",
  recoveredNotice: "Recovered your previous import after restart.",
  uncertaintyWithCount: (unknown, committed) =>
    `${committed} confirmed writes so far, and ${unknown} unconfirmed operations. Do not assume rollback or run the same import automatically.`,
  uncertaintyUnresolved: (committed) =>
    `${committed} confirmed writes so far, but the final outcome is not confirmed yet. Check status or review saved records before repeating.`,
  uncertaintyNoStatus:
    "The server has not confirmed whether writes were saved. This app will not retry automatically to avoid duplicate records.",
  preAdmissionSafe:
    "No changes were saved to your workspace. Review the reason above before starting again.",
  preparedNotStarted:
    "The import was prepared but did not start writing yet. You can check status again or return to preview.",
  forbiddenAction:
    "This account cannot view the import status for this workspace. Ask a workspace owner or admin to check it.",
  noExportUploadNotice: "Never email or upload your original export file to support.",
  startCorrection: "Import corrected files",
  correctionNotice:
    "This submission will be linked as a correction to your previous import attempt.",
  backToPreview: "Back to preview",
  nextSaved: "Next saved import",
  dismiss: "Start a new import",
  counts: {
    selected: "Selected",
    committed: "Confirmed writes",
    created: "New records",
    fulfilled: "Fulfilled",
    skipped: "Skipped",
    blocked: "Blocked",
    stopped: "Stopped",
    pending: "Remaining",
    inProgress: "In progress",
    unknown: "Unconfirmed",
    replayed: "Already imported",
    matched: "Matched existing",
  },
};

const cs: ImportOutcomeCopy = {
  states: {
    prepared: "Připraveno",
    running: "Běží",
    completed: "Dokončeno",
    stopped: "Zastaveno",
    unresolved: "Nepotvrzeno",
  },
  headlines: {
    prepared: "Import připraven, ale nezačal",
    running: "Import stále běží",
    completed: "Import dokončen",
    stopped: "Import zastaven",
    unresolved: "Výsledek importu není potvrzen",
    unconfirmed: "Výsledek importu se nepodařilo potvrdit",
    not_started: "Import nezačal",
  },
  actions: {
    wait: "Počkejte na dokončení na serveru a znovu zkontrolujte stav. Zatím nespouštějte další import.",
    review: "Před dalšími kroky zkontrolujte uložené záznamy a nahlášené položky.",
    reconcile:
      "Před dalším importem ověřte, co se v pracovním prostoru už uložilo, a znovu zkontrolujte stav, abyste předešli duplicitám.",
    support:
      "Kontaktujte podporu a uveďte níže uvedený kód. Neposílejte ani nenahrávejte svůj exportní soubor — kód k prověření stačí.",
    done: "Všechny vybrané položky jsou hotové.",
  },
  delivery: {
    response_received: "Server vrátil chybovou odpověď.",
    response_undecodable:
      "Server odpověděl, ale aplikace nedokázala odpověď přečíst. Dřívější změny už mohou být uložené.",
    transport_failure:
      "Spojení se přerušilo před doručením odpovědi. Odpojení nezruší práci na serveru.",
    local_cancellation:
      "Požadavek byl přerušen na tomto zařízení. Přerušení nezruší práci, která už dorazila na server.",
  },
  lookupErrors: {
    forbidden: "Stav importu už není dostupný nebo k němu nemáte oprávnění.",
    unavailable:
      "Aktuální stav importu se teď nepodařilo načíst ze serveru. Zkontrolujte stav za chvíli znovu.",
    transport:
      "Nepodařilo se spojit se serverem pro ověření stavu importu. Zkontrolujte připojení a zkuste stav ověřit znovu.",
  },
  operations: {
    "contact.lookup": "Párování kontaktu",
    "contact.create": "Vytvoření kontaktu",
    "contact.upsert": "Uložení kontaktu",
    "contact.save": "Uložení kontaktu",
    "document.lookup": "Kontrola existujícího dokladu",
    "document.create": "Vytvoření dokladu",
    "document.import": "Import dokladu",
    "document.issue": "Vystavení dokladu",
    "document.edit": "Úprava čísla dokladu",
    "document.renumber": "Úprava čísla dokladu",
    "document.cancel": "Storno dokladu",
    "payment.lookup": "Kontrola existující platby",
    "payment.record": "Zapsání platby",
    "expense.lookup": "Kontrola existujícího nákladu",
    "expense.record": "Zapsání nákladu",
    finalize: "Dokončení importu",
    "import.finalize": "Dokončení importu",
  },
  reasons: {
    duplicate_number: "Duplicitní číslo dokladu v pracovním prostoru",
    revision_changed: "Záznam se během importu změnil",
    document_locked: "Doklad je uzamčený",
    idempotency_mismatch: "Tento kód importu už byl použit nebo se změnil výběr",
    illegal_transition: "Záznam je ve stavu, který tuto změnu nedovoluje",
    database: "Databáze je dočasně nedostupná",
    exchange_rates: "Kurzovní lístek je dočasně nedostupný",
    company_registry: "Registr firem je dočasně nedostupný",
    email: "E-mailová služba je dočasně nedostupná",
    storage: "Úložiště souborů je dočasně nedostupné",
    local_storage: "Nepodařilo se uložit data pro obnovu do místního úložiště na tomto zařízení",
    forbidden: "Chybí oprávnění pro tento pracovní prostor",
    not_found: "Požadovaný záznam nebyl nalezen",
    interrupted: "Zpracování na serveru bylo přerušeno",
    unknown: "Neočekávaná chyba serveru",
    payload_too_large: "Exportní soubor překračuje maximální povolenou velikost",
    rate_limited: "Příliš mnoho požadavků — před další kontrolou chvíli počkejte",
    offline: "Bez připojení k internetu",
    timeout: "Vypršel časový limit požadavku",
  },
  checkStatus: "Zkontrolovat stav",
  checkingStatus: "Kontrolujeme stav…",
  copyReference: "Zkopírovat kód",
  copiedReference: "Zkopírováno",
  copyFailed: "Kopírování selhalo",
  referenceLabel: "Kód pro podporu",
  attemptLabel: "ID pokusu",
  actionLabel: "Doporučený další krok",
  operationLabel: "Zastaveno v kroku",
  lastConfirmedLabel: "Poslední potvrzený krok",
  reasonLabel: "Zjištěný důvod",
  deliveryLabel: "Stav spojení",
  recoveredNotice: "Obnovili jsme stav předchozího importu po restartu.",
  uncertaintyWithCount: (unknown, committed) =>
    `Dosud potvrzeno ${committed} zápisů, ale ${unknown} operací zůstává nepotvrzených. Nepředpokládejte vrácení změn a nespouštějte import automaticky znovu.`,
  uncertaintyUnresolved: (committed) =>
    `Dosud potvrzeno ${committed} zápisů, ale konečný výsledek ještě není potvrzený. Před opakováním zkontrolujte stav nebo uložené záznamy.`,
  uncertaintyNoStatus:
    "Server zatím nepotvrdil, zda se změny uložily. Aplikace import automaticky neopakuje, aby nevznikly duplicity.",
  preAdmissionSafe:
    "V pracovním prostoru se nic neuložilo. Před dalším spuštěním zkontrolujte uvedený důvod.",
  preparedNotStarted:
    "Import byl připraven, ale zápis ještě nezačal. Můžete znovu zkontrolovat stav nebo se vrátit na náhled.",
  forbiddenAction:
    "Tento účet nemá oprávnění zobrazit stav importu v tomto pracovním prostoru. Požádejte vlastníka nebo správce o kontrolu.",
  noExportUploadNotice: "Původní exportní soubor nikdy neposílejte podpoře.",
  startCorrection: "Importovat opravené soubory",
  correctionNotice: "Tento import bude navázán jako oprava předchozího pokusu o import.",
  backToPreview: "Zpět na náhled",
  nextSaved: "Další uložený import",
  dismiss: "Začít nový import",
  counts: {
    selected: "Vybráno",
    committed: "Potvrzené zápisy",
    created: "Nové záznamy",
    fulfilled: "Dokončeno",
    skipped: "Přeskočeno",
    blocked: "Zablokováno",
    stopped: "Zastaveno",
    pending: "Zbývá",
    inProgress: "Zpracovává se",
    unknown: "Nepotvrzeno",
    replayed: "Již importováno",
    matched: "Spárováno",
  },
};

const pl: ImportOutcomeCopy = {
  ...en,
  counts: {
    selected: "Wybrano",
    committed: "Potwierdzone zapisy",
    created: "Nowe rekordy",
    fulfilled: "Zrealizowano",
    skipped: "Pominięto",
    blocked: "Zablokowano",
    stopped: "Zatrzymano",
    pending: "Pozostało",
    inProgress: "W toku",
    unknown: "Niepotwierdzone",
    replayed: "Już zaimportowano",
    matched: "Dopasowano istniejące",
  },
  states: {
    prepared: "Przygotowano",
    running: "W toku",
    completed: "Zakończono",
    stopped: "Zatrzymano",
    unresolved: "Niepotwierdzone",
  },
  headlines: {
    prepared: "Import przygotowany, nie rozpoczęto",
    running: "Import nadal trwa",
    completed: "Import zakończony",
    stopped: "Import zatrzymany",
    unresolved: "Wynik importu nie został potwierdzony",
    unconfirmed: "Nie udało się potwierdzić wyniku importu",
    not_started: "Import nie rozpoczął się",
  },
  actions: {
    wait: "Poczekaj na zakończenie na serwerze i sprawdź status ponownie. Nie uruchamiaj kolejnego importu.",
    review: "Sprawdź zapisane rekordy i zgłoszone pozycje przed kolejnymi zmianami.",
    reconcile:
      "Sprawdź, co zostało już zapisane w przestrzeni roboczej, i ponownie sprawdź status przed kolejnym importem, aby uniknąć duplikatów.",
    support:
      "Skontaktuj się z pomocą techniczną i podaj poniższy kod. Nie przesyłaj pliku eksportu — sam kod wystarczy.",
    done: "Wszystkie wybrane pozycje zostały przetworzone.",
  },
  delivery: {
    response_received: "Serwer zwrócił odpowiedź z błędem.",
    response_undecodable:
      "Serwer odpowiedział, ale aplikacja nie mogła odczytać odpowiedzi. Część zmian mogła zostać zapisana.",
    transport_failure:
      "Połączenie zostało przerwane przed odebraniem odpowiedzi. Rozłączenie nie anuluje pracy na serwerze.",
    local_cancellation:
      "Żądanie zostało przerwane na tym urządzeniu. Przerwanie nie anuluje pracy, która dotarła już na serwer.",
  },
  lookupErrors: {
    forbidden: "Status importu nie jest już dostępny lub brakuje uprawnień do jego odczytu.",
    unavailable: "Nie można teraz pobrać statusu importu z serwera. Sprawdź ponownie za chwilę.",
    transport: "Brak połączenia z serwerem podczas sprawdzania statusu. Sprawdź połączenie.",
  },
  checkStatus: "Sprawdź status",
  checkingStatus: "Sprawdzamy status…",
  copyReference: "Kopiuj kod",
  copiedReference: "Skopiowano",
  copyFailed: "Kopiowanie nie powiodło się",
  referenceLabel: "Kod dla wsparcia",
  attemptLabel: "ID próby",
  actionLabel: "Zalecany następny krok",
  operationLabel: "Zatrzymano na kroku",
  lastConfirmedLabel: "Ostatni potwierdzony krok",
  reasonLabel: "Stwierdzona przyczyna",
  deliveryLabel: "Stan połączenia",
  recoveredNotice: "Przywrócono poprzedni import po ponownym uruchomieniu.",
  uncertaintyWithCount: (unknown, committed) =>
    `Potwierdzono ${committed} zapisów, a ${unknown} operacji pozostaje niepotwierdzonych.`,
  uncertaintyUnresolved: (committed) =>
    `Potwierdzono ${committed} zapisów, ale końcowy wynik nie został jeszcze potwierdzony.`,
  uncertaintyNoStatus:
    "Serwer nie potwierdził, czy zmiany zostały zapisane. Aplikacja nie ponawia importu automatycznie.",
  preAdmissionSafe: "Nic nie zostało zapisane. Sprawdź przyczynę przed kolejnym uruchomieniem.",
  preparedNotStarted:
    "Import został przygotowany, ale zapis jeszcze się nie rozpoczął. Sprawdź status lub wróć do podglądu.",
  forbiddenAction:
    "To konto nie może wyświetlić statusu importu w tej przestrzeni roboczej. Poproś właściciela lub administratora o sprawdzenie.",
  noExportUploadNotice: "Nigdy nie wysyłaj pliku eksportu do pomocy technicznej.",
  startCorrection: "Importuj poprawione pliki",
  correctionNotice: "To przesłanie zostanie powiązane jako poprawka poprzedniej próby importu.",
  backToPreview: "Wróć do podglądu",
  nextSaved: "Następny zapisany import",
  dismiss: "Rozpocznij nowy import",
};

const sk: ImportOutcomeCopy = {
  ...cs,
  counts: {
    selected: "Vybrané",
    committed: "Potvrdené zápisy",
    created: "Nové záznamy",
    fulfilled: "Dokončené",
    skipped: "Preskočené",
    blocked: "Zablokované",
    stopped: "Zastavené",
    pending: "Zostáva",
    inProgress: "Spracúva sa",
    unknown: "Nepotvrdené",
    replayed: "Už importované",
    matched: "Spárované",
  },
  states: {
    prepared: "Pripravené",
    running: "Prebieha",
    completed: "Dokončené",
    stopped: "Zastavené",
    unresolved: "Nepotvrdené",
  },
  headlines: {
    prepared: "Import pripravený, ale nezačal",
    running: "Import stále prebieha",
    completed: "Import dokončený",
    stopped: "Import zastavený",
    unresolved: "Výsledok importu nie je potvrdený",
    unconfirmed: "Výsledok importu sa nepodarilo potvrdiť",
    not_started: "Import nezačal",
  },
  actions: {
    wait: "Počkajte na dokončenie na serveri a znova skontrolujte stav. Zatiaľ nespúšťajte ďalší import.",
    review: "Pred ďalšími krokmi skontrolujte uložené záznamy a nahlásené položky.",
    reconcile:
      "Pred ďalším importom overte, čo sa v pracovnom priestore už uložilo, a znova skontrolujte stav, aby nevznikli duplicity.",
    support:
      "Kontaktujte podporu a uveďte nižšie uvedený kód. Neposielajte ani nenahrávajte svoj exportný súbor — kód stačí.",
    done: "Všetky vybrané položky sú hotové.",
  },
  delivery: {
    response_received: "Server vrátil chybovú odpoveď.",
    response_undecodable:
      "Server odpovedal, ale aplikácia nedokázala odpoveď prečítať. Skoršie zmeny už môžu byť uložené.",
    transport_failure:
      "Spojenie sa prerušilo pred doručením odpovede. Odpojenie nezruší prácu na serveri.",
    local_cancellation:
      "Požiadavka bola prerušená na tomto zariadení. Prerušenie nezruší prácu, ktorá už dorazila na server.",
  },
  lookupErrors: {
    forbidden: "Stav importu už nie je dostupný alebo k nemu nemáte oprávnenie.",
    unavailable: "Aktuálny stav importu sa teraz nepodarilo načítať. Skúste to za chvíľu znova.",
    transport: "Nepodarilo sa spojiť so serverom. Skontrolujte pripojenie a overte stav znova.",
  },
  checkStatus: "Skontrolovať stav",
  checkingStatus: "Kontrolujeme stav…",
  copyReference: "Skopírovať kód",
  copiedReference: "Skopírované",
  copyFailed: "Kopírovanie zlyhalo",
  referenceLabel: "Kód pre podporu",
  attemptLabel: "ID pokusu",
  actionLabel: "Odporúčaný ďalší krok",
  operationLabel: "Zastavené v kroku",
  lastConfirmedLabel: "Posledný potvrdený krok",
  reasonLabel: "Zistený dôvod",
  deliveryLabel: "Stav spojenia",
  recoveredNotice: "Obnovili sme stav predchádzajúceho importu po reštarte.",
  uncertaintyWithCount: (unknown, committed) =>
    `Zatiaľ potvrdených ${committed} zápisov, ale ${unknown} operácií zostáva nepotvrdených.`,
  uncertaintyUnresolved: (committed) =>
    `Zatiaľ potvrdených ${committed} zápisov, ale konečný výsledok ešte nie je potvrdený.`,
  uncertaintyNoStatus:
    "Server zatiaľ nepotvrdil, či sa zmeny uložili. Aplikácia import automaticky neopakuje.",
  preAdmissionSafe:
    "V pracovnom priestore sa nič neuložilo. Pred ďalším spustením skontrolujte uvedený dôvod.",
  preparedNotStarted:
    "Import bol pripravený, ale zápis ešte nezačal. Môžete znova skontrolovať stav alebo sa vrátiť na náhľad.",
  forbiddenAction:
    "Tento účet nemá oprávnenie zobraziť stav importu v tomto pracovnom priestore. Požiadajte vlastníka alebo správcu o kontrolu.",
  noExportUploadNotice: "Pôvodný exportný súbor nikdy neposielajte podpore.",
  startCorrection: "Importovať opravené súbory",
  correctionNotice: "Tento import bude prepojený ako oprava predchádzajúceho pokusu o import.",
  backToPreview: "Späť na náhľad",
  nextSaved: "Ďalší uložený import",
  dismiss: "Začať nový import",
};

const uk: ImportOutcomeCopy = {
  ...en,
  counts: {
    selected: "Вибрано",
    committed: "Підтверджені операції запису",
    created: "Нові записи",
    fulfilled: "Виконано",
    skipped: "Пропущено",
    blocked: "Заблоковано",
    stopped: "Зупинено",
    pending: "Залишилося",
    inProgress: "Виконується",
    unknown: "Не підтверджено",
    replayed: "Уже імпортовано",
    matched: "Знайдено наявні",
  },
  states: {
    prepared: "Підготовлено",
    running: "Виконується",
    completed: "Завершено",
    stopped: "Зупинено",
    unresolved: "Не підтверджено",
  },
  headlines: {
    prepared: "Імпорт підготовлено, але ще не розпочато",
    running: "Імпорт усе ще триває",
    completed: "Імпорт завершено",
    stopped: "Імпорт зупинено",
    unresolved: "Результат імпорту не підтверджено",
    unconfirmed: "Не вдалося підтвердити результат імпорту",
    not_started: "Імпорт не розпочався",
  },
  actions: {
    wait: "Зачекайте на завершення на сервері й перевірте статус ще раз. Не запускайте інший імпорт.",
    review: "Перевірте збережені записи та повідомлені позиції перед подальшими діями.",
    reconcile:
      "Перевірте, що вже збережено в робочому просторі, і знову перевірте статус перед повторним імпортом.",
    support:
      "Зверніться до підтримки та передайте наведений нижче код. Не надсилайте файл експорту — коду достатньо.",
    done: "Усі вибрані позиції опрацьовано.",
  },
  delivery: {
    response_received: "Сервер повернув відповідь із помилкою.",
    response_undecodable:
      "Сервер відповів, але застосунок не зміг прочитати відповідь. Частина змін могла зберегтися.",
    transport_failure:
      "З’єднання перервалося до отримання відповіді. Роз’єднання не скасовує роботу на сервері.",
    local_cancellation:
      "Запит перервано на цьому пристрої. Це не скасовує роботу, яка вже дійшла до сервера.",
  },
  lookupErrors: {
    forbidden: "Статус імпорту недоступний або у вас більше немає дозволу на його перегляд.",
    unavailable: "Не вдалося завантажити статус імпорту із сервера. Перевірте статус трохи згодом.",
    transport: "Не вдалося зв’язатися із сервером для перевірки статусу. Перевірте з’єднання.",
  },
  checkStatus: "Перевірити статус",
  checkingStatus: "Перевіряємо статус…",
  copyReference: "Скопіювати код",
  copiedReference: "Скопійовано",
  copyFailed: "Не вдалося скопіювати",
  referenceLabel: "Код для підтримки",
  attemptLabel: "ID спроби",
  actionLabel: "Рекомендований наступний крок",
  operationLabel: "Зупинено на кроці",
  lastConfirmedLabel: "Останній підтверджений крок",
  reasonLabel: "Виявлена причина",
  deliveryLabel: "Стан з’єднання",
  recoveredNotice: "Відновлено попередній імпорт після перезапуску.",
  uncertaintyWithCount: (unknown, committed) =>
    `Підтверджено ${committed} записів, але ${unknown} операцій залишаються непідтвердженими.`,
  uncertaintyUnresolved: (committed) =>
    `Підтверджено ${committed} записів, але кінцевий результат ще не підтверджено.`,
  uncertaintyNoStatus:
    "Сервер не підтвердив, чи збереглися зміни. Застосунок не повторює імпорт автоматично.",
  preAdmissionSafe: "У робочому просторі нічого не збережено. Перевірте причину перед повтором.",
  preparedNotStarted:
    "Імпорт підготовлено, але запис ще не почався. Перевірте статус або поверніться до перегляду.",
  forbiddenAction:
    "Цей обліковий запис не може переглядати статус імпорту для цього робочого простору. Попросіть власника або адміністратора перевірити його.",
  noExportUploadNotice: "Ніколи не надсилайте файл експорту до підтримки.",
  startCorrection: "Імпортувати виправлені файли",
  correctionNotice: "Це подання буде пов’язано як виправлення попередньої спроби імпорту.",
  backToPreview: "Назад до перегляду",
  nextSaved: "Наступний збережений імпорт",
  dismiss: "Почати новий імпорт",
};

const vi: ImportOutcomeCopy = {
  ...en,
  counts: {
    selected: "Đã chọn",
    committed: "Thao tác ghi đã xác nhận",
    created: "Bản ghi mới",
    fulfilled: "Đã hoàn thành",
    skipped: "Đã bỏ qua",
    blocked: "Bị chặn",
    stopped: "Đã dừng",
    pending: "Còn lại",
    inProgress: "Đang xử lý",
    unknown: "Chưa xác nhận",
    replayed: "Đã nhập trước đó",
    matched: "Đã khớp với bản ghi hiện có",
  },
  states: {
    prepared: "Đã chuẩn bị",
    running: "Đang chạy",
    completed: "Đã xong",
    stopped: "Đã dừng",
    unresolved: "Chưa xác nhận",
  },
  headlines: {
    prepared: "Đã chuẩn bị nhập nhưng chưa bắt đầu",
    running: "Đang tiếp tục nhập dữ liệu",
    completed: "Đã nhập xong",
    stopped: "Quá trình nhập đã dừng",
    unresolved: "Kết quả nhập chưa được xác nhận",
    unconfirmed: "Không thể xác nhận kết quả nhập",
    not_started: "Chưa bắt đầu nhập dữ liệu",
  },
  actions: {
    wait: "Hãy đợi máy chủ hoàn tất và kiểm tra lại trạng thái. Đừng chạy thêm lần nhập mới.",
    review: "Hãy kiểm tra các bản ghi đã lưu và các mục được báo cáo trước khi tiếp tục.",
    reconcile:
      "Kiểm tra những gì đã lưu trong không gian làm việc và kiểm tra lại trạng thái trước khi nhập lại để tránh trùng lặp.",
    support:
      "Liên hệ hỗ trợ và cung cấp mã tham chiếu bên dưới. Không gửi tệp xuất của bạn — chỉ cần mã này.",
    done: "Tất cả các mục đã chọn đều đã hoàn tất.",
  },
  delivery: {
    response_received: "Máy chủ trả về phản hồi lỗi.",
    response_undecodable:
      "Máy chủ đã phản hồi nhưng ứng dụng không thể đọc được. Một số thay đổi có thể đã được lưu.",
    transport_failure:
      "Kết nối bị gián đoạn trước khi nhận phản hồi. Ngắt kết nối không hủy tác vụ trên máy chủ.",
    local_cancellation:
      "Yêu cầu đã bị hủy trên thiết bị này. Việc đó không hủy tác vụ đã đến máy chủ.",
  },
  lookupErrors: {
    forbidden: "Trạng thái nhập không còn khả dụng hoặc bạn không còn quyền xem.",
    unavailable: "Không thể tải trạng thái nhập từ máy chủ lúc này. Hãy kiểm tra lại sau giây lát.",
    transport: "Không thể kết nối máy chủ để kiểm tra trạng thái. Hãy kiểm tra mạng và thử lại.",
  },
  checkStatus: "Kiểm tra trạng thái",
  checkingStatus: "Đang kiểm tra trạng thái…",
  copyReference: "Sao chép mã",
  copiedReference: "Đã sao chép",
  copyFailed: "Không sao chép được",
  referenceLabel: "Mã hỗ trợ",
  attemptLabel: "ID lần thử",
  actionLabel: "Bước tiếp theo nên làm",
  operationLabel: "Dừng tại bước",
  lastConfirmedLabel: "Bước xác nhận gần nhất",
  reasonLabel: "Lý do ghi nhận",
  deliveryLabel: "Trạng thái kết nối",
  recoveredNotice: "Đã khôi phục phiên nhập trước đó sau khi mở lại.",
  uncertaintyWithCount: (unknown, committed) =>
    `Đã xác nhận ${committed} lượt ghi, còn ${unknown} thao tác chưa được xác nhận.`,
  uncertaintyUnresolved: (committed) =>
    `Đã xác nhận ${committed} lượt ghi nhưng kết quả cuối cùng chưa được xác nhận.`,
  uncertaintyNoStatus:
    "Máy chủ chưa xác nhận dữ liệu đã được lưu hay chưa. Ứng dụng sẽ không tự động thử lại để tránh trùng lặp.",
  preAdmissionSafe:
    "Chưa có dữ liệu nào được lưu vào không gian làm việc. Hãy xem lý do trên trước khi chạy lại.",
  preparedNotStarted:
    "Phiên nhập đã chuẩn bị nhưng chưa bắt đầu ghi. Bạn có thể kiểm tra lại trạng thái hoặc quay lại bản xem trước.",
  forbiddenAction:
    "Tài khoản này không có quyền xem trạng thái nhập của không gian làm việc này. Hãy nhờ chủ sở hữu hoặc quản trị viên kiểm tra.",
  noExportUploadNotice: "Không bao giờ gửi tệp xuất gốc cho bộ phận hỗ trợ.",
  startCorrection: "Nhập các tệp đã sửa",
  correctionNotice: "Lần gửi này sẽ được liên kết như bản sửa lỗi của lần nhập trước.",
  backToPreview: "Quay lại bản xem trước",
  nextSaved: "Lần nhập đã lưu tiếp theo",
  dismiss: "Bắt đầu nhập mới",
};

export const importOutcomeCopies: Localized<ImportOutcomeCopy> = { cs, en, pl, sk, uk, vi };
