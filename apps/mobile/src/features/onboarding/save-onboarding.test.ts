import { afterEach, expect, test } from "bun:test";
import {
  BankAccountInput,
  CurrencyCode,
  IssuingEntityPatch,
  NewWorkspace,
  WorkspaceId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { isRequestIntentExpired } from "../../runtime/request-intent";
import { testAsyncStorage } from "../../testing/key-value-storage-stand-in";
import { jsonText, requestIntentSlot, sha256 } from "./onboarding.testkit";
import {
  makeOnboardingStore,
  type OnboardingFormFields,
  type OnboardingStorage,
  onboardingOwner,
} from "./onboarding-persistence";
import { saveOnboarding } from "./save-onboarding";

const WORKSPACE_ID = WorkspaceId.make("01950000-0000-7000-8000-000000000001");
const WORKSPACE_SLUG = WorkspaceSlug.make("acme");
const branding = {
  pdfTemplate: "classic",
  accentColor: "#1F5FAF",
  footerText: null,
  theme: null,
  logo: null,
  stamp: null,
};

const workspaceWire = (overrides: {
  readonly id?: string;
  readonly slug?: string;
  readonly revision: number;
  readonly issuingEntity?: {
    readonly dic?: string | null;
    readonly address?: {
      readonly street: string;
      readonly city: string;
      readonly postalCode: string;
      readonly country: string;
    };
  };
}) => ({
  id: overrides.id ?? WORKSPACE_ID,
  slug: overrides.slug ?? WORKSPACE_SLUG,
  name: "Acme",
  closed: false,
  revision: overrides.revision,
  issuingEntity: {
    name: "Acme",
    ico: "12345678",
    dic: overrides.issuingEntity?.dic ?? "CZ123",
    address: overrides.issuingEntity?.address ?? {
      street: "Main 1",
      city: "Prague",
      postalCode: "11000",
      country: "CZ",
    },
    legalForm: null,
    registerEntry: null,
    email: "info@acme.cz",
    phone: null,
    web: null,
  },
  taxRegime: "non_vat_payer",
  taxRegimeHistory: [],
  defaults: {
    currency: "CZK",
    language: "en",
    dueDays: 14,
    paymentMethod: "bank_transfer",
    defaultNote: null,
    paymentRounding: "none",
    paymentTaxDocumentAutoSend: false,
    preferredSeriesByKind: {},
  },
  reminderPolicy: { enabled: false, proformas: false, offsetsDays: [] },
  bankAccounts: [],
  branding,
});

const unavailable = () =>
  Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 });
const TRAILING_SLASH = /\/$/;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Effect.runPromise(
    Effect.forEach(cleanups.splice(0), (cleanup) => Effect.promise(cleanup), { concurrency: 1 }),
  );
});

const startApi = (handlers: {
  readonly provision?: (request: Request) => Promise<Response> | Response;
}) => {
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const path = Str.replace(TRAILING_SLASH, "")(new URL(request.url).pathname);
      if (request.method === "POST" && path === "/api/v1/workspaces/provision") {
        return handlers.provision?.(request) ?? unavailable();
      }
      return Response.json({}, { status: 404 });
    },
  });
  const api = makeSessionApiRunner({
    origin: `http://127.0.0.1:${server.port}`,
    credentials: sessionCookie,
    acceptLanguage: () => "en",
    userId: "onboarding-test-user",
    ephemeral: true,
  });
  cleanups.push(() => {
    server.stop(true);
    return api.dispose();
  });
  return api;
};

const sampleFields = (overrides: Partial<OnboardingFormFields> = {}): OnboardingFormFields => ({
  ico: "12345678",
  name: "Acme",
  slug: "acme",
  dic: "CZ123",
  street: "Main 1",
  city: "Prague",
  postalCode: "11000",
  country: "CZ",
  registerEntry: "",
  taxRegime: "non_vat_payer",
  currency: CurrencyCode.make("CZK"),
  docLocale: "en",
  iban: "CZ0000",
  bic: "GIBACZPX",
  ...overrides,
});

const memoryStorage = (): {
  readonly data: Map<string, string>;
  readonly storage: OnboardingStorage;
} => {
  const data = new Map<string, string>();
  return {
    data,
    storage: {
      getItem: (key) => Effect.runPromise(Effect.sync(() => data.get(key) ?? null)),
      setItem: (key, value) =>
        Effect.runPromise(
          Effect.sync(() => {
            data.set(key, value);
          }),
        ),
      removeItem: (key) =>
        Effect.runPromise(
          Effect.sync(() => {
            data.delete(key);
          }),
        ),
    },
  };
};

test("atomic provision sends workspace, issuingEntity, and bankAccount in one request and replays its idempotency key after transient failure", async () => {
  const workspace = workspaceWire({ id: WORKSPACE_ID, revision: 1, slug: WORKSPACE_SLUG });
  const keys: string[] = [];
  const bodies: unknown[] = [];
  const api = startApi({
    provision: async (request) => {
      keys.push(request.headers.get("idempotency-key") ?? "");
      bodies.push(await request.json());
      return keys.length === 1 ? unavailable() : Response.json(workspace, { status: 201 });
    },
  });

  const { storage } = memoryStorage();
  const store = makeOnboardingStore(storage);
  const scope = { origin: api.origin, userId: "user-atomic-provision" };
  const fields = sampleFields();
  const input = {
    workspace: NewWorkspace.make({ name: "Acme" }),
    issuingEntity: IssuingEntityPatch.make({ dic: "CZ123" }),
    bankAccount: BankAccountInput.make({ iban: "CZ0000", currency: CurrencyCode.make("CZK") }),
  };

  const first = await saveOnboarding(api, input, { scope, fields, store });
  expect(first._tag).toBe("Err");

  // Draft remains persisted across remount on ambiguous failure.
  const persisted = await store.read(scope.origin, scope.userId);
  expect(persisted).not.toBeNull();
  if (persisted === null) throw new Error("expected persisted onboarding draft");
  expect(persisted.step).toBe(3);
  expect(persisted.fields.iban).toBe("CZ0000");

  // Retry after remount reuses the exact same idempotency key and clears the draft on success.
  const second = await saveOnboarding(api, input, {
    scope,
    fields: persisted.fields,
    store,
  });
  expect(second).toMatchObject({
    _tag: "Ok",
    value: { id: WORKSPACE_ID, slug: WORKSPACE_SLUG, revision: 1 },
  });
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(bodies[0]).toEqual({
    workspace: { name: "Acme" },
    issuingEntity: { dic: "CZ123" },
    bankAccount: { iban: "CZ0000", currency: "CZK" },
  });
  expect(await store.read(scope.origin, scope.userId)).toBeNull();
});

