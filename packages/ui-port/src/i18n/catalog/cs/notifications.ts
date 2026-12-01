import type { CsSection } from "../../types";
import type { notifications as en } from "../en/notifications";

export const notifications = {
  "notifications.bell": "Oznámení",
  "notifications.bellUnread": {
    one: "{count} nepřečtené oznámení",
    few: "{count} nepřečtená oznámení",
    many: "{count} nepřečteného oznámení",
    other: "{count} nepřečtených oznámení",
  },
  "notifications.title": "Oznámení",
  "notifications.tab.unread": "Nepřečtená",
  "notifications.tab.all": "Vše",
  "notifications.markAllRead": "Označit vše jako přečtené",
  "notifications.markRead": "Označit jako přečtené",
  "notifications.empty.unread": "Vše máte přečtené.",
  "notifications.empty.all": "Zatím žádná oznámení.",
  "notifications.loadMore": "Načíst další",
  "notifications.loadFailed": "Oznámení se nepodařilo načíst.",
  "notifications.unknownWorkspace": "Jiný pracovní prostor",

  "notifications.topic.document.delivery_failed.title": "Odeslání e-mailu selhalo",
  "notifications.topic.document.delivery_failed.body": "Doklad {number} se nepodařilo doručit.",
  "notifications.topic.document.delivery_failed.bodyReason":
    "Doklad {number} se nepodařilo doručit: {reason}",
  "notifications.topic.recurring.failed.title": "Opakovaná faktura selhala",
  "notifications.topic.recurring.failed.body": "Běh k {occurrence} nevystavil fakturu.",
  "notifications.topic.recurring.failed.bodyReason":
    "Běh k {occurrence} nevystavil fakturu: {reason}",
  "notifications.topic.export.failed.title": "Export selhal",
  "notifications.topic.export.failed.body": "Export se nepodařilo dokončit. Zkuste to znovu.",
  "notifications.topic.member.joined.title": "Nový člen týmu",
  "notifications.topic.member.joined.body":
    "Do pracovního prostoru se připojil člen s rolí {role}.",
  "notifications.topic.workspace.api_key_created.title": "Vytvořen API klíč",
  "notifications.topic.workspace.api_key_created.body": "Byl vytvořen nový API klíč „{name}“.",
  "notifications.topic.carddav.server_unstable.title": "Adresář je nedostupný",
  "notifications.topic.carddav.server_unstable.body":
    "Adresář {name} neodpověděl při {count} kontrolách po sobě.",
  "notifications.topic.carddav.server_damaged.title": "Adresář je mimo provoz",
  "notifications.topic.carddav.server_damaged.body": {
    one: "Adresář {name} přestal fungovat. Pozastavena byla {count} opakovaná faktura.",
    few: "Adresář {name} přestal fungovat. Pozastaveny byly {count} opakované faktury.",
    many: "Adresář {name} přestal fungovat. Pozastaveno bylo {count} opakované faktury.",
    other: "Adresář {name} přestal fungovat. Pozastaveno bylo {count} opakovaných faktur.",
  },
  "notifications.topic.unknown.title": "Oznámení",
  "notifications.topic.unknown.body": "Pro zobrazení podrobností aktualizujte aplikaci.",

  "notifications.systemNotice.dismiss": "Zavřít",
  "notifications.systemNotice.label": "Provozní oznámení",

  "account.notifications.title": "Oznámení",
  "account.notifications.intro":
    "Vyberte, jak vás Kvitbit informuje o událostech ve vašich pracovních prostorech.",
  "account.notifications.channel.email": "E-mail",
  "account.notifications.channel.in_app": "V aplikaci",
  "account.notifications.mandatory": "Vždy zapnuto",
  "account.notifications.saved": "Nastavení oznámení uloženo.",
  "account.notifications.topic.document.delivery_failed": "Neúspěšné odeslání dokladů",
  "account.notifications.topic.recurring.failed": "Neúspěšné opakované faktury",
  "account.notifications.topic.export.failed": "Neúspěšné exporty",
  "account.notifications.topic.member.joined": "Noví členové týmu",
  "account.notifications.topic.workspace.api_key_created": "Nové API klíče",
  "account.notifications.topic.carddav.server_unstable": "Nedostupné adresáře",
  "account.notifications.topic.carddav.server_damaged": "Adresáře mimo provoz",
} as const satisfies CsSection<typeof en>;
