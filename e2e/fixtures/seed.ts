import { expect } from "@playwright/test";
import * as Schema from "effect/Schema";
import type { E2EEnvironment } from "../env";
import { type BootstrappedUser, bootstrapContact, bootstrapWorkspace } from "../helpers/bootstrap";
import { decodeJson, IdNumberSchema } from "../helpers/decode";
import {
  type FixtureInvoice,
  type FixturePayment,
  SYNTHETIC_FIXTURE_VERSION,
  SYNTHETIC_INVOICES,
  SYNTHETIC_OUTPUT_VAT,
  SYNTHETIC_PERIOD,
  SYNTHETIC_RECEIVABLES,
} from "./synthetic-business";

const CzkSchema = Schema.Struct({ currency: Schema.Literal("CZK"), amount: Schema.String });

export const InvoiceSchema = Schema.Struct({
  kind: Schema.Literal("invoice"),
  status: Schema.Literal("issued"),
  settlement: Schema.String,
  overdue: Schema.Boolean,
  dates: Schema.Struct({
    issuedOn: Schema.String,
    taxableSupplyOn: Schema.String,
    dueOn: Schema.String,
  }),
  totals: Schema.Struct({
    net: CzkSchema,
    vat: CzkSchema,
    gross: CzkSchema,
    buckets: Schema.Array(
      Schema.Struct({
        treatment: Schema.String,
        ratePercent: Schema.String,
        base: Schema.String,
        vat: Schema.String,
        gross: Schema.String,
      }),
    ),
  }),
});

export const PaymentsSchema = Schema.Array(
  Schema.Struct({ amount: CzkSchema, paidOn: Schema.String }),
);

const OverdueListSchema = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const ReceivablesSchema = Schema.Struct({
  total: CzkSchema,
  overdue: Schema.Struct({ total: CzkSchema, count: Schema.Number }),
  buckets: Schema.Array(
    Schema.Struct({
      documents: Schema.Array(Schema.Struct({ id: Schema.String, outstanding: CzkSchema })),
    }),
  ),
});
const VatSummarySchema = Schema.Struct({
  totals: Schema.Struct({ output: CzkSchema }),
});

/** The API drops trailing zeros ("2100" for 2100.00); more than two decimals is a mismatch. */
export const decimal2 = (amount: string): string => {
  const [whole = "", fraction = ""] = amount.split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
};

const byDate = (payments: ReadonlyArray<FixturePayment>): ReadonlyArray<FixturePayment> =>
  payments.toSorted((a, b) => a.paidOn.localeCompare(b.paidOn));

/** The persisted invoice and its payments, in the shape `expectedInvoice` declares. */
export const persistedInvoice = (
  view: typeof InvoiceSchema.Type,
  payments: typeof PaymentsSchema.Type,
) => ({
  issuedOn: view.dates.issuedOn,
  taxableSupplyOn: view.dates.taxableSupplyOn,
  dueOn: view.dates.dueOn,
  payments: byDate(
    payments.map(({ amount, paidOn }) => ({ amount: decimal2(amount.amount), paidOn })),
  ),
  settlement: view.settlement,
  overdue: view.overdue,
  net: decimal2(view.totals.net.amount),
  vat: decimal2(view.totals.vat.amount),
  gross: decimal2(view.totals.gross.amount),
  buckets: view.totals.buckets.map((bucket) => ({
    treatment: bucket.treatment,
    rate: bucket.ratePercent,
    base: decimal2(bucket.base),
    vat: decimal2(bucket.vat),
    gross: decimal2(bucket.gross),
  })),
});

export const expectedInvoice = (invoice: FixtureInvoice) => ({
  issuedOn: invoice.issuedOn,
  taxableSupplyOn: invoice.issuedOn,
  dueOn: invoice.dueOn,
  payments: byDate(invoice.payments),
  ...invoice.expected,
});

interface SeededInvoice {
  readonly key: string;
  readonly id: string;
  readonly number: string;
}

export interface SeededFixtures {
  readonly version: number;
  readonly workspace: { readonly id: string; readonly slug: string };
  readonly invoices: ReadonlyArray<SeededInvoice>;
}

type Api = BootstrappedUser["api"];

const post = async <Body>(api: Api, path: string, data: Body, what: string) => {
  const res = await api.post(path, { data });
  expect(res.ok(), `${what} failed (${res.status()}): ${await res.text()}`).toBe(true);
  return res;
};

const read = async <A>(api: Api, path: string, schema: Schema.Codec<A, unknown>): Promise<A> => {
  const res = await api.get(path);
  expect(res.ok(), `GET ${path} failed (${res.status()}): ${await res.text()}`).toBe(true);
  return decodeJson(res, schema);
};

