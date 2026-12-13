import { expect, type Page } from "@playwright/test";

// A foreground response can precede the sync checkpoint. Wait for the committed
// record without copying session cookies or unrelated storage into the test.
export const waitForCachedContact = async (page: Page, id: string) => {
  await expect
    .poll(
      () =>
        page.evaluate(async (contactId) => {
          const databases = await indexedDB.databases();
          const prefix = location.pathname.startsWith("/app/") ? "kvitbit-pwa:" : "kvitbit-web:";
          const matches = await Promise.all(
            databases.map(({ name }) => {
              if (!name?.startsWith(prefix)) return false;
              return new Promise<boolean>((resolve, reject) => {
                const open = indexedDB.open(name);
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                  const db = open.result;
                  const count = db
                    .transaction("records")
                    .objectStore("records")
                    .count(["contacts", contactId]);
                  count.onsuccess = () => resolve(count.result === 1);
                  count.onerror = () => reject(count.error);
                  db.close();
                };
              });
            }),
          );
          return matches.includes(true);
        }, id),
      { message: "Workspace bootstrap committed the contact" },
    )
    .toBe(true);
};
