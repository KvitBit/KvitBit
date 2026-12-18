import { describe, expect, mock, test } from "bun:test";
import {
  ContactId,
  type ContactView,
  CurrencyCode,
  DocumentId,
  ExpenseId,
  ExpenseView,
  IsoDate,
  type RegistryResult,
  ReportView,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { text as uiText } from "@kvitbit/ui-port";
import { fromCause, ifMatchHeaders, ok, Paged, Remote as RemoteOps } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import { OverrideForm, type Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactElement } from "react";
import { View } from "react-native";
import { makeApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { SessionProvider } from "../../session/session-provider";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestWindowDimensions } from "../../testing/window-dimensions";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { decodeExpenseDetail } from "../expenses/model";
import { decodeReportView } from "../reports/model";
import { loadSupplierExpenses } from "./expense-history";
import {
  applyRegistryPreview,
  applyRegistryToForm,
  buildContactInput,
  type ContactRecord,
  canEditContact,
  contactFormFromRecord,
  diffContactWithRegistry,
  emptyContactForm,
  filterVisibleContacts,
  findActiveContactByIco,
  isValidEmail,
  loadContactsQuery,
  parseContactView,
  parseReminderOffsets,
  summarizeContactReceivables,
  validateContactForm,
} from "./model";

mock.module("expo-router", () => expoRouterStandIn());

const { allText, findAll, hostTree } = await import("../../testing/element-tree");
const { TestProviders } = await import("../../testing/providers");
const { ContactDetailActions, ContactDetailScreen, ContactDetailView, ContactEditorView } =
  await import("./contact-detail-screen");
const { ContactsListContent, ContactsListScreen } = await import("./contacts-list-screen");

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-000000000001"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const sampleStreet = "Budějovická 778/3a";

const sampleContact: ContactRecord = {
  id: ContactId.make("01937c7a-0000-7000-8000-000000000002"),
  roles: ["customer", "supplier"],
  name: "Asseco Central Europe, a.s.",
  ico: "27074358",
  dic: "CZ27074358",
  legalForm: "Akciová společnost",
  address: {
    street: sampleStreet,
    city: "Praha 4",
    postalCode: "140 00",
    country: "CZ",
  },
  billingEmails: ["fakturace@example.cz"],
  phone: "+420 222 111 000",
  note: "VIP",
  defaults: {
    currency: CurrencyCode.make("EUR"),
    dueDays: 30,
    reminderPolicy: { mode: "custom", offsetsDays: [3, 10] },
  },
  registryFetchedAt: "2026-11-20T10:00:00Z",
  archived: false,
  revision: 4,
};

const sampleRegistry: RegistryResult = {
  ico: "27074358",
  name: "Asseco Central Europe, a.s.",
  address: {
    street: "Nová ulice 12",
    city: "Praha 4",
    postalCode: "140 00",
    country: "CZ",
  },
  dic: "CZ27074358",
  legalForm: "Akciová společnost",
  registerEntry: "Městský soud v Praze, B 8525",
  terminatedOn: null,
};

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

const expenseId = (n: number) =>
  ExpenseId.make(`01937c7a-0000-7000-8000-${Str.padStart(12, "0")(String(n))}`);
const encodeExpenseWire = (value: ExpenseView) =>
  Effect.runSync(Schema.encodeEffect(Schema.toCodecJson(ExpenseView))(value));
const linkedExpense = (id: ExpenseId, supplierDocumentNumber: string): ExpenseView => ({
  id,
  revision: 1,
  status: "complete",
  supplier: { contactId: sampleContact.id, name: "Old supplier name", ico: null, dic: null },
  supplierDocumentNumber,
  variableSymbol: null,
  issuedOn: IsoDate.make("2026-11-26"),
  taxableSupplyOn: IsoDate.make("2026-11-26"),
  dueOn: IsoDate.make("2026-12-10"),
  currency: CurrencyCode.make("CZK"),
  total: BigDecimal.fromStringUnsafe("200"),
  vat: [],
  totals: null,
  selfAssessed: [],
  fx: null,
  totalCzk: BigDecimal.fromStringUnsafe("200"),
  deductibility: "full",
  deductibleVat: null,
  deductibleVatCzk: null,
  category: null,
  tags: [],
  note: null,
  attachments: [],
  payment: { settlement: "unpaid", paid: null, payments: 0 },
  createdAt: "2026-11-26T00:00:00Z",
  updatedAt: "2026-11-26T00:00:00Z",
});

describe("supplier expense history", () => {
  test("follows the expense cursor, matches the linked ID and preserves list order", async () => {
    const ids = Array.from({ length: 7 }, (_, index) => expenseId(index + 10));
    const first = expenseId(10);
    const last = expenseId(16);
    const removed = expenseId(15);
    const queries: string[] = [];
    const reads: string[] = [];
    let active = 0;
    let peak = 0;
    let failLast = false;
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        if (Str.endsWith("/expenses")(url.pathname)) {
          queries.push(url.search);
          const second = url.searchParams.has("cursor");
          return Response.json({
            items: Arr.map(second ? [first, last] : ids.slice(0, -1), (listedId) => ({
              id: listedId,
              revision: 1,
              status: "complete",
              supplierName: sampleContact.name,
              supplierDocumentNumber: null,
              variableSymbol: null,
              issuedOn: "2026-11-26",
              currency: "CZK",
              total: "200",
              settlement: "unpaid",
              category: null,
              tags: [],
              attachments: 0,
            })),
            nextCursor: second ? null : "expense-next",
          });
        }
        const id = ExpenseId.make(Str.split("/")(url.pathname).at(-1) ?? "");
        reads.push(id);
        peak = Math.max(peak, ++active);
        await Bun.sleep(id === first ? 30 : 5);
        active -= 1;
        if (id === removed)
          return Response.json({ _tag: "NotFound", entity: "Expense", id }, { status: 404 });
        if (id === last && failLast) {
          return Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 });
        }
        const record = linkedExpense(id, id === first ? "FIRST" : "LATER");
        return Response.json(
          encodeExpenseWire(
            id === first || id === last
              ? record
              : {
                  ...record,
                  supplier: {
                    contactId:
                      id === expenseId(11)
                        ? ContactId.make("01937c7a-0000-7000-8000-000000000099")
                        : null,
                    name: sampleContact.name,
                    ico: null,
                    dic: null,
                  },
                },
          ),
        );
      },
    });
    const runner = makeApiRunner(server.url.origin, sessionCookie, () => "en");
    try {
      const store = await runner.store(Effect.succeed);
      if (store._tag === "Err") throw new Error("Could not get the LocalStore");
      const load = loadSupplierExpenses({
        store: store.value,
        workspaceId: workspace.id,
        contactId: sampleContact.id,
      });
      const expenses = await Effect.runPromise(load);
      expect(Arr.map(expenses, (expense) => expense.supplierDocumentNumber)).toEqual([
        "FIRST",
        "LATER",
      ]);
      expect(Arr.map(queries, (query) => new URLSearchParams(query).get("cursor"))).toEqual([
        null,
        "expense-next",
      ]);
      expect(
        Arr.map(queries, (query) => Arr.sort(new URLSearchParams(query).keys(), Order.String)),
      ).toEqual([["limit"], ["cursor", "limit"]]);
      expect(
        new Set(Arr.map(queries, (query) => new URLSearchParams(query).get("limit"))).size,
      ).toBe(1);
      expect(Arr.sort(reads, Order.String)).toEqual(Arr.sort(ids, Order.String));
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(4);

      failLast = true;
      const failed = await Effect.runPromiseExit(load);
      expect(Exit.isFailure(failed) && fromCause(failed.cause)._tag).toBe("Unavailable");
    } finally {
      await runner.dispose();
      await server.stop(true);
    }
  });
});

