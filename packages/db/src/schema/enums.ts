import * as Domain from "@kvitbit/domain/contract";
import { pgEnum } from "drizzle-orm/pg-core";

/**
 * Postgres enum definitions. Domain-backed tuples derive directly from `@kvitbit/domain/contract`;
 * DB-owned tuples carry their spec citations (`docs/design/<file>:<line>`).
 */
// Tuple order is Postgres enum order (append only; reordering/removing causes drizzle-kit to drop & recreate the type).

export const roleValues = Domain.Role.literals;
export const invitationRoleValues = Domain.InvitationRole.literals;
export const invitationStatusValues = Domain.InvitationStatus.literals;
export const taxRegimeValues = Domain.TaxRegime.literals;
export const localeValues = Domain.Locale.literals;
export const documentKindValues = Domain.DocumentKind.literals;
/** core-ports.md:652 `DocumentInput.kind`; also Schedule `issueAs` (core-ports.md:943). */
export const draftableKindValues = ["invoice", "proforma"] as const;
export const documentStatusValues = Domain.DocumentStatus.literals;
export const documentSettlementValues = Domain.DocumentSettlement.literals;
export const paymentMethodValues = Domain.PaymentMethod.literals;
export const vatTreatmentValues = Domain.VatTreatment.literals;
export const documentRelationValues = Domain.DocumentRelation.literals;
/** core-ports.md:697 FX source. */
export const fxSourceValues = ["cnb", "manual"] as const;
export const deliveryPurposeValues = Domain.DeliveryPurpose.literals;
/** core-ports.md:702,763 delivery status (legacy shared enum kept for ADR-0013 expand). */
/** `deferred` is notification-only (quiet hours, ADR-0011); a CHECK keeps it off `deliveries`. */
export const deliveryStatusValues = Domain.NotificationDeliveryStatus.literals;
/** Notification delivery statuses (dedicated PG enum split from legacy `delivery_status`). */
export const notificationDeliveryStatusValues = Domain.NotificationDeliveryStatus.literals;
export const alertSeverityValues = Domain.AlertSeverity.literals;
export const alertEventStatusValues = Domain.AlertEventStatus.literals;
export const personalChannelValues = Domain.PersonalChannel.literals;
export const notificationChannelValues = Domain.NotificationChannel.literals;
export const digestModeValues = Domain.DigestMode.literals;
export const pushPlatformValues = Domain.PushPlatform.literals;
export const pdfTemplateValues = Domain.PdfTemplate.literals;
/** core-ports.md:1085 payment rounding. */
export const paymentRoundingValues = ["none", "whole_unit"] as const;
/** core-ports.md:591,597 Contact role. */
export const contactRoleValues = ["customer", "supplier"] as const;
/** core-ports.md:607-610 `ReminderPolicy.mode`. */
export const reminderPolicyModeValues = ["inherit", "disabled", "custom"] as const;
/** core-ports.md:824-826 `documents.reminders_choice`. */
export const remindersChoiceValues = ["on", "off", "inherit"] as const;
/** core-ports.md:888-890 share event kind. */
export const shareEventKindValues = ["view", "download"] as const;
/** core-ports.md:888-890 share event device. */
export const shareDeviceValues = ["desktop", "mobile", "tablet", "unknown"] as const;
export const expenseStatusValues = Domain.ExpenseStatus.literals;
/** core-ports.md:939-943,1190-1194 `ScheduleRule.every` keys (structural union in the spec). */
export const cadenceUnitValues = ["weeks", "months", "years"] as const;
/** core-ports.md:963-966 recurring run outcome. */
export const recurringOutcomeValues = ["issued", "failed", "skipped_missed"] as const;
/** The send half of an issued run, `RunSend` in packages/core/src/modules/recurring/repo.ts. */
export const recurringSendStateValues = ["none", "pending", "queued", "failed"] as const;
/** core-ports.md:1014-1018 export status. */
export const exportStatusValues = ["running", "ready", "failed"] as const;
export const channelValues = Domain.Channel.literals;
/** core-ports.md:126 `ClientRef.kind`. */
export const clientKindValues = ["api_key", "mcp"] as const;
/** core-ports.md:222-226 System caller job tags. */
export const systemJobValues = [
  "RecurringIssuance",
  "PaymentReminders",
  "DocumentDelivery",
  "DataExport",
  "BankMailFeed",
  "AddressBookHealth",
] as const;
export const entityKindValues = Domain.EntityKind.literals;
export const scopeAreaValues = Domain.SCOPE_AREAS;
/** http-mcp-contracts.md:98 `AccessMode`. */
export const accessModeValues = ["read", "read_write", "custom"] as const;
/** core-ports.md:1266 `BotScope`. */
export const botScopeValues = [
  "sign_up",
  "sign_in",
  "magic_link",
  "password_reset",
  "invitation_accept",
] as const;
export const themePresetIdValues = Domain.ThemePresetId.literals;
export const themeModeValues = Domain.ThemeMode.literals;
export const themeStyleValues = Domain.ThemeStyle.literals;
export const themeContrastValues = Domain.ThemeContrast.literals;

