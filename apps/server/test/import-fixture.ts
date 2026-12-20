export const ISDOC_XML = `<?xml version="1.0" encoding="UTF-8"?>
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
