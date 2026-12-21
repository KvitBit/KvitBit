import { expect, type Page } from "@playwright/test";

interface WarmWorkspace {
  workspaceId: string;
  contactId?: string;
  expenseId?: string;
  documentId?: string;
  templateId?: string;
}

// A foreground response can render before sync has saved anything. Read the checkpoint,
// bootstrap pages and requested records together, returning only readiness to Playwright.
export const waitForWarmWorkspace = async (page: Page, expected: WarmWorkspace) => {
  await expect
    .poll(
      () =>
        page.evaluate(async ({ workspaceId, contactId, expenseId, documentId, templateId }) => {
          const prefix = location.pathname.startsWith("/app/") ? "kvitbit-pwa:" : "kvitbit-web:";
          const databases = await indexedDB.databases();
          const name = databases.find(
            (db) => db.name?.startsWith(prefix) && db.name.endsWith(`:${workspaceId}`),
          )?.name;
          if (!name) return false;
          return new Promise<boolean>((resolve, reject) => {
            const open = indexedDB.open(name);
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains("lookups")) {
                db.close();
                resolve(false);
                return;
              }
              const tx = db.transaction(["meta", "records", "lists", "lookups"]);
              const records = tx.objectStore("records");
              const lists = tx.objectStore("lists").index("collection");
              const required = [
                tx.objectStore("meta").count("checkpoint"),
                ...["contacts", "expenses", "documents", "priceListItems"].map((collection) =>
                  lists.count(collection),
                ),
              ];
              if (contactId) required.push(records.count(["contacts", contactId]));
              if (expenseId) required.push(records.count(["expenses", expenseId]));
              if (documentId) required.push(records.count(["documents", documentId]));
              const lookups = tx.objectStore("lookups").get("v1");
              tx.onabort = () => reject(tx.error);
              tx.oncomplete = () => {
                const row:
                  | { stale: boolean; body: { templates?: { body: { id: string }[] } } }
                  | undefined = lookups.result;
                const ready =
                  row?.stale === false &&
                  (!templateId ||
                    row.body.templates?.body.some((item) => item.id === templateId) === true);
                resolve(ready && required.every((request) => request.result > 0));
              };
              db.close();
            };
          });
        }, expected),
      { message: "Workspace bootstrap and editor data committed to IndexedDB", timeout: 30000 },
    )
    .toBe(true);
};