export const role = pgEnum("role", roleValues);
export const invitationRole = pgEnum("invitation_role", invitationRoleValues);
export const invitationStatus = pgEnum("invitation_status", invitationStatusValues);
export const taxRegime = pgEnum("tax_regime", taxRegimeValues);
export const locale = pgEnum("locale", localeValues);
export const documentKind = pgEnum("document_kind", documentKindValues);
export const draftableKind = pgEnum("draftable_kind", draftableKindValues);
export const documentStatus = pgEnum("document_status", documentStatusValues);
export const documentSettlement = pgEnum("document_settlement", documentSettlementValues);
export const paymentMethod = pgEnum("payment_method", paymentMethodValues);
export const vatTreatment = pgEnum("vat_treatment", vatTreatmentValues);
export const documentRelation = pgEnum("document_relation", documentRelationValues);
export const fxSource = pgEnum("fx_source", fxSourceValues);
export const deliveryPurpose = pgEnum("delivery_purpose", deliveryPurposeValues);
export const deliveryStatus = pgEnum("delivery_status", deliveryStatusValues);
export const notificationDeliveryStatus = pgEnum(
  "notification_delivery_status",
  notificationDeliveryStatusValues,
);
export const alertSeverity = pgEnum("alert_severity", alertSeverityValues);
export const alertEventStatus = pgEnum("alert_event_status", alertEventStatusValues);
export const personalChannel = pgEnum("personal_channel", personalChannelValues);
export const notificationChannel = pgEnum("notification_channel", notificationChannelValues);
export const digestMode = pgEnum("digest_mode", digestModeValues);
export const pushPlatform = pgEnum("push_platform", pushPlatformValues);
export const pdfTemplate = pgEnum("pdf_template", pdfTemplateValues);
export const paymentRounding = pgEnum("payment_rounding", paymentRoundingValues);
export const contactRole = pgEnum("contact_role", contactRoleValues);
export const reminderPolicyMode = pgEnum("reminder_policy_mode", reminderPolicyModeValues);
export const remindersChoice = pgEnum("reminders_choice", remindersChoiceValues);
export const shareEventKind = pgEnum("share_event_kind", shareEventKindValues);
export const shareDevice = pgEnum("share_device", shareDeviceValues);
export const expenseStatus = pgEnum("expense_status", expenseStatusValues);
export const cadenceUnit = pgEnum("cadence_unit", cadenceUnitValues);
export const recurringOutcome = pgEnum("recurring_outcome", recurringOutcomeValues);
export const recurringSendState = pgEnum("recurring_send_state", recurringSendStateValues);
export const exportStatus = pgEnum("export_status", exportStatusValues);
export const channel = pgEnum("channel", channelValues);
export const clientKind = pgEnum("client_kind", clientKindValues);
export const systemJob = pgEnum("system_job", systemJobValues);
export const entityKind = pgEnum("entity_kind", entityKindValues);
export const accessMode = pgEnum("access_mode", accessModeValues);
export const botScope = pgEnum("bot_scope", botScopeValues);
export const themeMode = pgEnum("theme_mode", themeModeValues);
export const themeStyle = pgEnum("theme_style", themeStyleValues);
export const themeContrast = pgEnum("theme_contrast", themeContrastValues);
/** carddav-design §1: which store a Workspace's contacts live in. */
export const contactsBackendValues = ["builtin", "byo"] as const;
/** carddav-design §8 `AddressBookKind`. */
export const addressBookKindValues = ["carddav", "vcf_url"] as const;
/** carddav-design §5 `AddressBookHealth`. */
export const addressBookHealthValues = ["healthy", "unstable", "damaged"] as const;
export const contactsBackend = pgEnum("contacts_backend", contactsBackendValues);
export const addressBookKind = pgEnum("address_book_kind", addressBookKindValues);
export const addressBookHealth = pgEnum("address_book_health", addressBookHealthValues);

export const bankProviderValues = Domain.BankProvider.literals;
export const bankMovementDirectionValues = Domain.BankMovementDirection.literals;
export const bankMovementStatusValues = Domain.BankMovementStatus.literals;
export const bankMovementReviewReasonValues = Domain.BankMovementReviewReason.literals;
export const bankMailInboundOutcomeValues = Domain.BankMailInboundOutcome.literals;
export const bankProvider = pgEnum("bank_provider", bankProviderValues);
export const bankMovementDirection = pgEnum("bank_movement_direction", bankMovementDirectionValues);
export const bankMovementStatus = pgEnum("bank_movement_status", bankMovementStatusValues);
export const bankMovementReviewReason = pgEnum(
  "bank_movement_review_reason",
  bankMovementReviewReasonValues,
);
export const bankMailInboundOutcome = pgEnum(
  "bank_mail_inbound_outcome",
  bankMailInboundOutcomeValues,
);
