import { type DocPage, p } from "../model";

// Owned by the carddav-webmcp stream; it replaces this stub with the derived guide.
export const carddavDoc: DocPage = {
  id: "carddav",
  path: "/docs/carddav",
  mirror: "/docs/carddav.md",
  navTitle: "CardDAV",
  title: "Kvitbit CardDAV",
  description:
    "Sync workspace contacts read-only into any CardDAV address book app with an API key.",
  blocks: [p("Kvitbit serves workspace contacts over read-only CardDAV.")],
};
