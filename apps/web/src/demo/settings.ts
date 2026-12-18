/**
 * Demo API handlers for the `settings` page group (Screens 18–22).
 * Backed by the shared `DemoStore` so every Settings & Account tab stays in sync across screens.
 */

import {
  AccountPreferences,
  AccountPreferencesPatch,
  ApiKeyCreate,
  ApiKeyCreated,
  ApiKeyId,
  ApiKeyToken,
  ApiKeyView,
  BrandingView,
  ConnectedAppView,
  expandAccess,
  SeriesInput,
} from "@kvitbit/api-contract";
import {
  BankAccountId,
  BrandingPatch,
  CurrencyCode,
  ExportId,
  type ExportJobView,
  InvitationId,
  InvitationRole,
  InvitationView,
  MemberView,
  NumberingSeriesId,
  NumberingSeriesView,
  UserId,
  WorkspaceSlug,
} from "@kvitbit/domain";
import { EmailTexts, mergeEmailTexts } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  BankAccount,
  IssuingEntity,
  PasskeyItem,
  ReminderSchedule,
  SessionItem,
  TaxRegimePeriod,
  WorkspaceDefaults,
} from "../page/settings/models";
import { createAddressBookRoutes } from "./address-books";
import { demoTemplates } from "./documents";
import { type DemoRoute, status } from "./router";
import { DEMO_USER, demoId } from "./shell";
import { DEMO_CURRENT_SESSION_ID, type DemoStore, defaultDemoStore } from "./store";
import { createTaxProfileRoutes, demoTaxDefaults, demoTaxProfile } from "./tax-profile";

const ownerId = UserId.make(DEMO_USER.id);

const IssuingEntityPatch = Schema.Struct({
  name: Schema.optionalKey(IssuingEntity.fields.name),
  ico: Schema.optionalKey(IssuingEntity.fields.ico),
  dic: Schema.optionalKey(IssuingEntity.fields.dic),
  address: Schema.optionalKey(IssuingEntity.fields.address),
  legalForm: Schema.optionalKey(IssuingEntity.fields.legalForm),
  registerEntry: Schema.optionalKey(IssuingEntity.fields.registerEntry),
  email: Schema.optionalKey(IssuingEntity.fields.email),
  phone: Schema.optionalKey(IssuingEntity.fields.phone),
  web: Schema.optionalKey(IssuingEntity.fields.web),
  taxRegime: Schema.optionalKey(TaxRegimePeriod),
});
const DefaultsPatch = Schema.Struct({
  currency: Schema.optionalKey(WorkspaceDefaults.fields.currency),
  language: Schema.optionalKey(WorkspaceDefaults.fields.language),
  dueDays: Schema.optionalKey(WorkspaceDefaults.fields.dueDays),
  paymentMethod: Schema.optionalKey(WorkspaceDefaults.fields.paymentMethod),
  defaultNote: Schema.optionalKey(WorkspaceDefaults.fields.defaultNote),
  paymentRounding: Schema.optionalKey(WorkspaceDefaults.fields.paymentRounding),
  paymentTaxDocumentAutoSend: Schema.optionalKey(
    WorkspaceDefaults.fields.paymentTaxDocumentAutoSend,
  ),
});
const ReminderPatch = Schema.Struct({
  enabled: Schema.optionalKey(ReminderSchedule.fields.enabled),
  proformas: Schema.optionalKey(ReminderSchedule.fields.proformas),
  offsetsDays: Schema.optionalKey(ReminderSchedule.fields.offsetsDays),
});
const SettingsPatch = Schema.Struct({
  slug: Schema.optionalKey(WorkspaceSlug),
  defaults: DefaultsPatch.pipe(Schema.NullOr, Schema.optionalKey),
  emailTexts: Schema.optional(EmailTexts),
  reminderPolicy: ReminderPatch.pipe(Schema.NullOr, Schema.optionalKey),
  branding: BrandingPatch.pipe(Schema.NullOr, Schema.optionalKey),
});
const BankAccountPatch = Schema.Struct({
  name: Schema.optionalKey(BankAccount.fields.name),
  iban: Schema.optionalKey(BankAccount.fields.iban),
  bic: Schema.optionalKey(BankAccount.fields.bic),
  currency: Schema.optionalKey(BankAccount.fields.currency),
  isDefault: Schema.optionalKey(BankAccount.fields.isDefault),
});
const MemberRoleInput = Schema.Struct({ role: InvitationRole });
const InvitationInput = Schema.Struct({ email: Schema.NonEmptyString, role: InvitationRole });
const OwnershipInput = Schema.Struct({ to: UserId });
const DemoApiKeyCreate = ApiKeyCreate.mapMembers(([preset, custom]) => [
  preset,
  custom.pipe(
    Schema.fieldsAssign({
      scopes: custom.fields.scopes.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(["documents:read"])),
      ),
    }),
  ),
]);
const PasskeyRegistration = Schema.Struct({
  name: Schema.optionalKey(PasskeyItem.fields.name),
  response: Schema.Unknown,
});
const PasskeyUpdate = Schema.Struct({ id: PasskeyItem.fields.id, name: PasskeyItem.fields.name });
const PasskeyDelete = Schema.Struct({ id: PasskeyItem.fields.id });
const SessionRevoke = Schema.Struct({ token: SessionItem.fields.token });

