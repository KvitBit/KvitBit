import { describe, expect, test } from "bun:test";
import {
  account,
  asCaller,
  fixing,
  onboard,
  registry,
  runCore,
} from "@kvitbit/core/testing/scenarios";
import {
  Contacts,
  CurrencyCode,
  Documents,
  Expenses,
  IsoDate,
  RequestKey,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fn from "effect/Function";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import {
  executeImportBundle,
  IMPORT_PROVIDERS,
  inspectImportFiles,
  previewImportBundle,
} from "../../src/importers";

const ok = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) {
    throw new Error(`Expected import to succeed:\n${Cause.pretty(exit.cause)}`);
  }
  return exit.value;
};

const FAKTUROID_SUBJECTS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<subjects>
  <subject>
    <id>101</id>
    <type>customer</type>
    <name>Odběratel Fakturoid s.r.o.</name>
    <street>Vodičkova 12</street>
    <city>Praha</city>
    <zip>11000</zip>
    <country>CZ</country>
    <registration_no>25596641</registration_no>
    <vat_no>CZ25596641</vat_no>
    <email>fakturace@odberatel.cz</email>
    <currency>CZK</currency>
    <language>cz</language>
    <due>14</due>
  </subject>
  <subject>
    <id>202</id>
    <type>supplier</type>
    <name>Cloud Hosting a.s.</name>
    <registration_no>27074358</registration_no>
    <vat_no>CZ27074358</vat_no>
    <country>CZ</country>
    <email>billing@cloudhosting.cz</email>
  </subject>
</subjects>`;

const FAKTUROID_INVOICES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<invoices>
  <invoice>
    <id>1001</id>
    <document_type>invoice</document_type>
    <number>2025-0042</number>
    <status>paid</status>
    <subject_id>101</subject_id>
    <issued_on>2025-05-10</issued_on>
    <taxable_fulfillment_due>2025-05-10</taxable_fulfillment_due>
    <due_on>2025-05-24</due_on>
    <currency>CZK</currency>
    <language>cz</language>
    <vat_price_mode>without_vat</vat_price_mode>
    <payment_method>bank</payment_method>
    <variable_symbol>20250042</variable_symbol>
    <lines>
      <line>
        <name>Vývoj software</name>
        <quantity>10</quantity>
        <unit_name>hod</unit_name>
        <unit_price>1500</unit_price>
        <vat_rate>21</vat_rate>
      </line>
    </lines>
    <payments>
      <payment>
        <id>5001</id>
        <paid_on>2025-05-15</paid_on>
        <amount>18150</amount>
        <currency>CZK</currency>
      </payment>
    </payments>
  </invoice>
  <invoice>
    <id>1003</id>
    <document_type>correction</document_type>
    <number>2025-0043</number>
    <subject_id>101</subject_id>
    <issued_on>2025-05-20</issued_on>
    <due_on>2025-06-03</due_on>
    <currency>CZK</currency>
    <total>-1210</total>
  </invoice>
</invoices>`;

const FAKTUROID_EXPENSES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<expenses>
  <expense>
    <id>3001</id>
    <original_number>FV-2025-998</original_number>
    <subject_id>202</subject_id>
    <issued_on>2025-05-05</issued_on>
    <taxable_fulfillment_due>2025-05-05</taxable_fulfillment_due>
    <due_on>2025-05-19</due_on>
    <currency>CZK</currency>
    <total>2420</total>
    <lines>
      <line>
        <name>Managed Postgres</name>
        <unit_price>2000</unit_price>
        <vat_rate>21</vat_rate>
        <total_price_without_vat>2000</total_price_without_vat>
        <total_vat>420</total_vat>
      </line>
    </lines>
    <payments>
      <payment>
        <id>6001</id>
        <paid_on>2025-05-08</paid_on>
        <amount>2420</amount>
      </payment>
    </payments>
  </expense>
</expenses>`;

const POHODA_XML = `<?xml version="1.0" encoding="UTF-8"?>
<dat:dataPack xmlns:dat="http://www.stormware.cz/schema/version_2/data.xsd" xmlns:inv="http://www.stormware.cz/schema/version_2/invoice.xsd" xmlns:typ="http://www.stormware.cz/schema/version_2/type.xsd">
  <dat:dataPackItem id="1">
    <inv:invoice version="2.0">
      <inv:invoiceHeader>
        <inv:invoiceType>issuedInvoice</inv:invoiceType>
        <inv:number><typ:numberRequested>2025-1001</typ:numberRequested></inv:number>
        <inv:symVar>20251001</inv:symVar>
        <inv:date>2025-06-01</inv:date>
        <inv:dateTax>2025-06-01</inv:dateTax>
        <inv:dateDue>2025-06-15</inv:dateDue>
        <inv:partnerIdentity>
          <typ:address>
            <typ:company>Pohoda Klient s.r.o.</typ:company>
            <typ:city>Brno</typ:city>
            <typ:street>Česká 5</typ:street>
            <typ:zip>60200</typ:zip>
            <typ:ico>25596641</typ:ico>
            <typ:dic>CZ25596641</typ:dic>
          </typ:address>
        </inv:partnerIdentity>
      </inv:invoiceHeader>
      <inv:invoiceDetail>
        <inv:invoiceItem>
          <inv:text>Konzultace</inv:text>
          <inv:quantity>2</inv:quantity>
          <inv:unit>hod</inv:unit>
          <inv:rateVAT>high</inv:rateVAT>
          <inv:homeCurrency><typ:unitPrice>2000</typ:unitPrice></inv:homeCurrency>
        </inv:invoiceItem>
      </inv:invoiceDetail>
    </inv:invoice>
  </dat:dataPackItem>
</dat:dataPack>`;

const ISDOC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="http://isdoc.cz/namespace/2013" version="6.0.2">
  <DocumentType>1</DocumentType>
  <ID>ISDOC-2025-01</ID>
  <UUID>11111111-2222-3333-4444-555555555555</UUID>
  <IssueDate>2025-07-01</IssueDate>
  <TaxPointDate>2025-07-01</TaxPointDate>
  <LocalCurrencyCode>CZK</LocalCurrencyCode>
  <AccountingCustomerParty>
    <Party>
      <PartyIdentification><ID>25596641</ID></PartyIdentification>
      <PartyName><Name>ISDOC Buyer a.s.</Name></PartyName>
      <PostalAddress>
        <StreetName>Nádražní 10</StreetName>
        <CityName>Ostrava</CityName>
        <PostalZone>70200</PostalZone>
        <Country><IdentificationCode>CZ</IdentificationCode></Country>
      </PostalAddress>
      <PartyTaxScheme><CompanyID>CZ25596641</CompanyID></PartyTaxScheme>
    </Party>
  </AccountingCustomerParty>
  <InvoiceLines>
    <InvoiceLine>
      <InvoicedQuantity>1</InvoicedQuantity>
      <UnitPrice>5000</UnitPrice>
      <ClassifiedTaxCategory><Percent>21</Percent></ClassifiedTaxCategory>
      <Item><Description>Audit</Description></Item>
    </InvoiceLine>
  </InvoiceLines>
  <PaymentMeans><Payment><Details><PaymentDueDate>2025-07-15</PaymentDueDate><VariableSymbol>202501</VariableSymbol></Details></Payment></PaymentMeans>
</Invoice>`;