describe("contact conflict review", () => {
  test("preserves unrelated typing and treats billing recipients as a single choice", async () => {
    const { contactEdits } = await import("./contact-review");
    const { candidate } = await import("../shared/edit-model");
    const baseline = contactFormFromRecord(sampleContact);
    const form = {
      ...baseline,
      billingEmails: ["other@example.com"],
      note: "Keep typing",
      dueDaysText: "14",
    };
    const edits = contactEdits({ form, baseline });
    if (edits === null) throw new Error("Missing valid form changes");
    const review = {
      workspaceId: workspace.id,
      userId: "u",
      intentId: "i",
      requestKey: "k",
      id: sampleContact.id,
      kind: "contacts.update",
      revision: 5,
      groups: [
        {
          key: "billingEmails",
          fields: ["billingEmails"],
          conflict: true,
          original: "old",
          mine: "mine",
          latest: "latest",
        },
      ],
      mine: { billingEmails: ["mine@example.com"] },
      latest: { billingEmails: ["latest@example.com"] },
      suggested: {
        phone: "+420 123 456 789",
        billingEmails: ["mine@example.com"],
        defaults: { language: "cs", dueDays: 30 },
      },
    } as const;
    expect(candidate({ review, edits, choices: {} })).toBeNull();
    expect(candidate({ review, edits, choices: { billingEmails: "latest" } })).toEqual({
      phone: "+420 123 456 789",
      billingEmails: ["latest@example.com"],
      note: "Keep typing",
      defaults: { language: "cs", dueDays: 14 },
    });
    expect(candidate({ review, edits, choices: { billingEmails: "manual" } })).toMatchObject({
      billingEmails: ["other@example.com"],
    });
  });
  const row = {
    id: "intent",
    scope: { _tag: "Workspace", workspaceId: workspace.id, userId: "u" },
    kind: "contacts.update",
    target: { _tag: "Server", id: sampleContact.id },
    state: { _tag: "Stale", reason: "revisionChanged" },
    aggregate: "contacts",
    requestKey: "key",
    attempts: 1,
    expectedRevision: 4,
    payload: { note: "private" },
    seq: 1,
    firstSentAt: null,
    createdAt: 1,
  } as const;
  test("queued and stale edits survive both write adapters while a rejection allows correction", async () => {
    const { editorWrite, unwrapWritten } = await import("../../runtime/api-runtime");
    const discarded: string[] = [];
    const context = {
      store: {
        discard: () =>
          Effect.sync(() => {
            discarded.push(row.id);
          }),
      },
      scope: { _tag: "Workspace", workspaceId: workspace.id },
    } as const;
    const queued = { _tag: "Queued", intent: { ...row, state: { _tag: "Queued" } } } as const;
    const stale = { _tag: "Stale", intent: row, error: { _tag: "PendingSync" } } as const;
    expect(await Effect.runPromise(editorWrite(context)(queued))).toEqual(queued);
    expect(await Effect.runPromise(unwrapWritten(context)(queued).pipe(Effect.isFailure))).toBe(
      true,
    );
    expect(await Effect.runPromise(unwrapWritten(context)(stale).pipe(Effect.isFailure))).toBe(
      true,
    );
    expect(await Effect.runPromise(editorWrite(context)(stale).pipe(Effect.isFailure))).toBe(true);
    expect(discarded).toEqual([]);
    expect(
      await Effect.runPromise(
        editorWrite(context)({ ...stale, _tag: "Rejected" }).pipe(Effect.isFailure),
      ),
    ).toBe(true);
    expect(discarded).toEqual([row.id]);
  });
  test("deduplicates device reminders and rejects other workspaces and signed out users", async () => {
    const { editReminders } = await import("../shared/edit-model");
    const rows = [row, { ...row, id: "follower" }];
    const reminders = editReminders({ rows, userId: "u", workspaceId: workspace.id });
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).not.toHaveProperty("payload");
    expect(editReminders({ rows, userId: "other", workspaceId: workspace.id })).toEqual([]);
    expect(editReminders({ rows, userId: "u", workspaceId: "other" })).toEqual([]);
    expect(editReminders({ rows: [], userId: "u", workspaceId: workspace.id })).toEqual([]);
  });
});