const applyBrandingPatch = (store: DemoStore, patch: BrandingPatch | null | undefined) => {
  const current = store.workspace.branding;
  return {
    ...current,
    pdfTemplate: patch?.pdfTemplate ?? current.pdfTemplate,
    accentColor: patch?.accentColor ?? current.accentColor,
    footerText: patch?.footerText === undefined ? current.footerText : patch.footerText,
    theme: patch?.theme === undefined ? current.theme : patch.theme,
  };
};

const brandingView = (store: DemoStore): BrandingView => ({
  ...store.workspace.branding,
  resolvedTheme: null,
  revision: store.workspace.revision,
});

const invalidBody = () => status(400, { message: "Invalid request body" });

const wire = <S extends Schema.ConstraintEncoder<object>>(
  schema: S,
  value: S["Type"],
  code?: number,
) => {
  const encoded = Schema.encodeOption(schema)(value);
  if (Option.isNone(encoded)) return status(500, { message: "Invalid demo response" });
  return code === undefined ? encoded.value : status(code, encoded.value);
};

const stripWhitespace = Str.replace(/\s+/g, "");
const normalizeIban = (iban: string) => Str.toUpperCase(stripWhitespace(iban));
const nowIso = () => DateTime.formatIso(DateTime.nowUnsafe());

// A fixed ID lets the demo restore an archive after the page reloads.
const demoExportId = ExportId.make(demoId(599));
const demoZip = Uint8Array.of(0x50, 0x4b, 0x05, 0x06, ...new Uint8Array(18));

const demoExportJob = (jobStatus: ExportJobView["status"]): ExportJobView => ({
  id: demoExportId,
  status: jobStatus,
  createdAt: nowIso(),
  readyAt: jobStatus === "ready" ? nowIso() : null,
  expiresAt: null,
  sizeBytes: jobStatus === "ready" ? demoZip.length : null,
});

const counterRun = /(N+)/;

const demoSeriesNumber = (pattern: string, counter: number) =>
  Fn.pipe(
    pattern,
    Str.replace(/YYYY/g, "2026"),
    Str.replace(/YY/g, "26"),
    Str.replace(/MM/g, "11"),
    Str.split(counterRun),
    Arr.map((part, index) =>
      index % 2 === 0 ? part : Str.padStart(part.length, "0")(String(counter)),
    ),
    Arr.join(""),
  );

// Demo handlers mutate their fixtures in place. Hash the serialized snapshot on every read.
const encodeLookup = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));
const demoLookup = <A>(previous: string | null, value: A) => {
  const encoded = encodeLookup(value);
  if (Option.isNone(encoded)) return { _tag: "Denied" };
  const tag = String(Hash.string(encoded.value));
  return previous === tag ? { _tag: "Current" } : { _tag: "Fresh", tag, value };
};

const lookupRoute = (store: DemoStore): DemoRoute => ({
  method: "GET",
  path: "/api/v1/workspaces/:workspaceId/lookups",
  respond: ({ params, query }) => {
    const workspaceId = params["workspaceId"] ?? "";
    return {
      workspace: demoLookup(query.get("workspace"), store.workspace),
      series: demoLookup(
        query.get("series"),
        wire(Schema.Array(NumberingSeriesView), store.series),
      ),
      bankAccounts: demoLookup(query.get("bankAccounts"), store.workspace.bankAccounts),
      templates: demoLookup(query.get("templates"), demoTemplates(store)),
      branding: demoLookup(query.get("branding"), wire(BrandingView, brandingView(store))),
      taxDefaults: demoLookup(query.get("taxDefaults"), demoTaxDefaults({ store, workspaceId })),
      taxProfile: query.has("taxProfile")
        ? demoLookup(query.get("taxProfile"), demoTaxProfile({ store, workspaceId }))
        : undefined,
    };
  },
});

const workspaceSettingsRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId",
    respond: () => store.workspace,
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/:workspaceId/issuing-entity",
    respond: ({ body }) => {
      const decoded = Schema.decodeOption(IssuingEntityPatch)(body ?? {});
      if (Option.isNone(decoded)) return invalidBody();
      const { taxRegime, ...entityPatch } = decoded.value;
      const nextEntity = { ...store.workspace.issuingEntity, ...entityPatch };
      let taxRegimeHistory = store.workspace.taxRegimeHistory;
      if (taxRegime !== undefined) {
        const otherPeriods = Arr.filter(
          taxRegimeHistory,
          (period) => period.effectiveFrom !== taxRegime.effectiveFrom,
        );
        taxRegimeHistory = Arr.sortWith(
          [...otherPeriods, taxRegime],
          (period) => period.effectiveFrom,
          Order.String,
        );
      }
      store.workspace = {
        ...store.workspace,
        name: nextEntity.name,
        issuingEntity: nextEntity,
        taxRegime: taxRegime?.regime ?? store.workspace.taxRegime,
        taxRegimeHistory,
        revision: store.workspace.revision + 1,
      };
      return store.workspace;
    },
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/:workspaceId/settings",
    respond: ({ body }) => {
      const decoded = Schema.decodeOption(SettingsPatch)(body ?? {});
      if (Option.isNone(decoded)) return invalidBody();
      const patch = decoded.value;
      store.workspace = {
        ...store.workspace,
        slug: patch.slug ?? store.workspace.slug,
        defaults: { ...store.workspace.defaults, ...patch.defaults },
        emailTexts: mergeEmailTexts(patch.emailTexts)(store.workspace.emailTexts),
        reminderPolicy: { ...store.workspace.reminderPolicy, ...patch.reminderPolicy },
        branding: applyBrandingPatch(store, patch.branding),
        revision: store.workspace.revision + 1,
      };
      return store.workspace;
    },
  },
];

const updateBankAccount =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ params, body }) => {
    const id = params["bankAccountId"] ?? "";
    const found = Arr.findFirst(store.workspace.bankAccounts, (b) => b.id === id);
    if (Option.isNone(found)) return status(404, { _tag: "NotFound", entity: "BankAccount", id });
    const decoded = Schema.decodeOption(BankAccountPatch)(body ?? {});
    if (Option.isNone(decoded)) return invalidBody();
    const existing = found.value;
    const input = decoded.value;
    const currency = input.currency ?? existing.currency;
    const makeDefault = input.isDefault ?? existing.isDefault;
    const updated: BankAccount = {
      ...existing,
      name: input.name !== undefined ? input.name : existing.name,
      iban: input.iban === undefined ? existing.iban : normalizeIban(input.iban),
      bic: input.bic !== undefined ? input.bic : existing.bic,
      currency,
      isDefault: makeDefault,
      revision: existing.revision + 1,
    };
    store.workspace = {
      ...store.workspace,
      bankAccounts: Arr.map(store.workspace.bankAccounts, (b) => {
        if (b.id === id) return updated;
        if (makeDefault && b.currency === currency) return { ...b, isDefault: false };
        return b;
      }),
    };
    return updated;
  };

const bankAccountRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/bank-accounts",
    respond: () => store.workspace.bankAccounts,
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/bank-accounts",
    respond: ({ body }) => {
      const decoded = Schema.decodeOption(BankAccountPatch)(body ?? {});
      if (Option.isNone(decoded)) return invalidBody();
      const input = decoded.value;
      const currency = input.currency ?? CurrencyCode.make("CZK");
      const makeDefault =
        input.isDefault === true ||
        !Arr.some(store.workspace.bankAccounts, (b) => b.currency === currency);
      const created: BankAccount = {
        id: BankAccountId.make(store.nextId()),
        name: input.name ?? null,
        iban: normalizeIban(input.iban ?? ""),
        bic: input.bic ?? null,
        currency,
        isDefault: makeDefault,
        revision: 1,
      };
      const others = makeDefault
        ? Arr.map(store.workspace.bankAccounts, (b) =>
            b.currency === currency ? { ...b, isDefault: false } : b,
          )
        : store.workspace.bankAccounts;
      store.workspace = { ...store.workspace, bankAccounts: [...others, created] };
      return status(201, created);
    },
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/bank-accounts/:bankAccountId",
    respond: updateBankAccount(store),
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/bank-accounts/:bankAccountId",
    respond: ({ params }) => {
      store.workspace = {
        ...store.workspace,
        bankAccounts: Arr.filter(
          store.workspace.bankAccounts,
          (b) => b.id !== params["bankAccountId"],
        ),
      };
    },
  },
];

const brandingRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/branding",
    respond: () => wire(BrandingView, brandingView(store)),
  },
  {
    method: "PATCH",
    path: "/api/v1/workspaces/:workspaceId/branding",
    respond: ({ body }) => {
      const decoded = Schema.decodeOption(BrandingPatch)(body ?? {});
      if (Option.isNone(decoded)) return invalidBody();
      store.workspace = {
        ...store.workspace,
        branding: applyBrandingPatch(store, decoded.value),
        revision: store.workspace.revision + 1,
      };
      return wire(BrandingView, brandingView(store));
    },
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/branding/:image",
    respond: ({ params }) => {
      const kind = params["image"] === "stamp" ? "stamp" : "logo";
      const ref = {
        contentType: "image/png" as const,
        sizeBytes: 4096,
        updatedAt: nowIso(),
      };
      store.workspace = {
        ...store.workspace,
        branding: { ...store.workspace.branding, [kind]: ref },
        revision: store.workspace.revision + 1,
      };
      return ref;
    },
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/branding/:image",
    respond: ({ params }) => {
      const kind = params["image"] === "stamp" ? "stamp" : "logo";
      store.workspace = {
        ...store.workspace,
        branding: { ...store.workspace.branding, [kind]: null },
        revision: store.workspace.revision + 1,
      };
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/branding/preview-pdf",
    respond: () => new Uint8Array([0x25, 0x50, 0x44, 0x46]),
  },
];

const updateNumberingSeries =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ params, body }) => {
    const found = Arr.findFirst(store.series, (s) => s.id === params["seriesId"]);
    if (Option.isNone(found)) {
      return status(404, { _tag: "NotFound", entity: "NumberingSeries", id: params["seriesId"] });
    }
    const decoded = Schema.decodeUnknownOption(SeriesInput)(body);
    if (Option.isNone(decoded)) return invalidBody();
    const existing = found.value;
    const input = decoded.value;
    const counter = input.nextNumber ?? existing.nextCounter;
    const isDefault = input.isDefault ?? existing.isDefault;
    const updated: NumberingSeriesView = {
      ...existing,
      name: input.name,
      pattern: input.pattern,
      isDefault,
      nextCounter: counter,
      nextNumber: demoSeriesNumber(input.pattern, counter),
    };
    store.series = Arr.map(store.series, (s) => {
      if (s.id === existing.id) return updated;
      if (isDefault && s.kind === existing.kind) return { ...s, isDefault: false };
      return s;
    });
    return wire(NumberingSeriesView, updated);
  };

const numberingSeriesRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/numbering-series",
    respond: () => wire(Schema.Array(NumberingSeriesView), store.series),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/numbering-series",
    respond: ({ body }) => {
      const decoded = Schema.decodeUnknownOption(SeriesInput)(body);
      if (Option.isNone(decoded)) return invalidBody();
      const input = decoded.value;
      const counter = input.nextNumber ?? 1;
      const isDefault =
        input.isDefault === true || !Arr.some(store.series, (s) => s.kind === input.kind);
      const created: NumberingSeriesView = {
        id: NumberingSeriesId.make(store.nextId()),
        kind: input.kind,
        name: input.name,
        pattern: input.pattern,
        isDefault,
        periodKey: "2026",
        nextCounter: counter,
        nextNumber: demoSeriesNumber(input.pattern, counter),
      };
      if (isDefault) {
        store.series = Arr.map(store.series, (s) =>
          s.kind === input.kind ? { ...s, isDefault: false } : s,
        );
      }
      store.series = [...store.series, created];
      return wire(NumberingSeriesView, created, 201);
    },
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/numbering-series/:seriesId",
    respond: updateNumberingSeries(store),
  },
];

const membershipRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/members",
    respond: () => wire(Schema.Array(MemberView), store.members),
  },
  {
    method: "PUT",
    path: "/api/v1/workspaces/:workspaceId/members/:userId/role",
    respond: ({ params, body }) => {
      const decoded = Schema.decodeUnknownOption(MemberRoleInput)(body);
      if (Option.isNone(decoded)) return invalidBody();
      const { role } = decoded.value;
      store.members = Arr.map(store.members, (m) =>
        m.userId === params["userId"] ? { ...m, role } : m,
      );
    },
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/members/:userId",
    respond: ({ params }) => {
      store.members = Arr.filter(store.members, (m) => m.userId !== params["userId"]);
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/members/me/leave",
    respond: () => undefined,
  },
];

const workspaceInvitationRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/invitations",
    respond: () => wire(Schema.Array(InvitationView), store.invitations),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/invitations",
    respond: ({ body }) => {
      const decoded = Schema.decodeUnknownOption(InvitationInput)(body);
      if (Option.isNone(decoded)) return invalidBody();
      const input = decoded.value;
      const now = DateTime.nowUnsafe();
      const created: InvitationView = {
        id: InvitationId.make(store.nextId()),
        email: input.email,
        role: input.role,
        status: "pending",
        invitedBy: { userId: ownerId, name: DEMO_USER.name },
        createdAt: DateTime.formatIso(now),
        expiresAt: now.pipe(DateTime.add({ days: 7 }), DateTime.formatIso),
      };
      store.invitations = [created, ...store.invitations];
      return wire(InvitationView, created, 201);
    },
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/invitations/:invitationId",
    respond: ({ params }) => {
      store.invitations = Arr.filter(store.invitations, (i) => i.id !== params["invitationId"]);
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/invitations/:invitationId/resend",
    respond: () => status(202, null),
  },
];

const workspaceAdministrationRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/ownership-transfer",
    respond: ({ body }) => {
      const decoded = Schema.decodeUnknownOption(OwnershipInput)(body);
      if (Option.isNone(decoded)) return invalidBody();
      const { to } = decoded.value;
      store.members = Arr.map(store.members, (m) => {
        if (m.userId === to) return { ...m, role: "owner" };
        if (m.role === "owner") return { ...m, role: "admin" };
        return m;
      });
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/close",
    respond: () => {
      store.workspace = {
        ...store.workspace,
        closed: true,
        revision: store.workspace.revision + 1,
      };
    },
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/exports",
    respond: () => status(202, demoExportJob("running")),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/exports/:exportId",
    respond: () => demoExportJob("ready"),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/exports/:exportId/file",
    respond: () =>
      new Response(demoZip, {
        headers: {
          "content-type": "application/zip",
          "content-disposition": 'attachment; filename="kvitbit-demo-export.zip"',
        },
      }),
  },
];

const workspaceAccessRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/api-keys",
    respond: () => wire(Schema.Array(ApiKeyView), store.apiKeys),
  },
  {
    method: "POST",
    path: "/api/v1/workspaces/:workspaceId/api-keys",
    respond: ({ body }) => {
      const decoded = Schema.decodeUnknownOption(DemoApiKeyCreate)(body);
      if (Option.isNone(decoded)) return invalidBody();
      const input = decoded.value;
      const expanded = expandAccess(input);
      const keyId = ApiKeyId.make(`demo${store.nextSeq()}abcd`);
      const secret = ApiKeyToken.make(`kvb_${keyId}_9fK2mP7xQ4vL8nR1wT6yB3cH5jD0sA2eF4g`);
      const key: ApiKeyView = {
        id: keyId,
        name: input.name,
        prefix: `kvb_${keyId}`,
        access: expanded.access,
        scopes: [...expanded.scopes],
        createdBy: { userId: ownerId, name: DEMO_USER.name },
        createdAt: nowIso(),
        lastUsedAt: null,
        expiresAt: input.expiresOn === undefined ? null : `${input.expiresOn}T00:00:00.000Z`,
      };
      store.apiKeys = [key, ...store.apiKeys];
      return wire(ApiKeyCreated, { key, secret }, 201);
    },
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/api-keys/:keyId",
    respond: ({ params }) => {
      store.apiKeys = Arr.filter(store.apiKeys, (k) => k.id !== params["keyId"]);
    },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/connected-apps",
    respond: () => wire(Schema.Array(ConnectedAppView), store.connectedApps),
  },
  {
    method: "DELETE",
    path: "/api/v1/workspaces/:workspaceId/connected-apps/:grantId",
    respond: ({ params }) => {
      store.connectedApps = Arr.filter(store.connectedApps, (g) => g.grantId !== params["grantId"]);
    },
  },
];

const preferenceRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/v1/me/preferences",
    respond: () => wire(AccountPreferences, store.preferences),
  },
  {
    method: "PATCH",
    path: "/api/v1/me/preferences",
    respond: ({ body }) => {
      const decoded = Schema.decodeOption(AccountPreferencesPatch)(body ?? {});
      if (Option.isNone(decoded)) return invalidBody();
      const patch = decoded.value;
      store.preferences = {
        ...store.preferences,
        locale: patch.locale === undefined ? store.preferences.locale : patch.locale,
        theme: patch.theme ?? store.preferences.theme,
        revision: store.preferences.revision + 1,
      };
      return wire(AccountPreferences, store.preferences);
    },
  },
];

const accountRoutes: ReadonlyArray<DemoRoute> = [
  { method: "POST", path: "/api/auth/update-user", respond: () => ({ status: true }) },
  { method: "POST", path: "/api/auth/change-email", respond: () => ({ status: true }) },
  { method: "POST", path: "/api/auth/change-password", respond: () => ({ status: true }) },
  {
    method: "GET",
    path: "/api/auth/list-accounts",
    respond: () => [{ id: "acc-cred-1", providerId: "credential" }],
  },
];

const passkeyRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: "/api/auth/passkey/list-user-passkeys",
    respond: () => store.passkeys,
  },
  {
    method: "GET",
    path: "/api/auth/passkey/generate-register-options",
    respond: () => ({
      challenge: "ZGVtby1yZWdpc3Rlci1jaGFsbGVuZ2U",
      rp: { name: "Kvitbit", id: "localhost" },
      user: { id: btoa("demo-user-id"), name: "jana@novak.cz", displayName: "Jana Nováková" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    }),
  },
  {
    method: "POST",
    path: "/api/auth/passkey/verify-registration",
    respond: ({ body }) => {
      const input = Option.getOrUndefined(Schema.decodeUnknownOption(PasskeyRegistration)(body));
      if (input?.response === undefined)
        return status(400, { message: "Registration response is required" });
      const created: PasskeyItem = {
        id: `pk-${store.nextSeq()}`,
        name: input.name ?? "Passkey",
        createdAt: nowIso(),
        deviceType: "singleDevice",
      };
      store.passkeys = [...store.passkeys, created];
      return created;
    },
  },
  {
    method: "POST",
    path: "/api/auth/passkey/update-passkey",
    respond: ({ body }) => {
      const input = Option.getOrUndefined(Schema.decodeUnknownOption(PasskeyUpdate)(body));
      if (input !== undefined) {
        const { id, name } = input;
        store.passkeys = Arr.map(store.passkeys, (p) => (p.id === id ? { ...p, name } : p));
      }
      return { status: true };
    },
  },
  {
    method: "POST",
    path: "/api/auth/passkey/delete-passkey",
    respond: ({ body }) => {
      const id = Option.getOrUndefined(Schema.decodeUnknownOption(PasskeyDelete)(body))?.id;
      if (id !== undefined) store.passkeys = Arr.filter(store.passkeys, (p) => p.id !== id);
      return { status: true };
    },
  },
];

const sessionRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  { method: "GET", path: "/api/auth/list-sessions", respond: () => store.sessions },
  {
    method: "POST",
    path: "/api/auth/revoke-session",
    respond: ({ body }) => {
      const token = Option.getOrUndefined(Schema.decodeUnknownOption(SessionRevoke)(body))?.token;
      if (token === undefined) return status(400, { message: "Session token is required" });
      store.sessions = Arr.filter(store.sessions, (s) => s.token !== token);
      return { status: true };
    },
  },
  {
    method: "POST",
    path: "/api/auth/revoke-other-sessions",
    respond: () => {
      store.sessions = Arr.filter(store.sessions, (s) => s.id === DEMO_CURRENT_SESSION_ID);
      return { status: true };
    },
  },
  { method: "POST", path: "/api/auth/delete-user", respond: () => ({ status: true }) },
];

export const createSettingsRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  ...createAddressBookRoutes(store),
  ...createTaxProfileRoutes(store),
  lookupRoute(store),
  ...workspaceSettingsRoutes(store),
  ...bankAccountRoutes(store),
  ...brandingRoutes(store),
  ...numberingSeriesRoutes(store),
  ...membershipRoutes(store),
  ...workspaceInvitationRoutes(store),
  ...workspaceAdministrationRoutes(store),
  ...workspaceAccessRoutes(store),
  ...preferenceRoutes(store),
  ...accountRoutes,
  ...passkeyRoutes(store),
  ...sessionRoutes(store),
];

export const routes: ReadonlyArray<DemoRoute> = createSettingsRoutes(defaultDemoStore);
