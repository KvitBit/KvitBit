import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  request as playwrightRequest,
} from "@playwright/test";
import * as Schema from "effect/Schema";
import { type E2EEnvironment, syntheticEmail } from "../env";
import { retryRateLimited, solveAltchaHeader } from "./altcha";
import { decodeJson, IdNameSchema, IdNumberTotalSchema, WorkspaceSummarySchema } from "./decode";
import { findEmailLink, MailpitClient } from "./mailpit";

export interface BootstrappedUser {
  readonly email: string;
  readonly password: string;
  readonly name: string;
  readonly api: APIRequestContext;
}

export interface BootstrappedWorkspace {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface BootstrappedContact {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

const DEFAULT_PASSWORD = "Kvitbit-E2E-2026!Secure";

const SessionSchema = Schema.NullOr(
  Schema.Struct({
    user: Schema.optional(Schema.Struct({ email: Schema.optional(Schema.String) })),
  }),
);

export const bootstrapVerifiedUser = async (
  env: E2EEnvironment,
  lane: string,
  label = "owner",
): Promise<BootstrappedUser> => {
  const mailpit = new MailpitClient(env);
  const email = syntheticEmail(env.runId, lane, label);
  const name = `E2E ${lane} ${label}`;

  const api = await playwrightRequest.newContext({
    baseURL: env.baseUrl,
    extraHTTPHeaders: { origin: env.baseUrl },
  });

  const signUp = await retryRateLimited(async () =>
    api.post("/api/auth/sign-up/email", {
      headers: await solveAltchaHeader(api, "sign_up"),
      data: { email, password: DEFAULT_PASSWORD, name },
    }),
  );
  expect(signUp.ok(), `sign-up failed: ${await signUp.text()}`).toBe(true);

  const verifyEmail = await mailpit.waitForMessage({ to: email });
  const verifyLink = findEmailLink(
    verifyEmail,
    (url) => url.includes("/verify-email") || url.includes("token="),
  );
  const verified = await api.get(verifyLink, { maxRedirects: 5 });
  expect(verified.status()).toBeLessThan(400);

  const sessionRes = await api.get("/api/auth/get-session");
  const sessionJson = await decodeJson(sessionRes, SessionSchema);
  let signInOk = true;
  if (sessionJson?.user?.email === undefined) {
    const signIn = await retryRateLimited(async () =>
      api.post("/api/auth/sign-in/email", {
        headers: await solveAltchaHeader(api, "sign_in"),
        data: { email, password: DEFAULT_PASSWORD },
      }),
    );
    signInOk = signIn.ok();
  }
  expect(signInOk, "sign-in after verify failed").toBe(true);

  return { email, password: DEFAULT_PASSWORD, name, api };
};

const sharedLane = "business-flows";

export const saveSharedUser = async (env: E2EEnvironment) => {
  const user = await bootstrapVerifiedUser(env, sharedLane);
  try {
    await user.api.storageState({ path: env.sharedSessionPath });
  } finally {
    await user.api.dispose();
  }
};

export const loadSharedUser = async (env: E2EEnvironment): Promise<BootstrappedUser> => ({
  email: syntheticEmail(env.runId, sharedLane, "owner"),
  name: "E2E business-flows owner",
  password: DEFAULT_PASSWORD,
  api: await playwrightRequest.newContext({
    baseURL: env.baseUrl,
    extraHTTPHeaders: { origin: env.baseUrl },
    storageState: env.sharedSessionPath,
  }),
});

export const openSignedInContext = async (
  browser: Browser,
  env: E2EEnvironment,
  user: BootstrappedUser,
  options?: { readonly locale?: string; readonly viewport?: { width: number; height: number } },
): Promise<BrowserContext> => {
  const storageState = await user.api.storageState();
  const contextOptions = {
    baseURL: env.baseUrl,
    storageState,
    locale: options?.locale ?? "en-US",
  };
  return browser.newContext(
    options?.viewport !== undefined
      ? { ...contextOptions, viewport: options.viewport }
      : contextOptions,
  );
};

export const bootstrapWorkspace = async (
  user: BootstrappedUser,
  options: {
    readonly name: string;
    readonly slug?: string;
    readonly taxRegime?: "vat_payer" | "non_vat_payer" | "identified_person";
    readonly ico?: string;
    readonly dic?: string;
  },
): Promise<BootstrappedWorkspace> => {
  const taxRegime = options.taxRegime ?? "vat_payer";
  const created = await user.api.post("/api/v1/workspaces", {
    data: {
      name: options.name,
      slug: options.slug,
      taxRegime,
      defaults: { currency: "CZK", language: "en" },
    },
  });
  expect(
    created.ok(),
    `bootstrapWorkspace failed (${created.status()}): ${await created.text()}`,
  ).toBe(true);
  const workspace = await decodeJson(created, WorkspaceSummarySchema);
  const etag = created.headers()["etag"] ?? "";
  expect(etag).toBeTruthy();
  const workspacePath = `/api/v1/workspaces/${workspace.id}`;
  const issuer = await user.api.patch(`${workspacePath}/issuing-entity`, {
    headers: { "if-match": etag },
    data: {
      name: options.name,
      address: {
        country: "CZ",
        street: "Jankovcova 1522/53",
        city: "Praha 7",
        postalCode: "170 00",
      },
      ico: options.ico ?? "27082440",
      dic: taxRegime !== "non_vat_payer" ? (options.dic ?? "CZ27082440") : undefined,
    },
  });
  expect(issuer.ok(), await issuer.text()).toBe(true);
  const bank = await user.api.post(`${workspacePath}/bank-accounts`, {
    data: {
      name: "CZK Main",
      currency: "CZK",
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
      isDefault: true,
    },
  });
  expect(bank.ok(), await bank.text()).toBe(true);
  return workspace;
};

export const bootstrapContact = async (
  user: BootstrappedUser,
  workspaceId: string,
  env: E2EEnvironment,
  lane: string,
  label = "client",
): Promise<BootstrappedContact> => {
  const email = syntheticEmail(env.runId, lane, label);
  const name = `Client ${lane} ${label} s.r.o.`;
  const res = await user.api.post(`/api/v1/workspaces/${workspaceId}/contacts`, {
    data: {
      name,
      address: {
        country: "CZ",
        street: "Na Florenci 2116/15",
        city: "Praha 1",
        postalCode: "110 00",
      },
      ico: "00006947",
      dic: "CZ00006947",
      billingEmails: [email],
      defaults: { currency: "CZK", language: "en", dueDays: 14 },
    },
  });
  expect(res.ok(), `bootstrapContact failed (${res.status()}): ${await res.text()}`).toBe(true);
  const contact = await decodeJson(res, IdNameSchema);
  return { id: contact.id, name: contact.name, email };
};

export const bootstrapIssuedDocument = async (
  user: BootstrappedUser,
  workspaceId: string,
  contactId: string,
  options?: {
    readonly kind?: "invoice" | "proforma";
    readonly currency?: "CZK" | "EUR";
    readonly issueDate?: string;
    readonly dueDate?: string;
    readonly unitPrice?: string;
    readonly vatRate?: "21" | "12" | "0";
  },
): Promise<{ readonly id: string; readonly number: string; readonly total: string }> => {
  const today = new Date().toISOString().slice(0, 10);
  const due = options?.dueDate ?? new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const res = await user.api.post(`/api/v1/workspaces/${workspaceId}/documents/issue`, {
    data: {
      input: {
        kind: options?.kind ?? "invoice",
        contact: contactId,
        currency: options?.currency ?? "CZK",
        language: "en",
        issuedOn: options?.issueDate ?? today,
        taxableSupplyOn: options?.issueDate ?? today,
        due: { on: due },
        paymentMethod: "bank_transfer",
        lines: [
          {
            description: "Consulting services",
            quantity: "1",
            unit: "ks",
            unitPrice: options?.unitPrice ?? "10000.00",
            vat: { "21": "standard", "12": "reduced", "0": "outside_scope" }[
              options?.vatRate ?? "21"
            ],
          },
        ],
      },
    },
  });
  expect(res.ok(), `bootstrapIssuedDocument failed (${res.status()}): ${await res.text()}`).toBe(
    true,
  );
  const document = await decodeJson(res, IdNumberTotalSchema);
  return { id: document.id, number: document.number, total: document.totals.gross.amount };
};