describe("contacts model", () => {
  test("equivalent contact role selections produce identical create payloads", () => {
    const form = contactFormFromRecord(sampleContact);
    expect(buildContactInput({ ...form, roles: ["supplier", "customer"] })).toEqual(
      buildContactInput({ ...form, roles: ["customer", "supplier"] }),
    );
  });

  test("contact edit access requires a writable workspace and an active record", () => {
    expect(canEditContact(workspace, "new")).toBe(true);
    expect(canEditContact(workspace, sampleContact)).toBe(true);
    expect(canEditContact(workspace, { ...sampleContact, archived: true })).toBe(false);
    expect(canEditContact(workspace, null)).toBe(false);
    expect(canEditContact({ ...workspace, role: "accountant" }, sampleContact)).toBe(false);
    expect(canEditContact({ ...workspace, closed: true }, "new")).toBe(false);
    expect(contactFormFromRecord(sampleContact).editingRevision).toBe(sampleContact.revision);
  });

  test("ignores pages and cursors from a superseded contact query", () => {
    const first = loadContactsQuery({
      current: Paged.init<ContactRecord, { text?: string }>({}).paged,
      query: {},
    });
    const next = loadContactsQuery({
      current: first.paged,
      query: { text: "Asseco", role: "supplier" },
    });
    expect(next.paged.seq).toBeGreaterThan(first.paged.seq);
    const stale = Paged.receive(
      next.paged,
      first.paged.seq,
      ok({ value: { items: [sampleContact], nextCursor: "staleCursor" } }),
    );
    expect(stale.paged).toBe(next.paged);
    expect(stale.paged.nextCursor).toBeNull();
  });

  test("duplicate resolution checks the exact active IČO past partial matches and the edited row", async () => {
    const baseView: ContactView = {
      id: sampleContact.id,
      roles: sampleContact.roles,
      name: sampleContact.name,
      ico: sampleContact.ico,
      dic: sampleContact.dic,
      legalForm: sampleContact.legalForm,
      address: sampleContact.address,
      billingEmails: sampleContact.billingEmails,
      phone: sampleContact.phone,
      note: sampleContact.note,
      defaults: sampleContact.defaults,
      registryFetchedAt: sampleContact.registryFetchedAt,
      archived: sampleContact.archived,
      revision: sampleContact.revision,
    };
    const match: ContactView = {
      ...baseView,
      id: ContactId.make("01937c7a-0000-7000-8000-0717103dff71"),
    };
    const cursors: Array<string | null> = [];
    const found = await Effect.runPromise(
      findActiveContactByIco({
        ico: baseView.ico ?? "",
        excludedId: baseView.id,
        loadPage: (cursor) => {
          cursors.push(cursor);
          return Effect.succeed({
            items:
              cursor === null
                ? [{ ...baseView }, { ...match, ico: "127074358" }, { ...match, archived: true }]
                : [match],
            nextCursor: cursor === null ? "another-page" : null,
          });
        },
      }),
    );
    expect(cursors).toEqual([null, "another-page"]);
    expect(found?.id).toBe(match.id);
  });

  test("registry confirmation updates only the previewed fields with its original revision", async () => {
    const result = {
      ...sampleRegistry,
      name: "Corrected name",
      dic: null,
    };
    const requests: Array<unknown> = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        requests.push({
          method: req.method,
          path: new URL(req.url).pathname,
          revision: req.headers.get("if-match"),
          payload: await req.json(),
        });
        return Response.json(sampleContact);
      },
    });
    const api = makeApiRunner(server.url.origin, sessionCookie, () => "en");
    try {
      const saved = await api.store((store) =>
        applyRegistryPreview({
          store,
          workspaceId: workspace.id,
          preview: {
            result,
            items: diffContactWithRegistry(sampleContact, result),
            contactId: sampleContact.id,
            revision: sampleContact.revision,
          },
        }),
      );
      expect(saved._tag).toBe("Ok");
      expect(requests).toEqual([
        {
          method: "PUT",
          path: `/api/v1/workspaces/${workspace.id}/contacts/${sampleContact.id}`,
          revision: ifMatchHeaders(sampleContact.revision)["if-match"],
          payload: {
            name: "Corrected name",
            address: { street: "Nová ulice 12" },
          },
        },
      ]);
    } finally {
      await api.dispose();
      server.stop(true);
    }
  });

  test("contact balance totals every matching receivable and counts only overdue rows", () => {
    const czk = CurrencyCode.make("CZK");
    const row = (id: ContactId, amount: string, daysOverdue: number) => ({
      id: DocumentId.make("01937c7a-0000-7000-8000-000000000092"),
      kind: "invoice" as const,
      number: "2026-0001",
      contact: { id, name: sampleContact.name },
      currency: czk,
      dueOn: IsoDate.make("2026-10-01"),
      outstanding: { amount: BigDecimal.fromStringUnsafe(amount), currency: czk },
      outstandingCzk: { amount: BigDecimal.fromStringUnsafe(amount), currency: czk },
      daysOverdue,
    });
    const otherContactId = ContactId.make("01937c7a-0000-7000-8000-000000000093");
    const report = decodeReportView(
      ReportView.make({
        report: "receivables",
        period: { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-26") },
        asOf: IsoDate.make("2026-11-26"),
        total: { amount: BigDecimal.fromStringUnsafe("100104.55"), currency: czk },
        overdue: {
          total: { amount: BigDecimal.fromStringUnsafe("100004.45"), currency: czk },
          count: 2,
        },
        buckets: [
          {
            bucket: "not_due",
            count: 1,
            total: { amount: BigDecimal.fromStringUnsafe("100.1"), currency: czk },
            documents: [row(sampleContact.id, "100.1", 0)],
          },
          {
            bucket: "over_90",
            count: 2,
            total: { amount: BigDecimal.fromStringUnsafe("100004.45"), currency: czk },
            documents: [row(sampleContact.id, "5.45", 92), row(otherContactId, "99999", 50)],
          },
        ],
      }),
      "receivables",
    );
    if (report.report !== "receivables") throw new Error("Expected a receivables report");
    const result = summarizeContactReceivables({ report, contactId: sampleContact.id });
    expect(result.overdueCount).toBe(1);
    expect(result.outstanding.amount.pipe(BigDecimal.format)).toBe("105.55");
  });

  test("preserves the source book and card UID on adopted contacts", () => {
    const remote = { bookId: "book-2", uid: "same-uid", uidSynthetic: false };
    expect(parseContactView({ ...sampleContact, remote })?.remote).toEqual(remote);
    expect(parseContactView(sampleContact)?.remote).toBeUndefined();
  });

  test("parses ContactView and filters archived contacts", () => {
    const parsed = parseContactView({
      ...sampleContact,
      archived: true,
    });
    expect(parsed?.id).toBe(sampleContact.id);
    expect(parsed?.archived).toBe(true);
    expect(parseContactView({ bad: true })).toBeNull();

    const list = [
      sampleContact,
      {
        ...sampleContact,
        id: ContactId.make("01937c7a-0000-7000-8000-1c8e94b928ff"),
        archived: true,
      },
    ];
    expect(filterVisibleContacts(list, false)).toHaveLength(1);
    expect(filterVisibleContacts(list, true)).toHaveLength(2);
  });

  test("applies ARES registry prefill without clobbering user emails, roles, or defaults", () => {
    const form = {
      ...emptyContactForm(),
      roles: ["supplier"] as const,
      billingEmails: ["ap@example.cz"],
      phone: "+420 123",
      overrides: OverrideForm.set(OverrideForm.init({}), "currency", CurrencyCode.make("EUR")),
    };
    const next = applyRegistryToForm(form, sampleRegistry);
    expect(next.name).toBe("Asseco Central Europe, a.s.");
    expect(next.ico).toBe("27074358");
    expect(next.street).toBe("Nová ulice 12");
    expect(next.roles).toEqual(["supplier"]);
    expect(next.billingEmails).toEqual(["ap@example.cz"]);
    expect(next.overrides.current.currency).toBe(CurrencyCode.make("EUR"));
  });

  test("diffs contact against ARES lookup to show only changed fields", () => {
    const diff = diffContactWithRegistry(sampleContact, sampleRegistry);
    expect(diff).toEqual([{ field: "street", before: sampleStreet, after: "Nová ulice 12" }]);
  });

  test("validates contact form (name, CZ ICO checksum, dueDays, custom reminder offsets)", () => {
    const emptyErrors = validateContactForm(emptyContactForm());
    expect(emptyErrors["name"]).toBe("name_required");

    const badIco = validateContactForm({
      ...emptyContactForm(),
      name: "Test",
      ico: "27074359", // wrong check digit
      country: "CZ",
    });
    expect(badIco["ico"]).toBe("ico_checksum");

    const foreign = {
      ...emptyContactForm(),
      name: "GmbH",
      country: "DE",
      dic: "DE123456789",
      street: "Musterstraße 12\n10115 Berlin",
    };
    expect(validateContactForm(foreign)).toEqual({});
    expect(buildContactInput(foreign)).toMatchObject({
      ico: null,
      dic: "DE123456789",
      address: { country: "DE", street: "Musterstraße 12\n10115 Berlin" },
    });
    expect(validateContactForm({ ...foreign, ico: "HRB12345" })["ico"]).toBe("ico_format");

    const badReminders = validateContactForm({
      ...emptyContactForm(),
      name: "Test",
      overrides: OverrideForm.setReminderPolicy(OverrideForm.init({}), {
        mode: "custom",
        offsetsDays: [],
      }),
      reminderOffsetsText: "3, abc",
    });
    expect(badReminders["defaults.reminderPolicy"]).toBe("reminder_offsets_invalid");
  });

  test("builds normalized ContactInput payload with defaults overrides", () => {
    const form = contactFormFromRecord(sampleContact);
    const input = buildContactInput({
      ...form,
      dic: "cz 270 743 58",
      dueDaysText: "21",
      reminderOffsetsText: "5, 15",
    });
    expect(input["dic"]).toBe("CZ27074358");
    expect(input.defaults?.dueDays).toBe(21);
    expect(input.defaults?.reminderPolicy).toEqual({
      mode: "custom",
      offsetsDays: [5, 15],
    });
    expect(parseReminderOffsets("1, 7, 14")).toEqual([1, 7, 14]);
    expect(parseReminderOffsets("-2")).toBeNull();
    expect(isValidEmail("a@b.cz")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);
  });
});

