import { afterEach, describe, expect, test } from "bun:test";
import { ALL_SCOPES } from "@kvitbit/api-contract";
import { Contacts, Documents, type Scope } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { makeMcpHarness, type TestMcpGrant } from "./harness";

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

/** Contacts and an issued invoice: the import spans the contacts and documents areas. */
const mixedPayload = {
  provider: "other",
  files: [
    { name: "contacts.csv", content: "name;ico;email\nNovák s.r.o.;27082440;info@novak.cz" },
    { name: "inv.isdoc", content: ISDOC_XML },
  ],
};
const CONTACTS_ONLY: ReadonlyArray<Scope> = ["contacts:write"];

const decodePreview = Schema.decodeUnknownPromise(
  Schema.TaggedStruct("ConfirmationRequired", { confirmationToken: Schema.String }),
);
const decodeExecuted = Schema.decodeUnknownPromise(
  Schema.TaggedStruct("Confirmed", {
    result: Schema.Struct({ contactsImported: Schema.Int, documentsImported: Schema.Int }),
  }),
);
const decodeTools = Schema.decodeUnknownPromise(
  Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
);
const decodeForbidden = Schema.decodeUnknownPromise(
  Schema.Struct({ error: Schema.TaggedStruct("Forbidden", { action: Schema.String }) }),
);

describe("MCP bulk import authorizes every scope area the files touch", () => {
  const harnesses: Array<ReturnType<typeof makeMcpHarness>> = [];
  const setup = async () => {
    const h = makeMcpHarness();
    harnesses.push(h);
    const owner = h.addUser("Owner");
    const caller = await h.createWorkspace(owner);
    const grant = (scopes: ReadonlyArray<Scope>, token?: string): TestMcpGrant =>
      h.addGrant({
        user: owner,
        workspaceId: caller.workspaceId,
        grantId: `grant-${token ?? scopes.length}`,
        clientId: "client-import",
        clientName: "Import Agent",
        scopes,
        ...(token !== undefined && { token }),
      });
    const stored = () =>
      h.run(
        Effect.gen(function* () {
          const contacts = yield* (yield* Contacts).search(caller, { limit: 50 });
          const documents = yield* (yield* Documents).list(caller, { limit: 50 });
          return { contacts: contacts.items.length, documents: documents.items.length };
        }),
      );
    return { h, caller, grant, stored };
  };
  const execute = (h: ReturnType<typeof makeMcpHarness>, token: string, confirm?: string) =>
    h.callTool(token, "imports_execute", {
      payload: mixedPayload,
      ...(confirm !== undefined && { confirm: true, confirmationToken: confirm }),
    });

  afterEach(async () => {
    await Promise.all(Arr.map(harnesses.splice(0), (h) => h.dispose()));
  });

  test("a grant covering every area inspects and imports the mixed files", async () => {
    const { h, grant, stored } = await setup();
    const full = grant(ALL_SCOPES);
    const inspected = await h.callTool(full.token, "imports_inspect", { payload: mixedPayload });
    expect(inspected.result?.isError).toBe(false);

    const preview = await decodePreview((await execute(h, full.token)).result?.structuredContent);
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
    const done = await execute(h, full.token, preview.confirmationToken);
    const { result } = await decodeExecuted(done.result?.structuredContent);
    expect(result.documentsImported).toBe(1);
    expect(await stored()).toEqual({ contacts: 2, documents: 1 });

    const replay = await execute(h, full.token, preview.confirmationToken);
    expect(replay.result?.isError).toBe(false);
    expect(await stored()).toEqual({ contacts: 2, documents: 1 });
  });

  test("a grant missing one area is denied before disclosure or any write", async () => {
    const { h, grant, stored } = await setup();
    const narrow = grant(CONTACTS_ONLY);
    const listed = await decodeTools((await h.rpc(narrow.token, "tools/list")).json["result"]);
    const names = Arr.map(listed.tools, (tool) => tool.name);
    expect(names).toContain("imports_execute");

    const inspected = await h.callTool(narrow.token, "imports_inspect", { payload: mixedPayload });
    expect(inspected.result?.isError).toBe(true);
    expect((await decodeForbidden(inspected.result?.structuredContent)).error.action).toBe(
      "document.read",
    );

    const preview = await decodePreview((await execute(h, narrow.token)).result?.structuredContent);
    const denied = await execute(h, narrow.token, preview.confirmationToken);
    expect(denied.result?.isError).toBe(true);
    expect((await decodeForbidden(denied.result?.structuredContent)).error.action).toBe(
      "document.issue",
    );
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
  });

  test("a grant narrowed after the preview cannot confirm the import", async () => {
    const { h, grant, stored } = await setup();
    const full = grant(ALL_SCOPES, "import-token");
    const preview = await decodePreview((await execute(h, full.token)).result?.structuredContent);
    const narrowed = h.addGrant({ ...full, scopes: CONTACTS_ONLY });
    const denied = await execute(h, narrowed.token, preview.confirmationToken);
    expect(denied.result?.isError === true || denied.error !== undefined).toBe(true);
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
  });

  test("a confirmation stays bound to its payload", async () => {
    const { h, grant, stored } = await setup();
    const full = grant(ALL_SCOPES);
    const preview = await decodePreview((await execute(h, full.token)).result?.structuredContent);
    const swapped = await h.callTool(full.token, "imports_execute", {
      payload: { ...mixedPayload, files: [mixedPayload.files[0]] },
      confirm: true,
      confirmationToken: preview.confirmationToken,
    });
    expect(swapped.result?.isError === true || swapped.error !== undefined).toBe(true);
    expect(await stored()).toEqual({ contacts: 0, documents: 0 });
  });
});
