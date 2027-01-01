import type { Api } from "@kvitbit/api-contract";
import * as Record from "effect/Record";

type Groups = typeof Api.groups;
type Operation = {
  [G in keyof Groups]: `${G}.${keyof Groups[G]["endpoints"] & string}`;
}[keyof Groups];

// Successful operations shared by web, mobile and programmatic clients. Keep
// result-dependent events in their handlers. Never derive names from URLs.
export const productActions = {
  "cliAuth.revoke": "cli_api_key_revoked",
  "me.updatePreferences": "account_preferences_updated",
  "registry.lookupCompany": "company_looked_up",
  "notifications.markRead": "notification_marked_read",
  "notifications.markAllRead": "notifications_marked_read",
  "notifications.updatePreferences": "notification_preferences_updated",
  "notifications.registerPushDevice": "push_device_registered",
  "notifications.revokePushDevice": "push_device_revoked",
  "notifications.testPushDevice": "push_test_requested",
  "notifications.createPersonalWebhook": "personal_webhook_created",
  "notifications.updatePersonalWebhook": "personal_webhook_updated",
  "notifications.deletePersonalWebhook": "personal_webhook_deleted",
  "notifications.testPersonalWebhook": "personal_webhook_test_requested",
  "notifications.rotatePersonalWebhookSecret": "personal_webhook_secret_rotated",
  "notifications.expirePersonalWebhookPreviousSecret": "personal_webhook_previous_secret_expired",
  "notifications.redeliverPersonalWebhookDelivery": "personal_webhook_redelivered",
  "workspaceNotifications.updatePreferences": "workspace_notifications_updated",
  "workspaceWebhooks.createWebhook": "webhook_created",
  "workspaceWebhooks.updateWebhook": "webhook_updated",
  "workspaceWebhooks.deleteWebhook": "webhook_deleted",
  "workspaceWebhooks.testWebhook": "webhook_test_requested",
  "workspaceWebhooks.rotateWebhookSecret": "webhook_secret_rotated",
  "workspaceWebhooks.expireWebhookPreviousSecret": "webhook_previous_secret_expired",
  "workspaceWebhooks.redeliverWebhookDelivery": "webhook_redelivered",
  "workspace.updateIssuingEntity": "issuing_entity_updated",
  "workspace.updateSettings": "workspace_settings_updated",
  "workspace.createBankAccount": "bank_account_created",
  "workspace.updateBankAccount": "bank_account_updated",
  "workspace.removeBankAccount": "bank_account_removed",
  "workspace.createSeries": "numbering_series_created",
  "workspace.updateSeries": "numbering_series_updated",
  "workspace.close": "workspace_closed",
  "team.setRole": "member_role_changed",
  "team.removeMember": "member_removed",
  "team.leave": "workspace_left",
  "team.revokeInvitation": "team_invitation_revoked",
  "team.resendInvitation": "team_invitation_resent",
  "team.transferOwnership": "workspace_ownership_transferred",
  "branding.updateBranding": "branding_updated",
  "branding.putImage": "branding_image_uploaded",
  "branding.removeImage": "branding_image_removed",
  "connectedApps.revokeConnectedApp": "connected_app_revoked",
  "contacts.fromIco": "contact_saved_from_registry",
  "contacts.archive": "contact_archived",
  "priceList.create": "price_list_item_created",
  "priceList.update": "price_list_item_updated",
  "priceList.archive": "price_list_item_archived",
  "documents.discardDraft": "document_draft_discarded",
  "documents.lock": "document_locked",
  "documents.unlock": "document_unlocked",
  "documents.cancel": "document_cancelled",
  "documents.correct": "credit_note_issued",
  "documents.issueFinalInvoice": "final_invoice_issued",
  "documents.pdf": "document_pdf_requested",
  "documents.history": "document_history_requested",
  "shareLinks.revoke": "share_link_revoked",
  "payments.record": "payment_recorded",
  "payments.remove": "payment_removed",
  "bankMovements.updateFeed": "bank_mail_feed_updated",
  "bankMovements.rotateFeed": "bank_mail_feed_rotated",
  "bankMovements.allocate": "bank_movement_allocated",
  "bankMovements.ignore": "bank_movement_ignored",
  "bankMovements.ignoreRemainder": "bank_movement_remainder_ignored",
  "bankMovements.reopen": "bank_movement_reopened",
  "expenses.record": "expense_recorded",
  "expenses.edit": "expense_updated",
  "expenses.remove": "expense_removed",
  "expenses.attachment": "expense_attachment_requested",
  "expenses.detach": "expense_attachment_removed",
  "templates.create": "template_created",
  "templates.update": "template_updated",
  "templates.archive": "template_archived",
  "templates.setSchedule": "recurring_schedule_saved",
  "templates.removeSchedule": "recurring_schedule_removed",
  "templates.resume": "recurring_schedule_resumed",
  "templates.use": "template_used",
  "reports.run": "report_generated",
  "reports.startExport": "workspace_export_requested",
  "reports.exportFile": "workspace_export_downloaded",
  "imports.inspect": "import_inspected",
  "imports.execute": "import_processed",
  "imports.startSession": "import_session_started",
  "imports.resolveSession": "import_issues_resolved",
  "imports.replaceSessionFile": "import_file_replaced",
  "imports.abandonSession": "import_session_abandoned",
  "addressBooks.create": "address_book_created",
  "addressBooks.update": "address_book_updated",
  "addressBooks.remove": "address_book_removed",
  "addressBooks.setBackend": "address_book_backend_set",
  "addressBooks.adopt": "address_book_contact_adopted",
  "addressBooks.refresh": "address_book_contact_refreshed",
  "taxProfile.save": "tax_profile_saved",
} as const satisfies Partial<Record<Operation, string>>;

export const authActions = {
  "/sign-in/email": "signed_in_with_password",
  "/magic-link/verify": "signed_in_with_magic_link",
  "/passkey/verify-authentication": "signed_in_with_passkey",
  "/callback/:id": "signed_in_with_oauth",
  "/callback/google": "signed_in_with_oauth",
  "/oauth2/callback/:providerId": "signed_in_with_oauth",
} as const;

export const accountActions = {
  "/update-user": "account_updated",
  "/change-email": "email_change_requested",
  "/passkey/delete-passkey": "passkey_removed",
  "/passkey/update-passkey": "passkey_updated",
  "/unlink-account": "sign_in_account_unlinked",
  "/revoke-session": "session_revoked",
  "/revoke-sessions": "sessions_revoked",
  "/revoke-other-sessions": "other_sessions_revoked",
} as const;

const handledActions = [
  "oauth_consent_approved",
  "oauth_consent_denied",
  "email_verified",
  "signed_out",
  "password_changed",
  "password_reset",
  "passkey_added",
  "issued_document_updated",
  "document_send_requested",
  "reminder_send_requested",
] as const;

export type ProductAction =
  | (typeof productActions)[keyof typeof productActions]
  | (typeof authActions)[keyof typeof authActions]
  | (typeof accountActions)[keyof typeof accountActions]
  | (typeof handledActions)[number];

const allowed = new Set<string>([
  ...Record.values(productActions),
  ...Record.values(authActions),
  ...Record.values(accountActions),
  ...handledActions,
]);
export const isProductAction = (name: string) => allowed.has(name);
