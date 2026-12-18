import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  currency,
  decimal,
  id,
  instant,
  revision,
  updatedAt,
  workspaceIdColumn,
} from "./columns";
import {
  contactRole,
  documentKind,
  locale,
  paymentMethod,
  reminderPolicyMode,
  vatTreatment,
} from "./enums";
import { addressBooks, numberingSeries, workspaces } from "./workspaces";

/**
 * Contacts with their per-Contact billing overrides, `ContactDefaults` (core-ports.md:600-622).
 * Each `default_*` column is null when the Contact does not override the Workspace default.
 * `reminder_policy_mode` + `reminder_offsets_days` encode `ReminderPolicy`.
 */
export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    roles: contactRole("roles").array().notNull().default(sql`'{customer}'::contact_role[]`),
    name: text("name").notNull(),
    ico: text("ico"),
    dic: text("dic"),
    legalForm: text("legal_form"),
    street: text("street"),
    city: text("city"),
    postalCode: text("postal_code"),
    country: text("country").notNull().default("CZ"),
    billingEmails: text("billing_emails").array().notNull().default(sql`'{}'::text[]`),
    phone: text("phone"),
    note: text("note"),
    registryFetchedAt: instant("registry_fetched_at"),
    defaultCurrency: currency("default_currency"),
    defaultLanguage: locale("default_language"),
    defaultDueDays: integer("default_due_days"),
    defaultPaymentMethod: paymentMethod("default_payment_method"),
    defaultNote: text("default_note"),
    defaultEmailTexts: jsonb("default_email_texts"),
    reminderPolicyMode: reminderPolicyMode("reminder_policy_mode").notNull().default("inherit"),
    reminderOffsetsDays: integer("reminder_offsets_days").array(),
    archivedAt: instant("archived_at"),
    /** BYO anchor link (carddav-design §2); all null on a built-in Contact. */
    bookId: uuid("book_id"),
    remoteUid: text("remote_uid"),
    remoteHref: text("remote_href"),
    remoteEtag: text("remote_etag"),
    particularsAt: instant("particulars_at"),
    remoteMissingAt: instant("remote_missing_at"),
    uidSynthetic: boolean("uid_synthetic").notNull().default(false),
    /** Case- and diacritics-folded search text (name, IČO, DIČ, billing emails). */
    searchText: text("search_text"),
    revision: revision(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("contacts_workspace_id_id_unique").on(t.workspaceId, t.id),
    foreignKey({
      name: "contacts_address_book_fk",
      columns: [t.workspaceId, t.bookId],
      foreignColumns: [addressBooks.workspaceId, addressBooks.id],
    }),
    // One anchor per remote card (core CONTACTS_REMOTE_UID_UNIQUE).
    uniqueIndex("contacts_remote_uid_unique")
      .on(t.workspaceId, t.bookId, t.remoteUid)
      .where(sql`${t.remoteUid} is not null`),
    check(
      "contacts_remote_complete",
      sql`(${t.remoteUid} is null) = (${t.bookId} is null) and (${t.remoteUid} is null) = (${t.remoteHref} is null)`,
    ),
    // IČO is unique per Workspace among active Contacts (core-ports.md:600).
    uniqueIndex("contacts_active_ico_unique")
      .on(t.workspaceId, t.ico)
      .where(sql`${t.archivedAt} is null and ${t.ico} is not null`),
    index("contacts_workspace_name_idx").on(t.workspaceId, t.name),
    index("contacts_workspace_search_text_idx").on(t.workspaceId, t.searchText),
    check(
      "contacts_reminder_offsets_match_mode",
      sql`(${t.reminderPolicyMode} = 'custom') = (${t.reminderOffsetsDays} is not null)`,
    ),
    check("contacts_roles_nonempty", sql`cardinality(${t.roles}) > 0`),
    check("contacts_default_due_days_nonnegative", sql`${t.defaultDueDays} >= 0`),
  ],
);

/**
 * Operational CardDAV sync state and refreshed remote particulars for BYO contact anchors.
 * Kept separate from `contacts` so background refreshes never overwrite revisioned rows.
 */
export const contactSyncState = pgTable(
  "contact_sync_state",
  {
    workspaceId: workspaceIdColumn(),
    contactId: uuid("contact_id").notNull(),
    remoteHref: text("remote_href").notNull(),
    remoteEtag: text("remote_etag"),
    particularsAt: instant("particulars_at"),
    remoteMissingAt: instant("remote_missing_at"),
    cachedName: text("cached_name"),
    cachedStreet: text("cached_street"),
    cachedCity: text("cached_city"),
    cachedPostalCode: text("cached_postal_code"),
    cachedCountry: text("cached_country"),
    cachedPhone: text("cached_phone"),
    cachedNote: text("cached_note"),
    cachedSearchText: text("cached_search_text"),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.contactId] }),
    foreignKey({
      name: "contact_sync_state_contact_fk",
      columns: [t.workspaceId, t.contactId],
      foreignColumns: [contacts.workspaceId, contacts.id],
    }).onDelete("cascade"),
  ],
);

/** `ContactDefaults.preferredSeriesByKind`: a partial map, one row per overridden kind. */
export const contactPreferredSeries = pgTable(
  "contact_preferred_series",
  {
    workspaceId: workspaceIdColumn(),
    contactId: uuid("contact_id").notNull(),
    kind: documentKind("kind").notNull(),
    seriesId: uuid("series_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.kind] }),
    foreignKey({
      name: "contact_preferred_series_contact_fk",
      columns: [t.workspaceId, t.contactId],
      foreignColumns: [contacts.workspaceId, contacts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "contact_preferred_series_series_fk",
      columns: [t.workspaceId, t.seriesId],
      foreignColumns: [numberingSeries.workspaceId, numberingSeries.id],
    }),
  ],
);

/** Price List Items; values are copied onto Document lines at draft time (core-ports.md §4.3). */
export const priceListItems = pgTable(
  "price_list_items",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    unit: text("unit"),
    unitPrice: decimal("unit_price").notNull(),
    currency: currency("currency").notNull(),
    vat: vatTreatment("vat"),
    archivedAt: instant("archived_at"),
    /** Case- and diacritics-folded search text (name, description). */
    searchText: text("search_text"),
    revision: revision(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("price_list_items_workspace_id_id_unique").on(t.workspaceId, t.id),
    index("price_list_items_workspace_search_text_idx").on(t.workspaceId, t.searchText),
  ],
);
