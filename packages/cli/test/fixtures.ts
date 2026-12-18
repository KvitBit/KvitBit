/** Wire-format responses, as the server sends them. */
import { id, WORKSPACE } from "./harness";

export const contact = {
  id: id(10),
  name: "Acme s.r.o.",
  ico: "27074358",
  dic: "CZ27074358",
  roles: ["customer"],
  defaults: {},
  revision: 4,
};

export const workspace = {
  id: WORKSPACE,
  name: "Studio",
  slug: "studio",
  branding: {
    pdfTemplate: "classic",
    accentColor: "#112233",
    footerText: null,
    theme: null,
    logo: null,
    stamp: null,
  },
  revision: 2,
};

export const registryResult = {
  ico: "27074358",
  name: "Acme s.r.o.",
  address: { street: "Main 1", city: "Praha", postalCode: "11000", country: "CZ" },
  dic: "CZ27074358",
  legalForm: "s.r.o.",
  registerEntry: null,
  terminatedOn: null,
};

const czk = (amount: string) => ({ amount, currency: "CZK" });

export const document = {
  id: id(20),
  kind: "invoice",
  number: "2026-0001",
  status: "issued",
  locked: false,
  settlement: "unpaid",
  overdue: false,
  revision: 3,
  taxDocument: true,
  contact: { name: "Acme s.r.o.", ico: "27074358" },
  issuer: { name: "Studio", registerEntry: null },
  dates: { issuedOn: "2026-11-23", taxableSupplyOn: "2026-11-23", dueOn: "2026-12-07" },
  paymentMethod: "bank_transfer",
  lines: [{ description: "Work", ratePercent: "21" }],
  totals: {
    buckets: [
      {
        treatment: "standard",
        ratePercent: "21",
        base: "1000",
        vat: "210",
        gross: "1210",
        vatCzk: null,
      },
    ],
    net: czk("1000"),
    vat: czk("210"),
    roundingAdjustment: czk("0"),
    gross: czk("1210"),
    vatCzk: null,
  },
  fx: null,
  statutoryNotes: [],
  paymentQr: null,
  related: [],
  share: null,
  deliveries: [],
};

export const draft = { ...document, number: null, status: "draft" };

export const documentInput = {
  kind: "invoice",
  contact: id(10),
  lines: [{ description: "Work", quantity: "2", unitPrice: "500" }],
};

export const expense = { id: id(30), status: "complete", supplier: "Hosting Co", revision: 5 };

export const bankAccountId = id(40);

export const bankMovementSummary = {
  id: id(41),
  bankAccountId,
  bankProvider: "fio",
  direction: "in",
  amount: czk("1210"),
  allocatedAmount: czk("0"),
  ignoredAmount: czk("0"),
  remainingAmount: czk("1210"),
  bookedOn: "2026-12-10",
  variableSymbol: "20260001",
  counterpartyAccount: "123456789/2010",
  counterpartyName: "Acme s.r.o.",
  message: "Invoice 2026-0001",
  status: "unmatched",
  reviewReason: "unmatched",
  linkedCount: 0,
  primaryTargetLabel: null,
  revision: 1,
  createdAt: "2026-12-10T09:00:00Z",
  updatedAt: "2026-12-10T09:00:00Z",
};

export const bankMovement = {
  ...bankMovementSummary,
  constantSymbol: "0308",
  specificSymbol: null,
  providerRef: "fio-987654",
  ignoreReason: null,
  allocations: [],
  candidates: [
    {
      targetKind: "document",
      targetId: document.id,
      label: "2026-0001",
      documentKind: "invoice",
      counterpartyName: "Acme s.r.o.",
      variableSymbol: "20260001",
      total: czk("1210"),
      outstanding: czk("1210"),
      dueOn: "2026-12-07",
      reason: "exact_vs",
    },
  ],
  possibleDuplicate: null,
};

export const bankMovementAllocated = {
  ...bankMovement,
  allocatedAmount: czk("1210"),
  remainingAmount: czk("0"),
  status: "matched",
  reviewReason: null,
  linkedCount: 1,
  primaryTargetLabel: "2026-0001",
  revision: 2,
  allocations: [
    {
      paymentId: id(50),
      targetKind: "document",
      targetId: document.id,
      targetLabel: "2026-0001",
      documentKind: "invoice",
      counterpartyName: "Acme s.r.o.",
      amount: czk("1210"),
      paidOn: "2026-12-10",
      taxDocumentId: null,
    },
  ],
  candidates: [],
};

export const bankMovementAllocatePayload = {
  allocations: [
    {
      target: { document: document.id },
      amount: czk("1210"),
      note: "Matched manually",
    },
  ],
};