/** Runs `step` for one item at a time, in order. */
const inOrder = <A, B>(
  items: ReadonlyArray<A>,
  step: (item: A) => Promise<B>,
): Promise<ReadonlyArray<B>> =>
  items.reduce<Promise<ReadonlyArray<B>>>(
    (previous, item) => previous.then(async (done) => [...done, await step(item)]),
    Promise.resolve([]),
  );

const issueInvoice = async (
  api: Api,
  base: string,
  contact: string,
  invoice: FixtureInvoice,
): Promise<SeededInvoice> => {
  const issued = await post(
    api,
    `${base}/documents/issue`,
    {
      input: {
        kind: "invoice",
        contact,
        currency: "CZK",
        language: "en",
        issuedOn: invoice.issuedOn,
        taxableSupplyOn: invoice.issuedOn,
        due: { on: invoice.dueOn },
        paymentMethod: "bank_transfer",
        note: `Synthetic fixture v${SYNTHETIC_FIXTURE_VERSION}: ${invoice.key}`,
        lines: invoice.lines.map((line) => ({ ...line, unit: "ks" })),
      },
    },
    `issue ${invoice.key}`,
  );
  const { id, number } = await decodeJson(issued, IdNumberSchema);
  await inOrder(invoice.payments, ({ amount, paidOn }) =>
    post(
      api,
      `${base}/payments`,
      {
        target: { document: id },
        amount: { amount, currency: "CZK" },
        paidOn,
        method: "bank_transfer",
      },
      `pay ${amount} on ${invoice.key}`,
    ),
  );
  return { key: invoice.key, id, number };
};

/** Creates the fixture Workspace through the public API. */
export const seedSyntheticFixtures = async (
  env: E2EEnvironment,
  user: BootstrappedUser,
  lane: string,
): Promise<SeededFixtures> => {
  const workspace = await bootstrapWorkspace(user, {
    name: `Synthetic fixtures v${SYNTHETIC_FIXTURE_VERSION} ${env.runId}`,
  });
  const contact = await bootstrapContact(user, workspace.id, env, lane);
  const base = `/api/v1/workspaces/${workspace.id}`;
  const invoices = await inOrder(SYNTHETIC_INVOICES, (invoice) =>
    issueInvoice(user.api, base, contact.id, invoice),
  );
  return {
    version: SYNTHETIC_FIXTURE_VERSION,
    workspace: { id: workspace.id, slug: workspace.slug },
    invoices,
  };
};

/** Reads everything back and compares it with the hand-written expected results. */
export const verifySyntheticFixtures = async (
  api: Api,
  { workspace, invoices }: SeededFixtures,
): Promise<void> => {
  const base = `/api/v1/workspaces/${workspace.id}`;
  const period = `from=${SYNTHETIC_PERIOD.from}&to=${SYNTHETIC_PERIOD.to}`;
  const idOf = (key: string) => invoices.find((seeded) => seeded.key === key)?.id;

  await Promise.all(
    SYNTHETIC_INVOICES.map(async (invoice) => {
      const path = `${base}/documents/${idOf(invoice.key)}`;
      const [view, payments] = await Promise.all([
        read(api, path, InvoiceSchema),
        read(api, `${path}/payments`, PaymentsSchema),
      ]);
      expect(persistedInvoice(view, payments), invoice.key).toEqual(expectedInvoice(invoice));
    }),
  );

  const [overdue, receivables, vat] = await Promise.all([
    read(api, `${base}/documents?overdue=true`, OverdueListSchema),
    read(api, `${base}/reports/receivables?${period}`, ReceivablesSchema),
    read(api, `${base}/reports/vat_summary?${period}`, VatSummarySchema),
  ]);
  expect(new Set(overdue.items.map(({ id }) => id)), "overdue filter").toEqual(
    new Set(
      SYNTHETIC_INVOICES.filter(({ expected }) => expected.overdue).map(({ key }) => idOf(key)),
    ),
  );
  expect(
    {
      total: decimal2(receivables.total.amount),
      overdue: {
        total: decimal2(receivables.overdue.total.amount),
        count: receivables.overdue.count,
      },
    },
    "receivables report",
  ).toEqual(SYNTHETIC_RECEIVABLES);
  expect(
    Object.fromEntries(
      receivables.buckets.flatMap(({ documents }) =>
        documents.map(({ id, outstanding }) => [id, decimal2(outstanding.amount)]),
      ),
    ),
    "outstanding per invoice",
  ).toEqual(
    Object.fromEntries(
      SYNTHETIC_INVOICES.flatMap(({ key, outstanding }) =>
        outstanding === null ? [] : [[idOf(key), outstanding]],
      ),
    ),
  );
  expect(decimal2(vat.totals.output.amount), "output VAT").toBe(SYNTHETIC_OUTPUT_VAT);
};