describe("export-only provider importers", () => {
  test("catalog lists all 6 Czech providers plus other", () => {
    expect(EffectArray.map(IMPORT_PROVIDERS, (p) => p.id)).toEqual([
      "fakturoid",
      "idoklad",
      "vyfakturuj",
      "mpohoda",
      "superfaktura",
      "fakturaonline",
      "other",
    ]);
  });

  test("detects lossy Fakturoid Invoices CSV and emits warning dialog payload", () => {
    const csv = "Číslo;Odběratel;Splatnost;Celkem\n2025-001;Acme;2025-05-24;12100";
    const inspected = inspectImportFiles({
      provider: "fakturoid",
      files: [{ name: "fakturoid-faktury-2025.csv", content: csv }],
    });
    expect(inspected.detectedFiles[0]?.lossy).toBe(true);
    expect(inspected.lossyWarnings.length).toBe(1);
    expect(inspected.lossyWarnings[0]?.missing.length).toBeGreaterThan(0);
  });

  test("parses Pohoda XML, ISDOC XML, CSV Contacts, and vCard (.vcf)", () => {
    const inspected = inspectImportFiles({
      provider: "other",
      files: [
        { name: "pohoda.xml", content: POHODA_XML },
        { name: "inv.isdoc", content: ISDOC_XML },
        { name: "contacts.csv", content: "name;ico;email\nNovák s.r.o.;12345678;info@novak.cz" },
        {
          name: "addressbook.vcf",
          content:
            "BEGIN:VCARD\nFN:Jan Svoboda\nORG:Svoboda Studio\nEMAIL:jan@svoboda.cz\nEND:VCARD",
        },
      ],
    });

    expect(EffectArray.map(inspected.bundle.documents, (d) => d.number)).toEqual([
      "2025-1001",
      "ISDOC-2025-01",
    ]);
    expect(inspected.bundle.contacts.length).toBe(4);
    expect(EffectArray.map(inspected.detectedFiles, (f) => f.format)).toEqual([
      "pohoda_xml",
      "isdoc_xml",
      "contacts_csv",
      "vcard",
    ]);
  });

  test("previews and idempotently executes a Fakturoid XML bundle against @kvitbit/core", async () => {
    const inspected = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "kontakty.xml", content: FAKTUROID_SUBJECTS_XML },
        { name: "faktury.xml", content: FAKTUROID_INVOICES_XML },
        { name: "naklady.xml", content: FAKTUROID_EXPENSES_XML },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const preview = yield* previewImportBundle({
                caller: owner,
                bundle: inspected.bundle,
              });
              const first = yield* executeImportBundle({
                caller: owner,
                bundle: inspected.bundle,
              });
              const second = yield* executeImportBundle({
                caller: owner,
                bundle: inspected.bundle,
              });
              const docs = yield* Effect.flatMap(Documents, (d) => d.list(owner, {}));
              const exps = yield* Effect.flatMap(Expenses, (e) => e.list(owner, {}));
              return { preview, first, second, docs, exps };
            }),
          );
        }),
        { registry, fixings: [fixing({ date: "2025-05-10", eur: "25.10" })] },
      ),
    );

    expect(outcome.preview.contactsTotal).toBe(2);
    expect(outcome.preview.contactsMatchedByIco).toBe(1);
    expect(outcome.preview.invoicesCount).toBe(1);
    expect(outcome.preview.expensesCount).toBe(1);
    expect(
      EffectArray.some(outcome.preview.warnings, (w) => w.code === "document.unsupported_type"),
    ).toBe(true);

    expect(outcome.first.documentsImported).toBe(1);
    expect(outcome.first.paymentsImported).toBe(2);
    expect(outcome.first.expensesImported).toBe(1);
    expect(outcome.docs.items.length).toBe(1);
    expect(outcome.exps.items.length).toBe(1);
    expect(outcome.second.documentsImported).toBe(1);
  });

  test("invalid rows do not abort a mixed export or count as imported on retry", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "contacts.xml",
          content: Str.replace(
            FAKTUROID_SUBJECTS_XML,
            "<subjects>",
            `<subjects>
          <subject><id>99</id><name>Foreign supplier</name><registration_no>GB12345</registration_no></subject>`,
          ),
        },
        {
          name: "bad-invoice.xml",
          content: Fn.pipe(
            FAKTUROID_INVOICES_XML,
            Str.replace("1001", "1000"),
            Str.replace("2025-0042", "bad"),
            Str.replace("20250042", "not-digits"),
          ),
        },
        { name: "invoices.xml", content: FAKTUROID_INVOICES_XML },
        {
          name: "bad-expense.xml",
          content: Str.replace(
            Str.replace(FAKTUROID_EXPENSES_XML, "3001", "3000"),
            "<total>2420",
            "<total>2000",
          ),
        },
        {
          name: "missing-supplier.xml",
          content: Str.replace(
            Str.replace(FAKTUROID_EXPENSES_XML, "3001", "2999"),
            "<subject_id>202",
            "<subject_id>99",
          ),
        },
        { name: "expenses.xml", content: FAKTUROID_EXPENSES_XML },
      ],
    });
    const results = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const input = {
                caller: owner,
                bundle,
                include: { contacts: true, documents: true, expenses: true, payments: false },
              };
              const preview = yield* previewImportBundle(input);
              expect(preview.contactsTotal).toBe(3);
              return [yield* executeImportBundle(input), yield* executeImportBundle(input)];
            }),
          );
        }),
        { registry },
      ),
    );
    for (const result of results) {
      expect(result.contactsImported).toBe(2);
      expect(result.documentsImported).toBe(1);
      expect(result.expensesImported).toBe(1);
      expect(result.paymentsImported).toBe(0);
      expect(
        Fn.pipe(
          result.warnings,
          EffectArray.filter((w) => w.code === "import.invalid"),
          EffectArray.map((w) => w.externalId),
        ),
      ).toEqual(["99", "1000", "3000", "2999"]);
    }
  });

  test("correcting a rejected supplier imports all its deferred expenses exactly once", async () => {
    const bundleFor = (registration: string) =>
      inspectImportFiles({
        provider: "fakturoid",
        files: [
          {
            name: "contacts.xml",
            content: Str.replace(FAKTUROID_SUBJECTS_XML, "27074358", registration),
          },
          {
            name: "manual.xml",
            content: Str.replace(
              FAKTUROID_EXPENSES_XML,
              "<subject_id>",
              "<supplier_name>Cloud Hosting</supplier_name><subject_id>",
            ),
          },
          {
            name: "linked.xml",
            content: Fn.pipe(
              FAKTUROID_EXPENSES_XML,
              Str.replace("3001", "3002"),
              Str.replace("FV-2025-998", "FV-2025-999"),
            ),
          },
        ],
      }).bundle;
    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const run = (registration: string) =>
                executeImportBundle({
                  caller: owner,
                  bundle: bundleFor(registration),
                  include: { contacts: true, documents: true, expenses: true, payments: false },
                });
              const first = yield* run("GB12345");
              const corrected = yield* run("27074358");
              yield* run("27074358");
              const expenses = yield* (yield* Expenses).list(owner, {});
              return { first, corrected, expenses };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(outcome.first.expensesImported).toBe(0);
    expect(outcome.corrected.expensesImported).toBe(2);
    expect(EffectArray.map(outcome.expenses.items, (row) => row.supplierDocumentNumber)).toEqual(
      expect.arrayContaining(["FV-2025-998", "FV-2025-999"]),
    );
    expect(outcome.expenses.items).toHaveLength(2);
  });

  test("Fakturoid keeps foreign registrations out of IČO matching and uses VAT summary amounts", () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "subjects.xml",
          content: `<subjects><subject>
          <id>7</id><name>Example</name><country>DE</country>
          <registration_no>HRB42</registration_no><private_note>Original</private_note>
        </subject></subjects>`,
        },
        {
          name: "expenses.xml",
          content: `<expenses><expense>
          <id>8</id><issued_on>2025-01-02</issued_on><total>298</total>
          <supplier_name>Example</supplier_name><supplier_country>DE</supplier_country>
          <supplier_registration_no>HRB42</supplier_registration_no>
          <lines><line><quantity>2</quantity><unit_price>100</unit_price><vat_rate>21</vat_rate></line>
          <line><unit_price>50</unit_price><vat_rate>12</vat_rate></line></lines>
          <vat_summary>
            <item><vat_rate>21</vat_rate><price>200</price><vat>42</vat><native_price>5000</native_price></item>
            <item><vat_rate>12</vat_rate><price>50</price><vat>6</vat></item>
          </vat_summary>
        </expense></expenses>`,
        },
      ],
    });
    expect(bundle.contacts[0]?.ico).toBeNull();
    expect(bundle.contacts[0]?.note).toBe("Original\nRegistration number (DE): HRB42");
    expect(bundle.expenses[0]?.supplierManual?.ico).toBeNull();
    expect(bundle.expenses[0]?.note).toBe("Registration number (DE): HRB42");
    expect(bundle.expenses[0]?.vatLines).toEqual([
      { treatment: "standard", base: "200", vat: "42" },
      { treatment: "reduced", base: "50", vat: "6" },
    ]);
  });

  test("replays previous Fakturoid writes and finishes pending rows without masking changed input", async () => {
    const contacts = (country: string) => `<subjects><subject><id>177</id><name>Example</name>
      <country>${country}</country><registration_no>27074358</registration_no></subject></subjects>`;
    const line =
      "<line><unit_price>100</unit_price><vat_rate>21</vat_rate><total_vat>21</total_vat></line>";
    const summary =
      "<vat_summary><item><price>200</price><vat>42</vat><vat_rate>21</vat_rate></item></vat_summary>";
    const expense = (
      id: string,
      extra: string,
    ) => `<expense><id>${id}</id><original_number>${id}</original_number>
      <supplier_name>Example</supplier_name><issued_on>2025-01-02</issued_on><total>242</total>
      <lines>${line}${line}</lines>${extra}</expense>`;
    const inspect = (xml: string) =>
      inspectImportFiles({
        provider: "fakturoid",
        files: [
          { name: "contacts.xml", content: contacts("DE") },
          { name: "expenses.xml", content: `<expenses>${xml}</expenses>` },
        ],
      }).bundle;
    const previous = inspect(expense("801", ""));
    const seed = {
      ...previous,
      contacts: EffectArray.map(previous.contacts, (contact) => ({
        ...contact,
        ico: "27074358",
        note: null,
      })),
    };
    const current = inspect(expense("801", summary) + expense("802", summary));
    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const run = (bundle: typeof current) =>
                executeImportBundle({ caller: owner, bundle });
              const first = yield* run(seed);
              const retry = yield* run(current);
              const changed = yield* Effect.flip(
                run(inspect(expense("801", `${summary}<private_note>Changed</private_note>`))),
              );
              const rows = yield* (yield* Expenses).list(owner, {});
              const changedVat = yield* Effect.flip(
                run(inspect(expense("801", Str.replace(summary, "<vat_rate>21", "<vat_rate>12")))),
              );
              return { first, retry, changed, changedVat, rows };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(outcome.retry.contactIdMap.get("177")).toBe(outcome.first.contactIdMap.get("177"));
    expect(outcome.retry.expensesImported).toBe(2);
    expect(outcome.rows.items).toHaveLength(2);
    expect(outcome.changedVat).toMatchObject({ _tag: "Conflict", reason: "idempotency_mismatch" });
    expect(outcome.changed).toMatchObject({ _tag: "Conflict", reason: "idempotency_mismatch" });
  });

  test("legacy aliases reuse a verified foreign contact but never a different country", async () => {
    const subject = (id: string, country: string) => `<subject><id>${id}</id><name>Example</name>
      <country>${country}</country><registration_no>27074358</registration_no></subject>`;
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "contacts.xml",
          content: `<subjects>${subject("a", "DE")}${subject("b", "DE")}${subject("c", "AT")}</subjects>`,
        },
      ],
    });
    const result = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const original = yield* (yield* Contacts).save(owner, {
                name: "Example",
                ico: "27074358",
                address: { country: "DE" },
              });
              const retry = yield* executeImportBundle({ caller: owner, bundle });
              return { original, retry };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(result.retry.contactIdMap.get("a")).toBe(result.original.id);
    expect(result.retry.contactIdMap.get("b")).toBe(result.original.id);
    expect(result.retry.contactIdMap.get("c")).not.toBe(result.original.id);
    expect(result.retry.contactsImported).toBe(3);
  });

  for (const previous of ["invoice", "expense", "neither"]) {
    test(`foreign trading names need a matching historical request (saved ${previous})`, async () => {
      const { bundle } = inspectImportFiles({
        provider: "fakturoid",
        files: [
          {
            name: "contacts.xml",
            content: `<subjects><subject><id>b</id><name>Trading Name</name>
          <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
          },
          {
            name: "invoices.xml",
            content: `<invoices><invoice><id>101</id><number>2025-0001</number>
          <subject_id>b</subject_id><issued_on>2025-01-02</issued_on><currency>CZK</currency>
          <lines><line><name>Service</name><quantity>1</quantity><unit_price>100</unit_price>
          <vat_rate>21</vat_rate></line></lines></invoice></invoices>`,
          },
          {
            name: "expenses.xml",
            content: `<expenses><expense><id>301</id><subject_id>b</subject_id>
          <supplier_name>Trading Name</supplier_name><issued_on>2025-01-02</issued_on>
          <currency>CZK</currency><total>100</total></expense></expenses>`,
          },
        ],
      });
      const result = ok(
        await runCore(
          account(),
          Effect.gen(function* () {
            const { owner } = yield* onboard(account(), "vat_payer");
            return yield* asCaller(
              owner,
              Effect.gen(function* () {
                const contacts = yield* Contacts;
                const documents = yield* Documents;
                const expenses = yield* Expenses;
                const original = yield* contacts.save(owner, {
                  name: "Legal Name",
                  ico: "27074358",
                  address: { country: "DE" },
                });
                // Recreate the pre-upgrade runner: IČO match without a contact request, and
                // invoices persisted via `Documents.issue` before `Documents.importHistorical`.
                if (previous === "invoice") {
                  yield* documents.issue(
                    owner,
                    {
                      input: {
                        kind: "invoice",
                        contact: original.id,
                        lines: [
                          {
                            description: "Service",
                            quantity: BigDecimal.fromStringUnsafe("1"),
                            unit: undefined,
                            unitPrice: BigDecimal.fromStringUnsafe("100"),
                            vat: "standard",
                          },
                        ],
                        currency: CurrencyCode.make("CZK"),
                        issuedOn: IsoDate.make("2025-01-02"),
                        taxableSupplyOn: undefined,
                        due: { on: IsoDate.make("2025-01-02") },
                        language: undefined,
                        pricesIncludeVat: false,
                        variableSymbol: undefined,
                        orderNumber: undefined,
                        note: undefined,
                        paymentMethod: undefined,
                        fx: undefined,
                      },
                    },
                    { requestKey: RequestKey.make("import:fakturoid:document:101") },
                  );
                } else {
                  yield* executeImportBundle({
                    caller: owner,
                    bundle: {
                      ...bundle,
                      contacts: EffectArray.map(bundle.contacts, (contact) => ({
                        ...contact,
                        ico: "27074358",
                      })),
                      documents: [],
                      expenses: previous === "expense" ? bundle.expenses : [],
                    },
                  });
                }
                // Name collisions with the same digits must not hide the exact active IČO lookup.
                for (let index = 0; index < 10; index += 1) {
                  yield* contacts.save(owner, { name: `A reference ${index} (27074358)` });
                  yield* contacts.save(owner, { name: `Z reference ${index} (27074358)` });
                }
                const beforeDocs = yield* documents.list(owner, {});
                const beforeExpenses = yield* expenses.list(owner, {});
                let searched = false;
                let lookedUpByIco = false;
                const retry = yield* executeImportBundle({ caller: owner, bundle }).pipe(
                  Effect.provideService(Contacts, {
                    ...contacts,
                    findByIco: (...args) => {
                      lookedUpByIco = true;
                      return contacts.findByIco(...args);
                    },
                    search: (...args) => {
                      searched = true;
                      return contacts.search(...args);
                    },
                  }),
                );
                return {
                  searched,
                  lookedUpByIco,
                  original,
                  retry,
                  beforeDocs,
                  beforeExpenses,
                  contacts: yield* contacts.search(owner, { limit: 50 }),
                  docs: yield* documents.list(owner, {}),
                  expenses: yield* expenses.list(owner, {}),
                };
              }),
            );
          }),
          { registry },
        ),
      );
      expect(result.retry.warnings).toEqual([]);
      expect(result.lookedUpByIco).toBe(true);
      expect(result.searched).toBe(false);
      expect(result.retry.contactIdMap.get("b") === result.original.id).toBe(
        previous !== "neither",
      );
      expect(
        EffectArray.filter(result.contacts.items, (item) => item.address.country === "DE"),
      ).toHaveLength(previous === "neither" ? 2 : 1);
      expect(result.docs.items).toHaveLength(1);
      expect(result.docs.items[0]?.number).toBe("2025-0001");
      expect(result.expenses.items).toHaveLength(1);
      expect(EffectArray.map(result.docs.items, (row) => row.id)).toEqual(
        expect.arrayContaining(EffectArray.map(result.beforeDocs.items, (row) => row.id)),
      );
      expect(EffectArray.map(result.expenses.items, (row) => row.id)).toEqual(
        expect.arrayContaining(EffectArray.map(result.beforeExpenses.items, (row) => row.id)),
      );
    });
  }

  test("manual supplier replay reuses the saved expense and expiry cannot create another", async () => {
    const inspect = (country: string) =>
      inspectImportFiles({
        provider: "fakturoid",
        files: [
          {
            name: "expenses.xml",
            content: `<expenses><expense><id>85</id><supplier_name>Example</supplier_name>
        <supplier_registration_no>27074358</supplier_registration_no><supplier_country>${country}</supplier_country>
        <issued_on>2025-01-02</issued_on><total>100</total></expense></expenses>`,
          },
        ],
      }).bundle;
    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const expenses = yield* Expenses;
              const run = (country: string) =>
                executeImportBundle({ caller: owner, bundle: inspect(country) });
              const now = yield* Clock.currentTimeMillis;
              yield* run("CZ");
              const original = yield* expenses.list(owner, {});
              const replay = yield* run("DE");
              const expired = yield* Effect.flip(
                run("DE").pipe(
                  Effect.provideService(Expenses, {
                    ...expenses,
                    record: (...args) =>
                      expenses
                        .record(...args)
                        .pipe(Effect.tapError(() => TestClock.setTime(now + 86_400_000))),
                  }),
                ),
              );
              return { original, replay, expired, after: yield* expenses.list(owner, {}) };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(outcome.replay.expensesImported).toBe(1);
    expect(outcome.expired).toMatchObject({ _tag: "Conflict", reason: "idempotency_mismatch" });
    expect(outcome.after.items).toHaveLength(1);
    expect(outcome.after.items[0]?.id).toBe(outcome.original.items[0]?.id);
  });

  test("foreign alias lookup rejects changed line data and mid-probe expiry without duplicating contacts or invoices", async () => {
    const bundleFor = (unitPrice: string) =>
      inspectImportFiles({
        provider: "fakturoid",
        files: [
          {
            name: "contacts.xml",
            content: `<subjects><subject><id>b</id><name>Trading Name</name>
          <registration_no>27074358</registration_no><country>DE</country></subject></subjects>`,
          },
          {
            name: "invoices.xml",
            content: `<invoices><invoice><id>101</id><number>2025-0001</number>
          <subject_id>b</subject_id><issued_on>2025-01-02</issued_on><currency>CZK</currency>
          <lines><line><name>Service</name><quantity>1</quantity><unit_price>${unitPrice}</unit_price>
          <vat_rate>21</vat_rate></line></lines></invoice></invoices>`,
          },
        ],
      }).bundle;

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const documents = yield* Documents;
              const now = yield* Clock.currentTimeMillis;
              const original = yield* contacts.save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              yield* documents.issue(
                owner,
                {
                  input: {
                    kind: "invoice",
                    contact: original.id,
                    lines: [
                      {
                        description: "Service",
                        quantity: BigDecimal.fromStringUnsafe("1"),
                        unit: undefined,
                        unitPrice: BigDecimal.fromStringUnsafe("100"),
                        vat: "standard",
                      },
                    ],
                    currency: CurrencyCode.make("CZK"),
                    issuedOn: IsoDate.make("2025-01-02"),
                    taxableSupplyOn: undefined,
                    due: { on: IsoDate.make("2025-01-02") },
                    language: undefined,
                    pricesIncludeVat: false,
                    variableSymbol: undefined,
                    orderNumber: undefined,
                    note: undefined,
                    paymentMethod: undefined,
                    fx: undefined,
                  },
                },
                { requestKey: RequestKey.make("import:fakturoid:document:101") },
              );

              const changedLines = yield* Effect.flip(
                executeImportBundle({ caller: owner, bundle: bundleFor("200") }),
              );
              const contactsAfterChanged = yield* contacts.search(owner, { limit: 50 });

              const expiredBetweenProbes = yield* Effect.flip(
                executeImportBundle({ caller: owner, bundle: bundleFor("100") }).pipe(
                  Effect.provideService(Documents, {
                    ...documents,
                    importHistorical: (...args) =>
                      documents
                        .importHistorical(...args)
                        .pipe(Effect.tapError(() => TestClock.setTime(now + 86_400_000))),
                  }),
                ),
              );
              const contactsAfterExpiry = yield* contacts.search(owner, { limit: 50 });
              const docsAfterExpiry = yield* documents.list(owner, {});
              return {
                changedLines,
                contactsAfterChanged,
                expiredBetweenProbes,
                contactsAfterExpiry,
                docsAfterExpiry,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.changedLines).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
    expect(
      EffectArray.filter(
        outcome.contactsAfterChanged.items,
        (item) => item.address.country === "DE",
      ),
    ).toHaveLength(1);
    expect(outcome.expiredBetweenProbes).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
    expect(
      EffectArray.filter(
        outcome.contactsAfterExpiry.items,
        (item) => item.address.country === "DE",
      ),
    ).toHaveLength(1);
    expect(outcome.docsAfterExpiry.items).toHaveLength(1);
  });

  test("completed legacy imports reject changed numbers and cancellation state on retry", async () => {
    const proformaBundle = (id: string, number: string, status: "open" | "cancelled") =>
      inspectImportFiles({
        provider: "fakturoid",
        files: [
          {
            name: "contacts.xml",
            content: `<subjects><subject><id>c1</id><name>Czech Buyer</name>
          <registration_no>27074358</registration_no><country>CZ</country></subject></subjects>`,
          },
          {
            name: "invoices.xml",
            content: `<invoices><invoice><id>${id}</id><document_type>proforma</document_type>
          <number>${number}</number><status>${status}</status><subject_id>c1</subject_id>
          <issued_on>2025-01-02</issued_on><currency>CZK</currency>
          <lines><line><name>Deposit</name><quantity>1</quantity><unit_price>100</unit_price>
          <vat_rate>21</vat_rate></line></lines></invoice></invoices>`,
          },
        ],
      }).bundle;

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const documents = yield* Documents;
              const buyer = yield* contacts.save(owner, {
                name: "Czech Buyer",
                ico: "27074358",
                address: { country: "CZ" },
              });
              const seedLegacy = (id: string, number: string, cancel: boolean) =>
                Effect.gen(function* () {
                  const issued = yield* documents.issue(
                    owner,
                    {
                      input: {
                        kind: "proforma",
                        contact: buyer.id,
                        lines: [
                          {
                            description: "Deposit",
                            quantity: BigDecimal.fromStringUnsafe("1"),
                            unit: undefined,
                            unitPrice: BigDecimal.fromStringUnsafe("100"),
                            vat: "standard",
                          },
                        ],
                        currency: CurrencyCode.make("CZK"),
                        issuedOn: IsoDate.make("2025-01-02"),
                        taxableSupplyOn: undefined,
                        due: { on: IsoDate.make("2025-01-02") },
                        language: undefined,
                        pricesIncludeVat: false,
                        variableSymbol: undefined,
                        orderNumber: undefined,
                        note: undefined,
                        paymentMethod: undefined,
                        fx: undefined,
                      },
                    },
                    { requestKey: RequestKey.make(`import:fakturoid:document:${id}`) },
                  );
                  const renamed = yield* documents.edit(
                    owner,
                    issued.id,
                    { number },
                    issued.revision,
                  );
                  if (cancel) {
                    yield* documents.cancel(
                      owner,
                      renamed.id,
                      {
                        reason: "Imported as cancelled from fakturoid",
                        on: IsoDate.make("2025-01-02"),
                      },
                      { requestKey: RequestKey.make(`import:fakturoid:cancel:${id}`) },
                    );
                  }
                  return renamed.id;
                });

              const openId = yield* seedLegacy("201", "HIST-101", false);
              const cancelledId = yield* seedLegacy("202", "HIST-102", true);

              const renumberConflict = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: proformaBundle("201", "HIST-CHANGED", "open"),
                }),
              );
              const openAfter = yield* documents.get(owner, openId);

              const reopenConflict = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: proformaBundle("202", "HIST-102", "open"),
                }),
              );
              const cancelledAfter = yield* documents.get(owner, cancelledId);

              return { renumberConflict, openAfter, reopenConflict, cancelledAfter };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.renumberConflict).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
    expect(outcome.openAfter.number).toBe("HIST-101");
    expect(outcome.reopenConflict).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
    expect(outcome.cancelledAfter.status).toBe("cancelled");
  });

  test("identical retry replays a saved alias contact, retains probed expense/document replays across expiry, and validates duplicate external IDs", async () => {
    const contactFile = {
      name: "contacts.xml",
      content: `<subjects><subject><id>b</id><name>Trading Name</name>
        <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
    };
    const invoiceFile = (price: string) => ({
      name: `invoices-${price}.xml`,
      content: `<invoices><invoice><id>101</id><number>2025-0001</number><subject_id>b</subject_id>
        <issued_on>2025-01-02</issued_on><currency>CZK</currency><lines><line><name>Service</name>
        <quantity>1</quantity><unit_price>${price}</unit_price><vat_rate>21</vat_rate></line></lines>
        </invoice></invoices>`,
    });
    const expenseFile = {
      name: "expenses.xml",
      content: `<expenses><expense><id>301</id><subject_id>b</subject_id>
        <supplier_name>Trading Name</supplier_name><issued_on>2025-01-02</issued_on>
        <currency>CZK</currency><total>100</total>
        <payments><payment><id>p301</id><paid_on>2025-01-03</paid_on><amount>100</amount></payment></payments>
        </expense></expenses>`,
    };
    const inspect = (...files: Array<typeof contactFile>) =>
      inspectImportFiles({ provider: "fakturoid", files: [contactFile, ...files] }).bundle;
    const assumePreviousIco = (bundle: ReturnType<typeof inspect>) => ({
      ...bundle,
      contacts: EffectArray.map(bundle.contacts, (row) => ({ ...row, ico: "27074358" })),
    });

    const aliasRetry = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const original = yield* contacts.save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const bundle = inspect(invoiceFile("100"));
              const first = yield* executeImportBundle({ caller: owner, bundle });
              yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: original.revision,
                name: "Trading Name",
              });
              const contactsOnly = yield* executeImportBundle({
                caller: owner,
                bundle,
                include: { contacts: true, documents: false, expenses: false, payments: false },
              });
              const retry = yield* executeImportBundle({ caller: owner, bundle });
              const docs = yield* (yield* Documents).list(owner, {});
              return { original, first, contactsOnly, retry, docs };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(aliasRetry.first.contactIdMap.get("b")).not.toBe(aliasRetry.original.id);
    expect(aliasRetry.contactsOnly.contactIdMap.get("b")).toBe(
      aliasRetry.first.contactIdMap.get("b"),
    );
    expect(aliasRetry.retry.contactIdMap.get("b")).toBe(aliasRetry.first.contactIdMap.get("b"));
    expect(aliasRetry.retry.documentsImported).toBe(1);
    expect(aliasRetry.docs.items).toHaveLength(1);

    const expenseExpiry = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const original = yield* (yield* Contacts).save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const bundle = inspect(expenseFile);
              yield* executeImportBundle({
                caller: owner,
                bundle: assumePreviousIco(bundle),
                include: { contacts: true, documents: false, expenses: true, payments: false },
              });
              const expenses = yield* Expenses;
              const before = yield* expenses.list(owner, {});
              const now = yield* Clock.currentTimeMillis;
              let calls = 0;
              const retry = yield* executeImportBundle({ caller: owner, bundle }).pipe(
                Effect.provideService(Expenses, {
                  ...expenses,
                  record: (...args) =>
                    expenses
                      .record(...args)
                      .pipe(
                        Effect.tap(() =>
                          ++calls === 1 ? TestClock.setTime(now + 86_400_000) : Effect.void,
                        ),
                      ),
                }),
              );
              const rows = yield* expenses.list(owner, {});
              return { original, retry, calls, before, rows };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(expenseExpiry.retry.contactIdMap.get("b")).toBe(expenseExpiry.original.id);
    expect(expenseExpiry.retry.expensesImported).toBe(1);
    expect(expenseExpiry.retry.paymentsImported).toBe(1);
    expect(expenseExpiry.calls).toBe(1);
    expect(expenseExpiry.rows.items).toHaveLength(1);
    expect(expenseExpiry.rows.items[0]?.id).toBe(expenseExpiry.before.items[0]?.id);
    expect(expenseExpiry.rows.items[0]?.settlement).toBe("paid");

    const duplicateExternalId = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              yield* (yield* Contacts).save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              yield* executeImportBundle({
                caller: owner,
                bundle: assumePreviousIco(inspect(invoiceFile("100"))),
              });
              return yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: inspect(invoiceFile("100"), invoiceFile("200")),
                }),
              );
            }),
          );
        }),
        { registry },
      ),
    );
    expect(duplicateExternalId).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });

    const documentExpiry = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const original = yield* (yield* Contacts).save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const bundle = inspect(invoiceFile("100"));
              yield* executeImportBundle({ caller: owner, bundle: assumePreviousIco(bundle) });
              const documents = yield* Documents;
              const before = yield* documents.list(owner, {});
              const now = yield* Clock.currentTimeMillis;
              let calls = 0;
              const retry = yield* executeImportBundle({ caller: owner, bundle }).pipe(
                Effect.provideService(Documents, {
                  ...documents,
                  importHistorical: (...args) =>
                    documents
                      .importHistorical(...args)
                      .pipe(
                        Effect.tap(() =>
                          ++calls === 1 ? TestClock.setTime(now + 86_400_000) : Effect.void,
                        ),
                      ),
                }),
              );
              const after = yield* documents.list(owner, {});
              return { original, retry, calls, before, after };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(documentExpiry.retry.contactIdMap.get("b")).toBe(documentExpiry.original.id);
    expect(documentExpiry.retry.documentsImported).toBe(1);
    expect(documentExpiry.calls).toBe(1);
    expect(EffectArray.map(documentExpiry.after.items, (row) => row.id)).toEqual(
      EffectArray.map(documentExpiry.before.items, (row) => row.id),
    );
  });

  test("pre-upgrade invoice and expense replays survive an intervening contacts-only alias save while new rows use the alias", async () => {
    const contactFile = {
      name: "contacts.xml",
      content: `<subjects><subject><id>b</id><name>Trading Name</name>
        <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
    };
    const invoiceXml = (id: string, number: string, price: string) =>
      `<invoice><id>${id}</id><number>${number}</number><subject_id>b</subject_id>
        <issued_on>2025-01-02</issued_on><currency>CZK</currency><lines><line><name>Service</name>
        <quantity>1</quantity><unit_price>${price}</unit_price><vat_rate>21</vat_rate></line></lines>
        </invoice>`;
    const expenseFile = {
      name: "expenses.xml",
      content: `<expenses><expense><id>301</id><subject_id>b</subject_id>
        <supplier_name>Trading Name</supplier_name><issued_on>2025-01-02</issued_on>
        <currency>CZK</currency><total>100</total></expense></expenses>`,
    };
    const inspect = (invoices: string, includeExpense = true) =>
      inspectImportFiles({
        provider: "fakturoid",
        files: [
          contactFile,
          { name: "invoices.xml", content: `<invoices>${invoices}</invoices>` },
          ...(includeExpense ? [expenseFile] : []),
        ],
      }).bundle;

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const documents = yield* Documents;
              const expenses = yield* Expenses;
              const original = yield* contacts.save(owner, {
                name: "Trading Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              // Seed pre-upgrade invoice (Documents.issue + number edit) and expense under original IČO contact.
              const legacyDoc = yield* documents.issue(
                owner,
                {
                  input: {
                    kind: "invoice",
                    contact: original.id,
                    lines: [
                      {
                        description: "Service",
                        quantity: BigDecimal.fromStringUnsafe("1"),
                        unit: undefined,
                        unitPrice: BigDecimal.fromStringUnsafe("100"),
                        vat: "standard",
                      },
                    ],
                    currency: CurrencyCode.make("CZK"),
                    issuedOn: IsoDate.make("2025-01-02"),
                    taxableSupplyOn: undefined,
                    due: { on: IsoDate.make("2025-01-02") },
                    language: undefined,
                    pricesIncludeVat: false,
                    variableSymbol: undefined,
                    orderNumber: undefined,
                    note: undefined,
                    paymentMethod: undefined,
                    fx: undefined,
                  },
                },
                { requestKey: RequestKey.make("import:fakturoid:document:101") },
              );
              yield* documents.edit(
                owner,
                legacyDoc.id,
                { number: "2025-0001" },
                legacyDoc.revision,
              );
              const legacyExp = yield* expenses.record(
                owner,
                {
                  status: "complete",
                  supplier: { contact: original.id },
                  supplierDocumentNumber: undefined,
                  issuedOn: IsoDate.make("2025-01-02"),
                  taxableSupplyOn: undefined,
                  dueOn: undefined,
                  currency: CurrencyCode.make("CZK"),
                  total: BigDecimal.fromStringUnsafe("100"),
                  vat: undefined,
                  tags: [],
                  note: undefined,
                },
                { requestKey: RequestKey.make("import:fakturoid:expense:301") },
              );

              // Rename original, run contacts-only import to save a separate alias, then restore original name.
              const renamed = yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: original.revision,
                name: "Legal Name",
              });
              const contactsOnly = yield* executeImportBundle({
                caller: owner,
                bundle: inspect(invoiceXml("101", "2025-0001", "100")),
                include: { contacts: true, documents: false, expenses: false, payments: false },
              });
              yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: renamed.revision,
                name: "Trading Name",
              });

              const retry = yield* executeImportBundle({
                caller: owner,
                bundle: inspect(
                  invoiceXml("101", "2025-0001", "100") + invoiceXml("102", "2025-0002", "250"),
                ),
              });
              const changedConflict = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: inspect(invoiceXml("101", "2025-0001", "999"), false),
                }),
              );
              const docs = yield* documents.list(owner, {});
              const exps = yield* expenses.list(owner, {});
              return {
                original,
                legacyDoc,
                legacyExp,
                contactsOnly,
                retry,
                changedConflict,
                docs,
                exps,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    const aliasId = outcome.contactsOnly.contactIdMap.get("b");
    expect(aliasId).toBeDefined();
    expect(aliasId).not.toBe(outcome.original.id);
    expect(outcome.retry.contactIdMap.get("b")).toBe(aliasId);
    expect(outcome.retry.documentsImported).toBe(2);
    expect(outcome.retry.expensesImported).toBe(1);
    expect(outcome.docs.items).toHaveLength(2);
    const replayedDocs = EffectArray.filter(
      outcome.docs.items,
      (row) => row.id === outcome.legacyDoc.id,
    );
    const newDocs = EffectArray.filter(
      outcome.docs.items,
      (row) => row.id !== outcome.legacyDoc.id,
    );
    expect(replayedDocs[0]?.contact.id).toBe(outcome.original.id);
    expect(newDocs[0]?.contact.id).toBe(aliasId);
    expect(EffectArray.map(outcome.exps.items, (row) => row.id)).toEqual([outcome.legacyExp.id]);
    expect(outcome.changedConflict).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
  });

  test("scoped callers replay historical documents after alias save, duplicate contact IDs clear stale candidates, and changed/expired legacy expenses fail safely", async () => {
    const contactFile = {
      name: "contacts.xml",
      content: `<subjects><subject><id>b</id><name>Trading Name</name>
        <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
    };
    const invoiceFile = {
      name: "invoices.xml",
      content: `<invoices><invoice><id>101</id><number>2025-0001</number><subject_id>b</subject_id>
        <issued_on>2025-01-02</issued_on><currency>CZK</currency><lines><line><name>Service</name>
        <quantity>1</quantity><unit_price>100</unit_price><vat_rate>21</vat_rate></line></lines>
        </invoice></invoices>`,
    };
    const expenseFile = (total: string) => ({
      name: "expenses.xml",
      content: `<expenses><expense><id>301</id><subject_id>b</subject_id>
        <supplier_name>Trading Name</supplier_name><issued_on>2025-01-02</issued_on>
        <currency>CZK</currency><total>${total}</total></expense></expenses>`,
    });
    const inspect = (...files: Array<typeof contactFile>) =>
      inspectImportFiles({ provider: "fakturoid", files: [contactFile, ...files] }).bundle;

    const scopedOutcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const documents = yield* Documents;
              const original = yield* contacts.save(owner, {
                name: "Trading Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const baseBundle = inspect(invoiceFile);
              const legacyBundle = {
                ...baseBundle,
                contacts: EffectArray.map(baseBundle.contacts, (row) => ({
                  ...row,
                  ...row.previousRegistration,
                })),
              };
              yield* executeImportBundle({ caller: owner, bundle: legacyBundle });
              const renamed = yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: original.revision,
                name: "Legal Name",
              });
              yield* executeImportBundle({
                caller: owner,
                bundle: baseBundle,
                include: { contacts: true, documents: false, expenses: false, payments: false },
              });
              yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: renamed.revision,
                name: "Trading Name",
              });

              const scopedCaller = {
                ...owner,
                channel: "api" as const,
                scopes: ["workspace:write" as const, "contacts:write" as const],
              };
              const scopedRetry = yield* executeImportBundle({
                caller: scopedCaller,
                bundle: baseBundle,
              });

              // A later contact row with the same external ID selecting a different Czech contact
              // must clear the stale legacy candidate and reject the invoice replay.
              const corrected = yield* contacts.save(owner, {
                name: "Corrected Czech Contact",
                ico: "45274649",
                address: { country: "CZ" },
              });
              const duplicateContactBundle = inspect(invoiceFile, {
                name: "contacts-later.xml",
                content: `<subjects><subject><id>b</id><name>Corrected Czech Contact</name>
                  <country>CZ</country><registration_no>45274649</registration_no></subject></subjects>`,
              });
              const duplicateContactConflict = yield* Effect.flip(
                executeImportBundle({ caller: owner, bundle: duplicateContactBundle }),
              );
              const docs = yield* documents.list(owner, {});
              return { scopedRetry, corrected, duplicateContactConflict, docs };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(scopedOutcome.scopedRetry.documentsImported).toBe(1);
    expect(scopedOutcome.duplicateContactConflict).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
    expect(scopedOutcome.docs.items).toHaveLength(1);

    const expenseOutcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const expenses = yield* Expenses;
              const original = yield* contacts.save(owner, {
                name: "Trading Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const baseBundle = inspect(expenseFile("100"));
              const legacyBundle = {
                ...baseBundle,
                contacts: EffectArray.map(baseBundle.contacts, (row) => ({
                  ...row,
                  ...row.previousRegistration,
                })),
              };
              yield* executeImportBundle({ caller: owner, bundle: legacyBundle });
              const renamed = yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: original.revision,
                name: "Legal Name",
              });
              yield* executeImportBundle({
                caller: owner,
                bundle: baseBundle,
                include: { contacts: true, documents: false, expenses: false, payments: false },
              });
              yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: renamed.revision,
                name: "Trading Name",
              });

              const changedTotal = yield* Effect.flip(
                executeImportBundle({ caller: owner, bundle: inspect(expenseFile("200")) }),
              );

              const now = yield* Clock.currentTimeMillis;
              let calls = 0;
              const expiredBetween = yield* Effect.flip(
                executeImportBundle({ caller: owner, bundle: baseBundle }).pipe(
                  Effect.provideService(Expenses, {
                    ...expenses,
                    record: (...args) =>
                      expenses
                        .record(...args)
                        .pipe(
                          Effect.tapError(() =>
                            ++calls === 1 ? TestClock.setTime(now + 86_400_000) : Effect.void,
                          ),
                        ),
                  }),
                ),
              );
              const rows = yield* expenses.list(owner, {});
              return { changedTotal, expiredBetween, rows };
            }),
          );
        }),
        { registry },
      ),
    );
    expect(expenseOutcome.changedTotal).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
    expect(expenseOutcome.expiredBetween).toMatchObject({
      _tag: "Conflict",
      reason: "idempotency_mismatch",
    });
    expect(expenseOutcome.rows.items).toHaveLength(1);

    const rejectedDuplicate = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const documents = yield* Documents;
              const expenses = yield* Expenses;
              const original = yield* contacts.save(owner, {
                name: "Trading Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const baseBundle = inspect(invoiceFile, expenseFile("100"));
              const legacyBundle = {
                ...baseBundle,
                contacts: EffectArray.map(baseBundle.contacts, (row) => ({
                  ...row,
                  ...row.previousRegistration,
                })),
              };
              yield* executeImportBundle({ caller: owner, bundle: legacyBundle });
              const docsBefore = yield* documents.list(owner, {});
              const expsBefore = yield* expenses.list(owner, {});
              const renamed = yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: original.revision,
                name: "Legal Name",
              });
              const contactsOnly = yield* executeImportBundle({
                caller: owner,
                bundle: baseBundle,
                include: { contacts: true, documents: false, expenses: false, payments: false },
              });
              yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: renamed.revision,
                name: "Trading Name",
              });

              const invalidDuplicateBundle = inspect(invoiceFile, expenseFile("100"), {
                name: "contacts-invalid.xml",
                content: `<subjects><subject><id>b</id><name>Invalid Czech Duplicate</name>
                  <country>CZ</country><registration_no>12345678</registration_no></subject></subjects>`,
              });
              const retry = yield* executeImportBundle({
                caller: owner,
                bundle: invalidDuplicateBundle,
              });
              const docsAfter = yield* documents.list(owner, {});
              const expsAfter = yield* expenses.list(owner, {});
              return { contactsOnly, retry, docsBefore, docsAfter, expsBefore, expsAfter };
            }),
          );
        }),
        { registry },
      ),
    );
    const retainedAliasId = rejectedDuplicate.contactsOnly.contactIdMap.get("b");
    expect(retainedAliasId).toBeDefined();
    expect(rejectedDuplicate.retry.contactIdMap.get("b")).toBe(retainedAliasId);
    expect(rejectedDuplicate.retry.documentsImported).toBe(1);
    expect(rejectedDuplicate.retry.expensesImported).toBe(1);
    expect(rejectedDuplicate.retry.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entity: "contact",
          externalId: "b",
          code: "import.invalid",
        }),
      ]),
    );
    expect(EffectArray.map(rejectedDuplicate.docsAfter.items, (row) => row.id)).toEqual(
      EffectArray.map(rejectedDuplicate.docsBefore.items, (row) => row.id),
    );
    expect(EffectArray.map(rejectedDuplicate.expsAfter.items, (row) => row.id)).toEqual(
      EffectArray.map(rejectedDuplicate.expsBefore.items, (row) => row.id),
    );
  });
});