describe("ContactsListContent", () => {
  test("renders contacts, hides archived by default, and navigates on press", () => {
    const visited: Route[] = [];
    const archivedContact: ContactRecord = {
      ...sampleContact,
      id: ContactId.make("01937c7a-0000-7000-8000-1c8e94b928ff"),
      name: "Archived Corp",
      archived: true,
    };
    const paged = {
      ...Paged.init<ContactRecord, Record<string, never>>({}).paged,
      status: "ready" as const,
      items: [sampleContact, archivedContact],
      nextCursor: "cursor_2",
      error: Option.none(),
    };
    let loadedMore = 0;
    const tree = hostTree(
      <ContactsListContent
        workspace={workspace}
        searchText=""
        onChangeSearchText={() => undefined}
        roleFilter="all"
        onChangeRoleFilter={() => undefined}
        showArchived={false}
        onChangeShowArchived={() => undefined}
        paged={paged}
        onRetry={() => undefined}
        onLoadMore={() => loadedMore++}
        onClearFilters={() => undefined}
        onNavigate={(r) => visited.push(r)}
      />,
      within,
    );

    const text = allText(tree);
    expect(text).toContain("Asseco Central Europe, a.s.");
    expect(text).not.toContain("Archived Corp");
    expect(text).toContain("Load more");

    const pressables = findAll<{ testID?: string; onPress?: () => void }>(tree, "Pressable");
    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.testID === `contact-row-${sampleContact.id}`),
    )?.props.onPress?.();
    expect(visited[0]).toEqual({
      _tag: "Contact",
      ws: workspace.slug,
      id: sampleContact.id,
      mode: "view",
    });

    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => Str.includes("Load more")(allText(p))),
    )?.props.onPress?.();
    expect(loadedMore).toBe(1);
  });
});

