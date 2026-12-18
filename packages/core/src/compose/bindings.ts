/**
 * One-line adapters that bind each module's narrow seam port to the module that owns the data
 * (core-ports 10). Each is a `Layer` from the owning module's service or repository; none
 * authorizes (the calling method has), and each runs inside the caller's transaction.
 * Board agreements are cited per binding (channel kvitbit).
 */

import type { ContactView, NumberingSeriesId, WorkspaceId } from "@kvitbit/domain/contract";
import { type Caller, Contacts, ExpenseSupplierCountry, NotFound } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { ContactSeriesLookup, ContactSnapshots } from "../modules/contacts";
import { ContactViewSchema } from "../modules/contacts/model";
import {
  DeliveriesRepo,
  DocumentContacts,
  DocumentIssuers,
  DocumentPriceList,
  DocumentsRepo,
} from "../modules/documents";
import { ExpenseSuppliers, ExpensePayables as ExpensesPayables } from "../modules/expenses";
import { NumberingSeries, NumberingSeriesRepo } from "../modules/numbering";
import { ExpensePayables, PaymentSettings } from "../modules/payments";
import { PriceListItems } from "../modules/pricelist";
import { DeliveryStatusLookup, RecurringDocumentLink } from "../modules/recurring";
import { IssuerSnapshots, WorkspaceSeries, WorkspaceSnapshots } from "../modules/workspaces";
import { today } from "../modules/workspaces/rules";

/** Workspaces' series operations are the numbering module's (#335). */
export const WorkspaceSeriesLive: Layer.Layer<WorkspaceSeries, never, NumberingSeries> =
  NumberingSeries.pipe(Effect.service, Layer.effect(WorkspaceSeries));

/** Kind of each existing series of the Workspace, from the numbering repository (#389). */
export const ContactSeriesLookupLive: Layer.Layer<ContactSeriesLookup, never, NumberingSeriesRepo> =
  NumberingSeriesRepo.pipe(
    Effect.service,
    Effect.map((repo) => ({
      kindsOf: (workspaceId: WorkspaceId, ids: ReadonlyArray<NumberingSeriesId>) =>
        Effect.map(repo.list(workspaceId), (rows) => {
          const wanted = new Set<string>(ids);
          return new Map(
            EffectArray.map(
              EffectArray.filter(rows, (r) => wanted.has(r.id)),
              (r) => [r.id, r.kind] as const,
            ),
          );
        }),
    })),
    Layer.effect(ContactSeriesLookup),
  );

/** Documents read Contacts, Price List items and the Issuing Entity through identity's read ports (#402, #407, #418). */
export const DocumentContactsLive: Layer.Layer<DocumentContacts, never, ContactSnapshots> =
  ContactSnapshots.pipe(Effect.service, Layer.effect(DocumentContacts));

export const DocumentPriceListLive: Layer.Layer<DocumentPriceList, never, PriceListItems> =
  PriceListItems.pipe(Effect.service, Layer.effect(DocumentPriceList));

export const DocumentIssuersLive: Layer.Layer<DocumentIssuers, never, IssuerSnapshots> =
  IssuerSnapshots.pipe(Effect.service, Layer.effect(DocumentIssuers));

/** Payments' view of an Expense payable is the expenses module's (#395, #579). */
export const PaymentExpensePayablesLive: Layer.Layer<ExpensePayables, never, ExpensesPayables> =
  ExpensesPayables.pipe(Effect.service, Layer.effect(ExpensePayables));

/**
 * The Workspace setting `autoSendPaymentTaxDocument` (#581) from `WorkspaceSnapshots`, as of
 * today (Prague). Only the current Member or System caller's Workspace is visible (R2).
 */
export const PaymentSettingsLive: Layer.Layer<PaymentSettings, never, WorkspaceSnapshots> =
  WorkspaceSnapshots.pipe(
    Effect.service,
    Effect.map((snapshots) => ({
      autoSendPaymentTaxDocument: Effect.fn("autoSendPaymentTaxDocument")(function* (
        caller: Caller,
        workspaceId: WorkspaceId,
      ) {
        const own =
          (caller._tag === "Member" || caller._tag === "System") &&
          caller.workspaceId === workspaceId;
        if (!own) return yield* NotFound.make({ entity: "Workspace", id: workspaceId });
        const today_1 = yield* today;
        const snapshot = yield* snapshots.get(workspaceId, today_1);
        return snapshot.paymentTaxDocumentAutoSend;
      }),
    })),
    Layer.effect(PaymentSettings),
  );

/**
 * Expenses link a supplier through the domain `Contacts` tag as the current caller, so the
 * Contacts policy applies (`contact.read` for an id, `contact.write` for an IČO).
 */
export const ExpenseSuppliersLive: Layer.Layer<ExpenseSuppliers, never, Contacts> = Contacts.pipe(
  Effect.service,
  Effect.map((contacts): typeof ExpenseSuppliers.Service => {
    // The domain ContactView is a placeholder schema; the contacts module returns ContactViewData.
    const isSupplierCountry = Schema.is(ExpenseSupplierCountry);
    const snapshotCountry = (country: string): string | null => {
      const upper = EffectString.toUpperCase(EffectString.trim(country));
      return isSupplierCountry(upper) ? upper : null;
    };
    const supplier = ({ id, name, ico, dic, address }: typeof ContactViewSchema.Type) => ({
      contactId: id,
      name,
      ico,
      dic,
      country: snapshotCountry(address.country),
    });
    const decodeSupplier = (view: ContactView) =>
      Schema.decodeUnknownEffect(ContactViewSchema)(view).pipe(Effect.orDie, Effect.map(supplier));
    return {
      contact: (caller, id) => contacts.get(caller, id).pipe(Effect.flatMap(decodeSupplier)),
      fromIco: (caller, ico) =>
        contacts.fromIco(caller, ico, { role: "supplier" }).pipe(Effect.flatMap(decodeSupplier)),
    };
  }),
  Layer.effect(ExpenseSuppliers),
);

/** Recurring reads delivery statuses from the deliveries repository (#399). */
export const DeliveryStatusLookupLive: Layer.Layer<DeliveryStatusLookup, never, DeliveriesRepo> =
  DeliveriesRepo.pipe(
    Effect.service,
    Effect.map((repo) => ({ statuses: repo.statuses })),
    Layer.effect(DeliveryStatusLookup),
  );

/**
 * Recurring links an issued occurrence to its Schedule through the documents repository
 * (#450, #461). The document was created in the same transaction, so NotFound is a defect.
 */
export const RecurringDocumentLinkLive: Layer.Layer<RecurringDocumentLink, never, DocumentsRepo> =
  DocumentsRepo.pipe(
    Effect.service,
    Effect.map((repo): typeof RecurringDocumentLink.Service => ({
      link: (workspaceId, document, occurrence) =>
        repo
          .linkSchedule(workspaceId, document, occurrence)
          .pipe(Effect.catchTag("NotFound", (e) => Effect.die(e))),
    })),
    Layer.effect(RecurringDocumentLink),
  );
