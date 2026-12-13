import { expect, test } from "bun:test";
import {
  ContactId,
  Contacts,
  DocumentId,
  Documents,
  Forbidden,
  IsoDate,
  NotFound,
  NumberingSeriesId,
  ScheduleId,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import {
  ContactSeriesLookupLive,
  ExpenseSuppliersLive,
  PaymentSettingsLive,
  RecurringDocumentLinkLive,
} from "../../src/compose/bindings";
import { DocumentActivityLive } from "../../src/compose/documentActivity";
import { ShareWorkspacesLive } from "../../src/compose/shareWorkspaces";
import { ContactSeriesLookup } from "../../src/modules/contacts";
import { DocumentActivity, DocumentsRepo } from "../../src/modules/documents";
import { ExpenseSuppliers } from "../../src/modules/expenses";
import { NumberingSeries, NumberingSeriesRepo } from "../../src/modules/numbering";
import { PaymentSettings } from "../../src/modules/payments";
import { RecurringDocumentLink } from "../../src/modules/recurring";
import { ShareLinksRepo, ShareWorkspaces } from "../../src/modules/sharelinks";
import { WorkspaceSnapshots, WorkspacesRepo } from "../../src/modules/workspaces";
import { CoreStore, StoreUnavailable } from "../../src/store/CoreStore";
import { member, runCore, WORKSPACE_A } from "../helpers";
import { invoiceInput, scenario } from "../modules/documents/fixtures";

const owner = member("owner");
const outage = StoreUnavailable.make({});
const fail = () => Effect.fail(outage);
const contactId = ContactId.make("01900000-0000-7000-8000-000000000001");
const documentId = DocumentId.make("01900000-0000-7000-8000-000000000002");
const occurrence = {
  scheduleId: ScheduleId.make("01900000-0000-7000-8000-000000000003"),
  occurrence: IsoDate.make("2026-11-23"),
};

test("series and payment setting outages cannot become empty or default values", async () => {
  const exit = await runCore(
    owner,
    Effect.gen(function* () {
      const repo = yield* NumberingSeriesRepo;
      const lookup = yield* ContactSeriesLookup.pipe(
        Effect.provide(Layer.fresh(ContactSeriesLookupLive)),
        Effect.provideService(NumberingSeriesRepo, { ...repo, list: fail }),
      );
      const settings = yield* PaymentSettings.pipe(
        Effect.provide(Layer.fresh(PaymentSettingsLive)),
        Effect.provideService(WorkspaceSnapshots, { get: fail, bankAccount: fail }),
      );
      const id = NumberingSeriesId.make("01900000-0000-7000-8000-000000000004");
      return {
        series: yield* Effect.flip(lookup.kindsOf(WORKSPACE_A, [id])),
        autoSend: yield* Effect.flip(settings.autoSendPaymentTaxDocument(owner, WORKSPACE_A)),
      };
    }),
  );
  expect(exit).toEqual(Exit.succeed({ series: outage, autoSend: outage }));
});

test("supplier resolution preserves missing contacts, invalid identifiers and write restrictions", async () => {
  const exit = await runCore(
    owner,
    Effect.gen(function* () {
      const suppliers = yield* ExpenseSuppliers;
      const scoped = member("owner", { scopes: ["expenses:write"] });
      const invalid = yield* Effect.flip(suppliers.fromIco(owner, "bad"));
      return {
        missing: yield* Effect.flip(suppliers.contact(owner, contactId)),
        unknown: yield* Effect.flip(suppliers.fromIco(owner, "27082440")),
        denied: yield* Effect.flip(suppliers.fromIco(scoped, "27082440")),
        invalid: invalid._tag,
      };
    }),
  );
  expect(exit).toEqual(
    Exit.succeed({
      missing: NotFound.make({ entity: "Contact", id: contactId }),
      unknown: NotFound.make({ entity: "Contact", id: "27082440" }),
      denied: Forbidden.make({ action: "contact.write" }),
      invalid: "Invalid",
    }),
  );
});

test("supplier resolution preserves a Contacts outage for both lookup paths", async () => {
  const unavailable = Unavailable.make({ dependency: "database" });
  const exit = await runCore(
    owner,
    Effect.gen(function* () {
      const contacts = yield* Contacts;
      const down = () => Effect.fail(unavailable);
      const suppliers = yield* ExpenseSuppliers.pipe(
        Effect.provide(Layer.fresh(ExpenseSuppliersLive)),
        Effect.provideService(Contacts, { ...contacts, get: down, fromIco: down }),
      );
      return [
        yield* Effect.flip(suppliers.contact(owner, contactId)),
        yield* Effect.flip(suppliers.fromIco(owner, "27082440")),
      ];
    }),
  );
  expect(exit).toEqual(Exit.succeed([unavailable, unavailable]));
});

test("unavailable share data is distinct from an absent link or logo", async () => {
  const exit = await runCore(
    owner,
    Effect.gen(function* () {
      const store = yield* CoreStore;
      const links = yield* ShareLinksRepo;
      const workspaces = yield* WorkspacesRepo;
      const activity = yield* DocumentActivity.pipe(
        Effect.provide(Layer.fresh(DocumentActivityLive)),
        Effect.provideService(ShareLinksRepo, { ...links, activeFor: fail }),
      );
      const share = yield* ShareWorkspaces.pipe(
        Effect.provide(Layer.fresh(ShareWorkspacesLive)),
        Effect.provideService(WorkspacesRepo, { ...workspaces, getWorkspace: fail }),
      );
      return {
        link: yield* activity.share(WORKSPACE_A, documentId).pipe(store.transaction, Effect.flip),
        logo: yield* Effect.flip(share.logo(WORKSPACE_A)),
        branding: yield* Effect.flip(share.branding(WORKSPACE_A)),
      };
    }),
  );
  expect(exit).toEqual(Exit.succeed({ link: outage, logo: outage, branding: outage }));
});

test("the recurring document binding writes the occurrence and rejects a duplicate", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const docs = yield* Documents;
      const repo = yield* DocumentsRepo;
      const store = yield* CoreStore;
      const links = yield* RecurringDocumentLink;
      const numbering = yield* NumberingSeries;
      yield* store.transaction(numbering.ensureDefaults(WORKSPACE_A, ["invoice"]));
      const first = yield* docs.issue(owner, { input: invoiceInput() });
      const second = yield* docs.issue(owner, { input: invoiceInput() });
      yield* store.transaction(links.link(WORKSPACE_A, first.id, occurrence));
      const duplicate = yield* links
        .link(WORKSPACE_A, second.id, occurrence)
        .pipe(store.transaction, Effect.flip);
      const row = yield* repo.get(WORKSPACE_A, first.id);
      return { scheduleId: row.scheduleId, occurrence: row.occurrence, duplicate: duplicate._tag };
    }).pipe(Effect.provide(RecurringDocumentLinkLive)),
    { billingA: { seriesByKind: {} } },
  );
  expect(exit).toEqual(Exit.succeed({ ...occurrence, duplicate: "UniqueViolation" }));
});

test("the recurring document binding propagates a failed link write", async () => {
  const exit = await runCore(
    owner,
    Effect.gen(function* () {
      const repo = yield* DocumentsRepo;
      const store = yield* CoreStore;
      const links = yield* RecurringDocumentLink.pipe(
        Effect.provide(Layer.fresh(RecurringDocumentLinkLive)),
        Effect.provideService(DocumentsRepo, { ...repo, linkSchedule: fail }),
      );
      return yield* links
        .link(WORKSPACE_A, documentId, occurrence)
        .pipe(store.transaction, Effect.flip);
    }),
  );
  expect(exit).toEqual(Exit.succeed(outage));
});