describe("ContactsListScreen", () => {
  const backLabels = (width: number) => {
    const tree = hostTree(<ContactsListScreen />, (node) => (
      <TestWindowDimensions.Provider value={{ width, height: 800, scale: 1, fontScale: 1 }}>
        <TestProviders>
          <SessionProvider>
            <ApiProvider token={null}>
              <WorkspaceProvider
                workspace={workspace}
                workspaces={[workspace]}
                reload={() => undefined}
              >
                {node}
              </WorkspaceProvider>
            </ApiProvider>
          </SessionProvider>
        </TestProviders>
      </TestWindowDimensions.Provider>
    ));
    return Arr.filter(
      findAll<{ accessibilityLabel?: string }>(tree, "Pressable"),
      (p) => p.props.accessibilityLabel === "Back",
    );
  };

  test("phones reach Contacts from More, so it offers Back; the wide rail lists it at top level", () => {
    expect(backLabels(390)).toHaveLength(1);
    expect(backLabels(1280)).toHaveLength(0);
  });
});

describe("ContactDetailView & ContactEditorView", () => {
  test("blocks an accountant opening the new-contact URL directly", () => {
    const accountant = { ...workspace, role: "accountant" } as const;
    const tree = hostTree(<ContactDetailScreen />, (node) => (
      <TestProviders>
        <SessionProvider>
          <ApiProvider token={null}>
            <WorkspaceProvider
              workspace={accountant}
              workspaces={[accountant]}
              reload={() => undefined}
            >
              {node}
            </WorkspaceProvider>
          </ApiProvider>
        </SessionProvider>
      </TestProviders>
    ));
    expect(allText(tree)).toContain("Your role does not allow this action.");
    expect(findAll(tree, "TextInput")).toHaveLength(0);
  });

  test("shows contact particulars, billing defaults, and ARES diff preview", () => {
    let applied = 0;
    const routes: Route[] = [];
    const tree = hostTree(
      <ContactDetailView
        workspace={workspace}
        contact={{ ...sampleContact, legalForm: "121" }}
        documents={RemoteOps.ready([])}
        onRetryDocuments={() => undefined}
        receivables={RemoteOps.ready(null)}
        onRetryReceivables={() => undefined}
        expenses={RemoteOps.ready(
          Arr.filter(
            [decodeExpenseDetail(linkedExpense(expenseId(10), "SUP-2026-10"))],
            (expense) => expense !== null,
          ),
        )}
        onRetryExpenses={() => undefined}
        onRefreshAres={() => undefined}
        refreshingAres={false}
        aresDiff={{
          result: { ...sampleRegistry, terminatedOn: IsoDate.make("2026-05-01") },
          items: [
            { field: "street", before: sampleStreet, after: "Nová ulice 12" },
            { field: "legalForm", before: "121", after: "112" },
          ],
        }}
        onApplyAresDiff={() => applied++}
        onDismissAresDiff={() => undefined}
        applyingAres={false}
        onNavigate={(route) => routes.push(route)}
      />,
      within,
    );

    const text = allText(tree);
    expect(text).toContain("Asseco Central Europe, a.s.");
    expect(text).toContain("CZ27074358");
    expect(text).toContain("Changes from ARES");
    expect(text).toContain("Legal form");
    expect(text).toContain("Joint-stock company (a.s.) → Limited liability company (s.r.o.)");
    expect(Str.split(text, "Joint-stock company")).toHaveLength(4);
    expect(text).toContain("Nová ulice 12");
    expect(text).toContain("terminated");
    expect(text).toContain("Expenses");
    expect(text).not.toContain("Archive");
    const expenseRow = Option.getOrUndefined(
      Arr.findFirst(findAll<{ onPress?: () => void }>(tree, "Pressable"), (node) =>
        Str.includes("SUP-2026-10")(allText(node)),
      ),
    );
    expenseRow?.props.onPress?.();
    expect(routes).toEqual([
      { _tag: "Expense", ws: workspace.slug, id: expenseId(10), mode: "view" },
    ]);

    const applyBtn = Option.getOrUndefined(
      Arr.findFirst(findAll<{ onPress?: () => void }>(tree, "Pressable"), (p) =>
        Str.includes("Apply")(allText(p)),
      ),
    );
    applyBtn?.props.onPress?.();
    expect(applied).toBe(1);
  });

  test("lets a long Czech legal form and its ARES replacement wrap in a narrow contact detail", () => {
    const current =
      "Organizační jednotka zvláštní organizace pro zastoupení českých zájmů v mezinárodních nevládních organizacích";
    const proposed = "Společnost s ručením omezeným";
    const noop = () => undefined;
    const tree = hostTree(
      <View style={{ width: 320 }}>
        <ContactDetailView
          workspace={workspace}
          contact={{ ...sampleContact, legalForm: "734" }}
          documents={RemoteOps.ready([])}
          onRetryDocuments={noop}
          receivables={RemoteOps.ready(null)}
          onRetryReceivables={noop}
          expenses={RemoteOps.ready([])}
          onRetryExpenses={noop}
          onRefreshAres={noop}
          refreshingAres={false}
          aresDiff={{
            result: { ...sampleRegistry, legalForm: "112" },
            items: [{ field: "legalForm", before: "734", after: "112" }],
          }}
          onApplyAresDiff={noop}
          onDismissAresDiff={noop}
          applyingAres={false}
          onNavigate={noop}
        />
      </View>,
      (node) => <TestProviders locale="cs">{node}</TestProviders>,
    );

    const fields = Arr.filter(
      findAll<{ className?: string }>(tree, "View"),
      (element) => element.props.className === "min-w-0 flex-1",
    );
    for (const value of [current, `${current} → ${proposed}`]) {
      const field = Arr.findFirst(
        fields,
        (element) => allText(element) === `Právní forma ${value}`,
      );
      const lineLimits = Option.map(field, (element) =>
        Arr.map(
          findAll<{ numberOfLines?: number }>(element, "Text"),
          ({ props }) => props.numberOfLines,
        ),
      );
      expect(lineLimits).toEqual(Option.some([1, 0]));
    }
  });

  test("shows stale revision reload banner and server field issues in editor", () => {
    let reloaded = 0;
    const tree = hostTree(
      <ContactEditorView
        isNew={false}
        form={contactFormFromRecord({ ...sampleContact, legalForm: "121" })}
        onChangeForm={() => undefined}
        clientErrors={{}}
        serverIssues={[{ path: ["ico"], text: uiText("issue.ico.checksum") }]}
        bannerError={null}
        staleRevision
        duplicateIco={false}
        onReloadLatest={() => reloaded++}
        onOpenContactsSearch={() => undefined}
        onLookupAres={() => undefined}
        lookingUpAres={false}
        aresNotice={null}
        onSave={() => undefined}
        saving={false}
      />,
      within,
    );

    const text = allText(tree);
    expect(text).toContain("Joint-stock company (a.s.)");
    expect(
      Arr.map(findAll<{ value?: string }>(tree, "TextInput"), ({ props }) => props.value),
    ).toContain("121");
    expect(text).toContain("Reload");
    expect(text).toContain("Editing a contact does not change already issued documents.");

    const reloadBtn = Option.getOrUndefined(
      Arr.findFirst(findAll<{ onPress?: () => void }>(tree, "Pressable"), (p) =>
        Str.includes("Reload")(allText(p)),
      ),
    );
    reloadBtn?.props.onPress?.();
    expect(reloaded).toBe(1);
  });

  test("header actions expose Edit and Archive icon buttons and disable Archive while archiving", () => {
    let edited = 0;
    let archived = 0;
    const ready = hostTree(
      <ContactDetailActions
        archiving={false}
        onEdit={() => edited++}
        onArchive={() => archived++}
      />,
      within,
    );
    const buttons = findAll<{
      accessibilityLabel?: string;
      disabled?: boolean;
      onPress?: () => void;
    }>(ready, "Pressable");
    const editBtn = Option.getOrThrow(
      Arr.findFirst(buttons, (p) => p.props.accessibilityLabel === "Edit"),
    );
    const archiveBtn = Option.getOrThrow(
      Arr.findFirst(buttons, (p) => p.props.accessibilityLabel === "Archive"),
    );
    expect(archiveBtn.props.disabled).toBe(false);
    editBtn.props.onPress?.();
    archiveBtn.props.onPress?.();
    expect(edited).toBe(1);
    expect(archived).toBe(1);

    const busy = hostTree(
      <ContactDetailActions archiving onEdit={() => undefined} onArchive={() => undefined} />,
      within,
    );
    const busyArchive = Option.getOrThrow(
      Arr.findFirst(
        findAll<{ accessibilityLabel?: string; disabled?: boolean }>(busy, "Pressable"),
        (p) => p.props.accessibilityLabel === "Archive",
      ),
    );
    expect(busyArchive.props.disabled).toBe(true);
  });
});

