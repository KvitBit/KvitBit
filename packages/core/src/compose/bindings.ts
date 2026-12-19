/**
 * Thin adapters that bind each module's narrow seam port to the module that owns the data
 * (core-ports 10). Each is a `Layer` from the owning module's service or repository; none
 * authorizes (the calling method has), and each runs inside the caller's transaction.
 * Board agreements are cited per binding (channel kvitbit).
 */

import type { ContactView, NumberingSeriesId, WorkspaceId } from "@kvitbit/domain/contract";
import { type Caller, Contacts, NotFound } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ContactSeriesLookup } from "../modules/contacts";
import { DeliveriesRepo, DocumentsRepo } from "../modules/documents";
import { ExpenseSuppliers } from "../modules/expenses";
import { NumberingSeriesRepo } from "../modules/numbering";
import { PaymentSettings } from "../modules/payments";
import { DeliveryStatusLookup, RecurringDocumentLink } from "../modules/recurring";
import { WorkspaceSnapshots } from "../modules/workspaces";
import { today } from "../modules/workspaces/rules";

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
    const supplier = ({ id, name, ico, dic }: ContactView) => ({
      contactId: id,
      name,
      ico,
      dic,
    });
    return {
      contact: (caller, id) => contacts.get(caller, id).pipe(Effect.map(supplier)),
      fromIco: (caller, ico) =>
        contacts.fromIco(caller, ico, { role: "supplier" }).pipe(Effect.map(supplier)),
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
