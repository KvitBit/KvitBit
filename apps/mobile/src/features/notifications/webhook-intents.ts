/** Webhook intents that need the overlay or the clipboard (ADR-0011). */
import type { WebhookRow } from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import type { I18n } from "../../i18n/i18n-provider";
import type { Overlay } from "../../ui";
import { copyToClipboard } from "../settings/platform-helpers";

type WebhookId = WebhookRow["id"];
type Translate = I18n["t"];

/** Asks before deleting; removes only on confirmation. */
export const confirmWebhookDelete = Effect.fn("Webhooks.confirmDelete")(function* (input: {
  readonly overlay: Overlay;
  readonly t: Translate;
  readonly row: WebhookRow;
  readonly remove: (id: WebhookId) => void;
}) {
  const { overlay, t, row } = input;
  const confirmed = yield* Effect.promise(() =>
    overlay.confirm({
      title: t("workspace.webhooks.delete"),
      body: t("workspace.webhooks.deleteConfirm", { name: row.name }),
      confirmLabel: t("workspace.webhooks.delete"),
      cancelLabel: t("workspace.webhooks.cancel"),
      destructive: true,
    }),
  );
  if (confirmed) input.remove(row.id);
  return confirmed;
});

/** Copies the one-time secret and confirms with a toast when the clipboard took it. */
export const copyWebhookSecret = Effect.fn("Webhooks.copySecret")(function* (input: {
  readonly overlay: Overlay;
  readonly t: Translate;
  readonly secret: string;
}) {
  const copied = yield* copyToClipboard(input.secret);
  if (copied) input.overlay.toast(input.t("workspace.webhooks.secret.copied"));
  return copied;
});
