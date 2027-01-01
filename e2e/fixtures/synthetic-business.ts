/**
 * Synthetic business data every disposable preview holds. Invented parties and amounts only.
 *
 * Expected results are written out by hand, never computed here, so they stay an oracle for the
 * server. Dates are absolute: an invoice due in early 2026 stays overdue and one due in 2099 does
 * not, on any run date. Bump SYNTHETIC_FIXTURE_VERSION whenever an input or expected result changes.
 */
export const SYNTHETIC_FIXTURE_VERSION = 1;

export const SYNTHETIC_PERIOD = { from: "2026-01-01", to: "2026-12-31" } as const;

type FixtureVat = "standard" | "reduced" | "reverse_charge" | "outside_scope";

interface FixtureLine {
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly vat: FixtureVat;
}

export interface FixturePayment {
  readonly amount: string;
  readonly paidOn: string;
}

interface FixtureBucket {
  readonly treatment: FixtureVat;
  readonly rate: string;
  readonly base: string;
  readonly vat: string;
  readonly gross: string;
}

interface FixtureOutcome {
  readonly settlement: "unpaid" | "partially_paid" | "paid";
  readonly overdue: boolean;
  readonly net: string;
  readonly vat: string;
  readonly gross: string;
  readonly buckets: ReadonlyArray<FixtureBucket>;
}

export interface FixtureInvoice {
  readonly key: string;
  readonly issuedOn: string;
  readonly dueOn: string;
  readonly lines: ReadonlyArray<FixtureLine>;
  readonly payments: ReadonlyArray<FixturePayment>;
  readonly expected: FixtureOutcome;
  /** What the receivables report still asks for; null once the invoice is settled. */
  readonly outstanding: string | null;
}

/** Issued in this order, because numbering is gapless. Each has its own tax point month. */
export const SYNTHETIC_INVOICES: ReadonlyArray<FixtureInvoice> = [
  {
    key: "overdue-unpaid-standard",
    issuedOn: "2026-01-12",
    dueOn: "2026-01-26",
    lines: [
      { description: "Synthetic consulting", quantity: "8", unitPrice: "1250.00", vat: "standard" },
    ],
    payments: [],
    expected: {
      settlement: "unpaid",
      overdue: true,
      net: "10000.00",
      vat: "2100.00",
      gross: "12100.00",
      buckets: [
        { treatment: "standard", rate: "21", base: "10000.00", vat: "2100.00", gross: "12100.00" },
      ],
    },
    outstanding: "12100.00",
  },
  {
    key: "overdue-partial-mixed",
    issuedOn: "2026-02-09",
    dueOn: "2026-02-23",
    lines: [
      { description: "Synthetic design", quantity: "3", unitPrice: "333.35", vat: "standard" },
      { description: "Synthetic books", quantity: "5", unitPrice: "400.00", vat: "reduced" },
    ],
    payments: [
      { amount: "1000.00", paidOn: "2026-02-20" },
      { amount: "450.06", paidOn: "2026-03-02" },
    ],
    expected: {
      settlement: "partially_paid",
      overdue: true,
      net: "3000.05",
      vat: "450.01",
      gross: "3450.06",
      buckets: [
        { treatment: "standard", rate: "21", base: "1000.05", vat: "210.01", gross: "1210.06" },
        { treatment: "reduced", rate: "12", base: "2000.00", vat: "240.00", gross: "2240.00" },
      ],
    },
    outstanding: "2000.00",
  },
  {
    key: "not-due-partial-reverse-charge",
    issuedOn: "2026-03-16",
    dueOn: "2099-12-31",
    lines: [
      {
        description: "Synthetic construction work",
        quantity: "1",
        unitPrice: "5000.00",
        vat: "reverse_charge",
      },
    ],
    payments: [{ amount: "2000.00", paidOn: "2026-03-20" }],
    expected: {
      settlement: "partially_paid",
      overdue: false,
      net: "5000.00",
      vat: "0.00",
      gross: "5000.00",
      buckets: [
        {
          treatment: "reverse_charge",
          rate: "0",
          base: "5000.00",
          vat: "0.00",
          gross: "5000.00",
        },
      ],
    },
    outstanding: "3000.00",
  },
  {
    key: "paid-outside-scope",
    issuedOn: "2026-04-13",
    dueOn: "2026-04-27",
    lines: [
      {
        description: "Synthetic re-invoiced fee",
        quantity: "1",
        unitPrice: "750.00",
        vat: "outside_scope",
      },
    ],
    payments: [{ amount: "750.00", paidOn: "2026-04-20" }],
    expected: {
      settlement: "paid",
      overdue: false,
      net: "750.00",
      vat: "0.00",
      gross: "750.00",
      buckets: [
        { treatment: "outside_scope", rate: "0", base: "750.00", vat: "0.00", gross: "750.00" },
      ],
    },
    outstanding: null,
  },
];

export const SYNTHETIC_RECEIVABLES = {
  total: "17100.00",
  overdue: { total: "14100.00", count: 2 },
} as const;

export const SYNTHETIC_OUTPUT_VAT = "2550.01";