test("persistSuccess clears draft before removing the provision key and retains the key if clearing fails", async () => {
  const workspace = workspaceWire({ id: WORKSPACE_ID, revision: 1, slug: "acme-persist" });
  const keys: string[] = [];
  const api = startApi({
    provision: (request) => {
      keys.push(request.headers.get("idempotency-key") ?? "");
      return Response.json(workspace, { status: 201 });
    },
  });
  const scope = { origin: api.origin, userId: "user-persist-order" };
  const owner = onboardingOwner(scope);
  const provisionSlot = await requestIntentSlot([owner, "onboard/provision"]);

  const { storage } = memoryStorage();
  const baseStore = makeOnboardingStore(storage);
  let failClear = true;
  let keyPresentDuringClear: boolean | null = null;

  const store = {
    read: baseStore.read,
    write: baseStore.write,
    clear: async (origin: string, userId: string) => {
      if (failClear) {
        failClear = false;
        throw new Error("simulated storage clear failure");
      }
      if (keyPresentDuringClear === null) {
        keyPresentDuringClear = (await testAsyncStorage.getItem(provisionSlot)) !== null;
      }
      await baseStore.clear(origin, userId);
    },
  };

  const input = {
    workspace: NewWorkspace.make({ name: "Acme Persist" }),
    bankAccount: BankAccountInput.make({ iban: "CZ9999", currency: CurrencyCode.make("CZK") }),
  };
  const fields = sampleFields({ name: "Acme Persist", iban: "CZ9999" });

  // Attempt 1: provision commits on server, store.clear throws -> key stays intact.
  const first = await saveOnboarding(api, input, { scope, fields, store });
  expect(first._tag).toBe("Err");
  expect(await testAsyncStorage.getItem(provisionSlot)).not.toBeNull();

  // Attempt 2: replays the same key, clears draft while key is still present, then clears key.
  const second = await saveOnboarding(api, input, { scope, fields, store });
  expect(second._tag).toBe("Ok");
  expect(keys[0]).toBe(keys[1]);
  expect<boolean | null>(keyPresentDuringClear).toBe(true);
  expect(await testAsyncStorage.getItem(provisionSlot)).toBeNull();
  expect(await baseStore.read(scope.origin, scope.userId)).toBeNull();
});

test("persisted onboarding state is isolated by origin and user", async () => {
  const { data, storage } = memoryStorage();
  const store = makeOnboardingStore(storage);
  const persisted = {
    version: 1,
    origin: "https://origin-a.test",
    userId: "user-a",
    step: 3,
    fields: sampleFields(),
  } satisfies Parameters<typeof store.write>[0];
  data.set('kvitbit.onboarding-resume.v1.["https://origin-a.test","user-a"]', jsonText(persisted));

  expect(await store.read("https://origin-a.test", "user-a")).toEqual(persisted);
  expect(await store.read("https://origin-a.test", "user-b")).toBeNull();
  expect(await store.read("https://origin-b.test", "user-a")).toBeNull();
});

test("expired replay window returns expired error without resending", async () => {
  const calls: string[] = [];
  const api = startApi({
    provision: () => {
      calls.push("provision");
      return Response.json({}, { status: 201 });
    },
  });

  const { storage } = memoryStorage();
  const store = makeOnboardingStore(storage);
  const scope = { origin: api.origin, userId: "user-expired-provision" };
  const owner = onboardingOwner(scope);
  const input = {
    workspace: NewWorkspace.make({ name: "Acme" }),
    bankAccount: BankAccountInput.make({ iban: "CZ7777", currency: CurrencyCode.make("CZK") }),
  };
  const fingerprint = await sha256(
    jsonText({ bankAccount: { currency: "CZK", iban: "CZ7777" }, workspace: { name: "Acme" } }),
  );
  const slot = await requestIntentSlot([owner, "onboard/provision"]);
  await testAsyncStorage.setItem(
    slot,
    jsonText({
      [fingerprint]: {
        key: "01900000-0000-7000-8000-000000000001",
        firstAttemptAt: DateTime.toEpochMillis(DateTime.nowUnsafe()) - 25 * 60 * 60 * 1000,
      },
    }),
  );

  const outcome = await saveOnboarding(api, input, {
    scope,
    fields: sampleFields({ iban: "CZ7777" }),
    store,
  });
  expect(outcome._tag).toBe("Err");
  expect(outcome._tag === "Err" && isRequestIntentExpired(outcome.error)).toBe(true);
  expect(calls).toEqual([]);
  expect(await store.read(scope.origin, scope.userId)).not.toBeNull();
  await testAsyncStorage.removeItem(slot);
});