describe("contact editor language override", () => {
  test("the language dropdown sets a locale or clears back to the workspace default", () => {
    const form = {
      ...emptyContactForm(),
      overrides: OverrideForm.set(OverrideForm.init({}), "language", "cs"),
    };
    const updates: Array<(prev: typeof form) => typeof form> = [];
    const tree = hostTree(
      <ContactEditorView
        isNew
        form={form}
        onChangeForm={(update) => updates.push(update)}
        clientErrors={{}}
        serverIssues={[]}
        bannerError={null}
        staleRevision={false}
        duplicateIco={false}
        onReloadLatest={() => undefined}
        onOpenContactsSearch={() => undefined}
        onLookupAres={() => undefined}
        lookingUpAres={false}
        aresNotice={null}
        onSave={() => undefined}
        saving={false}
      />,
      within,
    );
    type Press = { readonly testID?: string; readonly onPress?: () => void };
    const isTrigger = (node: ReactElement<Press>) => node.props.testID === "contact-language";
    const field = Arr.findLast(findAll<Press>(tree, View), (view) =>
      Arr.some(findAll<Press>(view, "Pressable"), isTrigger),
    ).pipe(Option.getOrThrow);
    const trigger = Arr.findFirst(findAll<Press>(field, "Pressable"), isTrigger);
    expect(Option.map(trigger, allText)).toEqual(Option.some("Čeština"));
    const press = (label: string) =>
      Arr.findFirst(findAll<Press>(field, "Pressable"), (row) =>
        Str.startsWith(label)(allText(row)),
      )
        .pipe(Option.getOrThrow)
        .props.onPress?.();

    press("Polski");
    press("Workspace default");
    const [pick, clear] = Arr.map(updates, (update) => update(form).overrides.current.language);
    expect(pick).toBe("pl");
    expect(clear).toBeUndefined();
    expect(updates).toHaveLength(2);
  });
});
