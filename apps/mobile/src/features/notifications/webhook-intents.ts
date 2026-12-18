/** Webhook intents that need the overlay or the clipboard (ADR-0011, ADR-0016). */
import type { PersonalWebhookRow, WebhookRow } from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import type { I18n } from "../../i18n/i18n-provider";
import type { Overlay } from "../../ui";
import { copyToClipboard } from "../settings/platform-helpers";

type WebhookId = WebhookRow["id"];
type PersonalWebhookId = PersonalWebhookRow["id"];
type Translate = I18n["t"];

/** Asks before deleting a workspace webhook; removes only on confirmation. */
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

/** Asks before deleting a personal webhook; removes only on confirmation. */
export const confirmPersonalWebhookDelete = Effect.fn("PersonalWebhooks.confirmDelete")(
  function* (input: {
    readonly overlay: Overlay;
    readonly t: Translate;
    readonly row: PersonalWebhookRow;
    readonly remove: (id: PersonalWebhookId) => void;
  }) {
    const { overlay, t, row } = input;
    const confirmed = yield* Effect.promise(() =>
      overlay.confirm({
        title: t("workspace.webhooks.delete"),
        body: t("account.webhooks.deleteConfirm", { name: row.name }),
        confirmLabel: t("workspace.webhooks.delete"),
        cancelLabel: t("workspace.webhooks.cancel"),
        destructive: true,
      }),
    );
    if (confirmed) input.remove(row.id);
    return confirmed;
  },
);

/** Asks before expiring a previous signing secret early; expires only on confirmation. */
export const confirmExpirePreviousSecret = Effect.fn("Webhooks.confirmExpirePrevious")(function* <
  Id extends string,
>(input: {
  readonly overlay: Overlay;
  readonly t: Translate;
  readonly row: { readonly id: Id; readonly name: string };
  readonly expire: (id: Id) => void;
}) {
  const { overlay, t, row } = input;
  const confirmed = yield* Effect.promise(() =>
    overlay.confirm({
      title: t("workspace.webhooks.rotation.expirePrevious"),
      body: t("workspace.webhooks.rotation.expireConfirm", { name: row.name }),
      confirmLabel: t("workspace.webhooks.rotation.expirePrevious"),
      cancelLabel: t("workspace.webhooks.cancel"),
      destructive: true,
    }),
  );
  if (confirmed) input.expire(row.id);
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
