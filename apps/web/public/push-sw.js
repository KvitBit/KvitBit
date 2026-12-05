// Web Push worker for the web app (scope "/"). It only shows pushes and opens the app on click;
// the payload is `{ title, body, data }` from packages/adapters/src/push/shared.ts.
globalThis.addEventListener("push", (event) => {
  const payload = event.data ? event.data.json() : {};
  const title = typeof payload.title === "string" ? payload.title : "Kvitbit";
  event.waitUntil(
    globalThis.registration.showNotification(title, {
      body: typeof payload.body === "string" ? payload.body : "",
      icon: "/assets/brand/web/icon-192.png",
      data: payload.data ?? {},
    }),
  );
});

globalThis.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    globalThis.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find(
        (client) => new URL(client.url).origin === globalThis.location.origin,
      );
      return open ? open.focus() : globalThis.clients.openWindow("/");
    }),
  );
});
