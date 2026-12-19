/**
 * `WorkspacesLive`: the domain `Workspaces` service (core-ports 4.1) over `WorkspacesRepo`,
 * `WorkspaceSeries`, `UserDirectory`, `RegistryLookup`, `BlobStorage` and the narrow ports in
 * ./ports.ts.
 *
 * Error channels: the domain tag states the errors the methods really raise (`Unavailable` on
 * every method, `Conflict{idempotency_mismatch}` on `create`), so the layer needs no cast.
 */

import type {
  AccessEvent,
  AccountCaller,
  Action,
  AuditEntry,
  BankAccountId,
  BrandingImage,
  BrandingPatch,
  Caller,
  DocumentKind,
  FileDownload,
  InvitationId,
  InvitationPeek,
  InvitationView,
  IsoDate,
  Issue,
  MemberCaller,
  MemberView,
  NewWorkspace,
  OnClaimError,
  ProvisionWorkspaceInput,
  RegistryResult,
  RequestOptions,
  Role,
  NumberingSeriesView as SeriesView,
  TaxRegime,
  UserId,
  WorkspaceId,
  WorkspaceSummary,
} from "@kvitbit/domain/contract";
import {
  BankAccountId as BankAccountIdSchema,
  BankAccountView,
  Channel,
  ClientRef,
  Conflict,
  CurrencyCode,
  DocumentKind as DocumentKindSchema,
  Forbidden,
  Hex,
  InvitationId as InvitationIdSchema,
  InvitationView as InvitationViewSchema,
  Locale,
  mergeEmailTexts,
  NotFound,
  NumberingSeriesId as NumberingSeriesIdSchema,
  NumberingSeriesView,
  PdfTemplate,
  ProvisionSeriesInput,
  Role as RoleSchema,
  Scope,
  ThemeSource,
  UserId as UserIdSchema,
  WorkspaceId as WorkspaceIdSchema,
  WorkspaceSlug,
  Workspaces,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import { BlobKey, BlobStorage, BlobTooLarge } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as EffectString from "effect/String";
import { can } from "../../policy/can";
import { checkMembershipChange } from "../../policy/membership";
import { authorize, authorizeInWorkspace, authorizeWorkspaceWrite } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { sha256Hex } from "../../shared/hash";
import { type IdempotencyOptions, lookupReplay, withIdempotency } from "../../shared/idempotency";
import { IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { Alerts } from "../notifications/emit";
import { emailTextIssues } from "./emailTexts";
import {
  BankAccountFields,
  type BankAccountRow,
  BankAccountViewFields,
  type Branding,
  DEFAULT_BRANDING,
  DEFAULT_REMINDERS,
  type InvitationRow,
  type IssuingEntity,
  IssuingEntityPatchFields,
  NewWorkspaceFields,
  type SeriesByKind,
  type SettingsPatchFields as SettingsPatch,
  SettingsPatchFields,
  type StoredImageRef,
  toPublicBranding,
  toPublicImageRef,
  type WorkspaceRow,
  WorkspaceViewFields,
} from "./model";
import {
  BankAccountReferences,
  BankMailFeedRevoker,
  BrandingPreview,
  InvitationDelivery,
  InvitationTokens,
  MemberCredentialsRevoker,
  UserDirectory,
  WorkspaceSeries,
} from "./ports";
import { isValidIco, RegistryLookup } from "./registry";
import { WORKSPACE_SLUG_UNIQUE, WorkspacesRepo } from "./repo";
import {
  BRANDING_IMAGE_MAX_BYTES,
  BRANDING_IMAGE_TYPES,
  decodeInput,
  FOOTER_MAX_LENGTH,
  failIssues,
  IMAGE_SIGNATURE_BYTES,
  INVITATION_LIST_EXPIRED_MILLIS,
  INVITATION_TTL_MILLIS,
  invalid,
  issue,
  isValidBic,
  isValidEmail,
  isValidIban,
  isValidSlug,
  MAX_DUE_DAYS,
  MAX_REMINDER_OFFSETS,
  matchesImageSignature,
  normalizeIban,
  nowIso,
  RESEND_COOLDOWN_MILLIS,
  regimeOn,
  SLUG_ALIAS_TTL_MILLIS,
  slugify,
  storeOnly,
  today,
  withSuffix,
} from "./rules";

type Service = Workspaces["Service"];

/** The domain interface; kept as a named export for tests and callers of `makeWorkspaces`. */
export type WorkspacesImpl = Service;

const isBrandingImageType = Schema.is(Schema.Literals(BRANDING_IMAGE_TYPES));

/** Codec of the `MemberCaller` that `create` stores for request-key replay. */
export const MemberCallerSchema = Schema.TaggedStruct("Member", {
  userId: UserIdSchema,
  workspaceId: WorkspaceIdSchema,
  role: RoleSchema,
  scopes: Schema.Union([Schema.Literal("all"), Schema.Array(Scope)]),
  locale: Locale,
  channel: Channel,
  client: Schema.NullOr(ClientRef),
});

const SeriesInputSchema = Schema.Struct({
  id: Schema.optional(NumberingSeriesIdSchema),
  kind: DocumentKindSchema,
  name: Schema.String,
  pattern: Schema.String,
  nextNumber: Schema.optional(Schema.Finite),
  isDefault: Schema.optional(Schema.Boolean),
});

const InvitePayload = Schema.Struct({ email: Schema.String, role: RoleSchema });

const ProvisionSeriesArray = Schema.Array(ProvisionSeriesInput);

const ProvisionPayload = Schema.Struct({
  workspace: NewWorkspaceFields,
  issuingEntity: Schema.optional(IssuingEntityPatchFields),
  bankAccount: Schema.optional(BankAccountFields),
  series: Schema.optional(ProvisionSeriesArray),
});
type ProvisionPayload = typeof ProvisionPayload.Type;

const ProvisionReplay = Schema.Struct({
  workspaceId: WorkspaceIdSchema,
  view: WorkspaceViewFields,
});

// Small helpers -------------------------------------------------------------------------------

type AuditChange = AuditEntry["changes"][number];
const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));
const jsonString = (value: AuditChange["before"]) => Option.getOrUndefined(encodeJson(value));

/** Changed top-level fields of two records, as audit changes under `prefix`. */
const diff = (
  prefix: string,
  before: Readonly<Record<string, AuditChange["before"]>>,
  after: Readonly<Record<string, AuditChange["before"]>>,
): Array<AuditChange> => {
  const keys = new Set([...EffectRecord.keys(before), ...EffectRecord.keys(after)]);
  const out: Array<AuditChange> = [];
  for (const key of keys) {
    if (jsonString(before[key]) !== jsonString(after[key])) {
      out.push({ path: `${prefix}${key}`, before: before[key] ?? null, after: after[key] ?? null });
    }
  }
  return out;
};

/** W5: a closed Workspace rejects every non-read action. */
const requireOpen = (row: WorkspaceRow, action: Forbidden["action"]) =>
  Effect.fail(Forbidden.make({ action })).pipe(
    Effect.when(Effect.succeed(row.closed)),
    Effect.asVoid,
  );

const seriesKindsFor = (regime: TaxRegime): ReadonlyArray<DocumentKind> =>
  regime === "vat_payer"
    ? ["invoice", "proforma", "payment_tax_document", "credit_note"]
    : ["invoice", "proforma", "credit_note"];

const brandingKey = (workspaceId: WorkspaceId, image: BrandingImage, sha256: string) =>
  BlobKey.make(`branding/${workspaceId}/${image}/${sha256}`);

/** W6: generated-slug inserts retried on a concurrent unique violation before giving up. */
const SLUG_INSERT_ATTEMPTS = 20;

const EMPTY_ADDRESS = { street: "", city: "", postalCode: "", country: "CZ" };

const invitationStatus = (row: InvitationRow, now: string): InvitationView["status"] =>
  row.status === "pending" && row.expiresAt <= now ? "expired" : row.status;

const notPending = () =>
  Conflict.make({ reason: "illegal_transition", detail: "invitation.not_pending" });

const memberCaller = (input: {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
  readonly role: Role;
  readonly scopes: MemberCaller["scopes"];
  readonly locale: MemberCaller["locale"];
  readonly channel: MemberCaller["channel"];
  readonly client: MemberCaller["client"];
}): MemberCaller => ({ _tag: "Member", ...input });

/** Material Theme Builder JSON is at most 64 KB encoded (domain theme.ts). */
const THEME_JSON_MAX_BYTES = 64 * 1024;

/** Raw settings patch before branding domain validation; branding issues keep specific codes. */
const RawSettingsPatchFields = Schema.Struct({
  ...SettingsPatchFields.fields,
  branding: Schema.optional(
    Schema.Struct({
      pdfTemplate: Schema.optional(PdfTemplate),
      accentColor: Schema.optional(Schema.String),
      footerText: Schema.String.pipe(Schema.NullOr, Schema.optional),
      theme: Schema.Unknown.pipe(Schema.NullOr, Schema.optional),
    }),
  ),
});
type RawSettingsPatch = typeof RawSettingsPatchFields.Type;

/** The issue a theme source raises, or null when it is acceptable (contrast is apps/server's). */
const themeIssueOf = (
  theme: NonNullable<RawSettingsPatch["branding"]>["theme"],
): Issue["code"] | null => {
  if (theme === undefined || theme === null) return null;
  if (Predicate.hasProperty(theme, "_tag") && theme._tag === "Seed") {
    return Predicate.hasProperty(theme, "seed") && Schema.is(Hex)(theme.seed)
      ? null
      : "theme.seed_invalid";
  }
  if (Predicate.hasProperty(theme, "_tag") && theme._tag === "MaterialThemeBuilder") {
    if (!(Predicate.hasProperty(theme, "json") && Predicate.isObject(theme.json)))
      return "theme.json_invalid";
    const encoded = encodeJson(theme.json);
    if (Option.isNone(encoded)) return "theme.json_invalid";
    const size = new TextEncoder().encode(encoded.value).byteLength;
    return size > THEME_JSON_MAX_BYTES ? "theme.too_large" : null;
  }
  return Schema.is(ThemeSource)(theme) ? null : "request.malformed";
};

// Branding validation shared by updateSettings and previewBranding.
const brandingIssues = (patch: {
  readonly accentColor?: string | undefined;
  readonly footerText?: string | null | undefined;
  readonly theme?: unknown;
}): Array<Issue> => {
  const issues: Array<Issue> = [];
  const themeIssue = themeIssueOf(patch.theme);
  if (themeIssue !== null) issues.push(issue(["branding", "theme"], themeIssue));
  if (patch.accentColor !== undefined && !Schema.is(Hex)(patch.accentColor)) {
    issues.push(issue(["branding", "accentColor"], "branding.accent_invalid"));
  }
  if (
    patch.footerText !== undefined &&
    patch.footerText !== null &&
    patch.footerText.length > FOOTER_MAX_LENGTH
  ) {
    issues.push(issue(["branding", "footerText"], "request.malformed"));
  }
  return issues;
};

const mergeBranding = (
  current: Branding,
  patch: SettingsPatch["branding"] | BrandingPatch | undefined,
): Branding => {
  if (patch === undefined) return current;
  return {
    ...current,
    pdfTemplate: patch.pdfTemplate ?? current.pdfTemplate,
    accentColor: patch.accentColor ?? current.accentColor,
    footerText: patch.footerText === undefined ? current.footerText : patch.footerText,
    theme: patch.theme === undefined ? current.theme : patch.theme,
  };
};

// The service ---------------------------------------------------------------------------------

interface WorkspaceServices {
  readonly repo: WorkspacesRepo["Service"];
  readonly series: WorkspaceSeries["Service"];
  readonly directory: UserDirectory["Service"];
  readonly registry: RegistryLookup["Service"];
  readonly blobs: BlobStorage["Service"];
  readonly delivery: InvitationDelivery["Service"];
  readonly tokens: InvitationTokens["Service"];
  readonly preview: BrandingPreview["Service"];
  readonly references: BankAccountReferences["Service"];
  readonly feedRevoker: Option.Option<BankMailFeedRevoker["Service"]>;
  readonly credentialsRevoker: Option.Option<MemberCredentialsRevoker["Service"]>;
  readonly alerts: Alerts["Service"];
  readonly store: CoreStore["Service"];
  readonly context: Context.Context<CoreStore | IdGenerator>;
}

const audit = (
  caller: Caller,
  workspaceId: WorkspaceId,
  action: string,
  revision: number | null,
  changes: ReadonlyArray<AuditChange>,
  extra: { readonly actor?: AuditEntry["actor"]; readonly subject?: AuditEntry["subject"] } = {},
) => {
  const entry = {
    workspaceId,
    subject: extra.subject ?? { entity: "Workspace", id: workspaceId },
    action,
    revision,
    changes,
  } as const;
  return appendAudit(caller, extra.actor === undefined ? entry : { ...entry, actor: extra.actor });
};

/** Whether `slug` is free for `workspaceId` (another Workspace's slug or live alias is taken). */
const slugFree = Effect.fn("slugFree")(function* (
  services: Pick<WorkspaceServices, "repo">,
  slug: string,
  workspaceId: WorkspaceId | null,
  now: string,
) {
  const owner = yield* services.repo.findWorkspaceBySlug(slug);
  if (Option.isSome(owner) && owner.value.id !== workspaceId) return false;
  const alias = yield* services.repo.findSlugAlias(slug);
  if (
    Option.isSome(alias) &&
    alias.value.workspaceId !== workspaceId &&
    alias.value.expiresAt > now
  ) {
    return false;
  }
  return true;
});

const accountView = (row: BankAccountRow, workspace: WorkspaceRow): BankAccountViewFields => ({
  id: row.id,
  name: row.name,
  iban: row.iban,
  bic: row.bic,
  currency: row.currency,
  isDefault: workspace.bankAccountByCurrency[row.currency] === row.id,
  revision: row.revision,
});

const activeAccounts = (services: Pick<WorkspaceServices, "repo">, workspaceId: WorkspaceId) =>
  Effect.map(services.repo.listBankAccounts(workspaceId), (all) =>
    EffectArray.filter(all, (a) => a.archivedAt === null),
  );

const defaultSeries = (views: ReadonlyArray<SeriesView>): SeriesByKind =>
  Fn.pipe(
    views,
    EffectArray.filter((view) => view.isDefault),
    EffectArray.map((view) => [view.kind, view.id] as const),
    EffectRecord.fromEntries,
  );

const workspaceViewFields = Effect.fn("workspaceViewFields")(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  row: WorkspaceRow,
) {
  const date = yield* today;
  const accounts = yield* activeAccounts(services, row.id);
  const seriesViews = yield* services.series.list(row.id, date);
  const view: WorkspaceViewFields = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    closed: row.closed,
    revision: row.revision,
    issuingEntity: row.issuingEntity,
    taxRegime: regimeOn(row.taxRegimes, date),
    taxRegimeHistory: row.taxRegimes,
    defaults: { ...row.defaults, preferredSeriesByKind: defaultSeries(seriesViews) },
    reminderPolicy: row.reminders,
    emailTexts: row.emailTexts ?? null,
    bankAccounts: EffectArray.map(accounts, (a) => accountView(a, row)),
    branding: toPublicBranding(row.branding),
  };
  return view;
});

const workspaceView = Effect.fn("workspaceView")(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  row: WorkspaceRow,
) {
  const view = yield* workspaceViewFields(services, row);
  return WorkspaceView.make(view);
});

const names = (services: Pick<WorkspaceServices, "directory">, ids: ReadonlyArray<UserId>) =>
  Effect.map(
    services.directory.lookup([...new Set(ids)]),
    (users) => new Map(EffectArray.map(users, (u) => [u.userId, u])),
  );

const invitationView = (row: InvitationRow, inviterName: string, now: string): InvitationView => ({
  id: row.id,
  email: row.email,
  role: row.role,
  status: invitationStatus(row, now),
  invitedBy: { userId: row.invitedBy, name: inviterName },
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
});

const memberWorkspace = (caller: Caller, action: Forbidden["action"]) =>
  caller._tag === "Member" ? Effect.succeed(caller) : Effect.fail(Forbidden.make({ action }));

/** Starts the invitation email for `row`'s current epoch once the transaction commits. */
const sendAfterCommit = (
  services: Pick<WorkspaceServices, "repo" | "delivery" | "store" | "context">,
  row: InvitationRow,
) =>
  services.store.afterCommit(
    Effect.andThen(
      services.delivery.start({
        workspaceId: row.workspaceId,
        invitationId: row.id,
        epoch: row.sendEpoch,
      }),
      stampStarted(services, row),
    ),
  );

/**
 * J1: records the successful start of `row`'s epoch. The epoch guard keeps a late start from
 * stamping a newer resend. An unstamped epoch is restarted by reconciliation (idempotent per
 * epoch), so a failed stamp is only logged.
 */
const stampStarted = (
  services: Pick<WorkspaceServices, "repo" | "store" | "context">,
  row: InvitationRow,
) =>
  Effect.provideContext(
    services.store.transaction(
      Effect.gen(function* () {
        const current = yield* services.repo.lockInvitation(row.workspaceId, row.id);
        if (current.sendEpoch !== row.sendEpoch || current.workflowStartedAt !== null) return;
        yield* services.repo.updateInvitation(
          { ...current, workflowStartedAt: yield* nowIso },
          current.revision,
        );
      }),
    ),
    services.context,
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("invitation workflow start not recorded", cause),
    ),
  );

const tokenHashOf = (
  services: Pick<WorkspaceServices, "tokens">,
  invitationId: InvitationId,
  epoch: number,
) => Effect.flatMap(services.tokens.token(invitationId, epoch), sha256Hex);

const findByToken = Effect.fn("findByToken")(function* (
  services: Pick<WorkspaceServices, "repo">,
  token: string,
) {
  const tokenHash = yield* sha256Hex(token);
  const found = yield* services.repo.findInvitationByTokenHash(tokenHash);
  if (Option.isNone(found)) return yield* NotFound.make({ entity: "Invitation", id: tokenHash });
  return found.value;
});

/**
 * R1/R1c under the workspace lock: re-reads the actor's membership and re-runs `can` with the
 * stored role, so a request admitted before a demotion, removal or transfer cannot commit a
 * privileged change. Call after `repo.lockWorkspace`. Non-Member callers pass through.
 */
const recheck = Effect.fn("recheck")(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  _workspaceId: WorkspaceId,
  action: Action,
) {
  const { caller: actor } = yield* authorizeWorkspaceWrite(services.repo, caller, action);
  return actor;
});

/**
 * Locks the Workspace for a revision-checked settings write. Closed state (W5) and the stored
 * role (R1) are checked before the revision (C2), so a caller without access learns nothing
 * from a `Conflict{revision_changed, currentRevision}`.
 */
const lockForSettings = Effect.fn("lockForSettings")(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  workspaceId: WorkspaceId,
  expectedRevision: number,
) {
  const row = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
  yield* requireOpen(row, "workspace.settings");
  yield* recheck(services, caller, workspaceId, "workspace.settings");
  if (row.revision !== expectedRevision) {
    return yield* Conflict.make({ reason: "revision_changed", currentRevision: row.revision });
  }
  return row;
});

/**
 * Before field validation and any request-log replay (W5, R1a, C3): a closed Workspace, or an
 * actor whose stored membership no longer allows `action`, gets no cached write result.
 * Returns the actor with its stored role; the locked write rechecks.
 */
const preflight = Effect.fn("preflight")(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  workspaceId: WorkspaceId,
  action: Action,
) {
  const value_1 = yield* storeOnly(services.repo.getWorkspace(workspaceId));
  yield* requireOpen(value_1, action);
  return yield* recheck(services, caller, workspaceId, action);
});

/** Owner/admin gate for invitations to the `admin` role (R1c). */
const manageAdminsFor = Effect.fnUntraced(function* (caller: Caller, role: InvitationRow["role"]) {
  if (role === "admin" && !can(caller, "member.manageAdmins")) {
    return yield* Forbidden.make({ action: "member.manageAdmins" });
  }
});

// Account caller ----------------------------------------------------------------------------

type CreateWorkspaceServices = Pick<WorkspaceServices, "repo" | "series" | "store">;

interface SlugCandidate {
  readonly slug: string;
  readonly suffix: number | null;
}

const generatedSlug = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  base: string,
  now: string,
  firstSuffix: number,
) {
  let suffix = firstSuffix;
  let slug = suffix === 1 ? base : withSuffix(base, suffix);
  while (!(yield* slugFree(services, slug, null, now))) {
    suffix++;
    slug = withSuffix(base, suffix);
  }
  return { slug, suffix };
});

const firstWorkspaceSlug = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  requested: string | undefined,
  base: string,
  now: string,
) {
  if (requested === undefined) return yield* generatedSlug(services, base, now, 1);
  if (!isValidSlug(requested)) return yield* invalid(["slug"], "workspace.slug_invalid");
  if (!(yield* slugFree(services, requested, null, now))) {
    return yield* invalid(["slug"], "workspace.slug_taken");
  }
  return { slug: requested, suffix: null };
});

// W6: use a savepoint so losing a generated slug to another transaction permits a retry.
const insertNewWorkspace = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  row: WorkspaceRow,
  initial: SlugCandidate,
  base: string,
) {
  let candidate = initial;
  for (let attempt = 1; ; attempt++) {
    const inserted = yield* Effect.result(
      services.store.transaction(
        services.repo.insertWorkspace({ ...row, slug: WorkspaceSlug.make(candidate.slug) }),
      ),
    );
    if (inserted._tag === "Success") return candidate.slug;
    const error = inserted.failure;
    if (error._tag !== "UniqueViolation") return yield* error;
    // A different unique constraint (such as a duplicate fresh id) is a defect.
    if (error.constraint !== WORKSPACE_SLUG_UNIQUE) return yield* Effect.die(error);
    if (candidate.suffix === null || attempt >= SLUG_INSERT_ATTEMPTS)
      return yield* invalid(["slug"], "workspace.slug_taken");
    candidate = yield* generatedSlug(services, base, row.createdAt, candidate.suffix + 1);
  }
});

const initialIssuingEntity = (
  caller: AccountCaller,
  record: RegistryResult | null,
  name: string,
  ico: string | undefined,
): IssuingEntity => ({
  name: record?.name ?? name,
  ico: ico === undefined || ico === "" ? null : ico,
  dic: record?.dic ?? null,
  address: record?.address ?? EMPTY_ADDRESS,
  legalForm: record?.legalForm ?? null,
  registerEntry: record?.registerEntry ?? null,
  email: caller.email,
  phone: null,
  web: null,
});

const newWorkspaceRow = (
  caller: AccountCaller,
  fields: NewWorkspaceFields,
  details: {
    readonly workspaceId: WorkspaceId;
    readonly slug: string;
    readonly name: string;
    readonly regime: TaxRegime;
    readonly issuingEntity: IssuingEntity;
    readonly now: string;
    readonly date: IsoDate;
  },
): WorkspaceRow => {
  const { workspaceId, slug, name, regime, issuingEntity, now, date } = details;
  return {
    id: workspaceId,
    workspaceId,
    revision: 1,
    slug: WorkspaceSlug.make(slug),
    name,
    closed: false,
    closedAt: null,
    createdAt: now,
    issuingEntity,
    taxRegimes: [{ regime, effectiveFrom: date }],
    defaults: {
      currency: fields.defaults?.currency ?? CurrencyCode.make("CZK"),
      language: fields.defaults?.language ?? caller.locale,
      dueDays: 14,
      paymentMethod: "bank_transfer",
      defaultNote: null,
      paymentRounding: "none",
      paymentTaxDocumentAutoSend: false,
    },
    bankAccountByCurrency: {},
    reminders: DEFAULT_REMINDERS,
    branding: DEFAULT_BRANDING,
  };
};

const registerWorkspaceOwner = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  caller: AccountCaller,
  row: WorkspaceRow,
  regime: TaxRegime,
  slug: string,
) {
  const { id: workspaceId, name, createdAt: now } = row;
  yield* storeOnly(
    services.repo.insertMembership({
      id: yield* newId(),
      workspaceId,
      revision: 1,
      userId: caller.userId,
      role: "owner",
      joinedAt: now,
      removedAt: null,
    }),
  );
  yield* services.series.ensureDefaults(workspaceId, seriesKindsFor(regime));
  yield* audit(
    caller,
    workspaceId,
    "workspace.create",
    1,
    [
      { path: "slug", before: null, after: slug },
      { path: "name", before: null, after: name },
      { path: `members.${caller.userId}`, before: null, after: "owner" },
    ],
    {
      actor: {
        _tag: "Member",
        userId: caller.userId,
        channel: caller.channel,
        client: null,
      },
    },
  );
  return memberCaller({
    userId: caller.userId,
    workspaceId,
    role: "owner",
    scopes: "all",
    locale: caller.locale,
    channel: caller.channel,
    client: null,
  });
});

const createBody = Effect.fn("createBody")(function* (
  services: CreateWorkspaceServices,
  caller: AccountCaller,
  fields: NewWorkspaceFields,
  ico: string | undefined,
  record: RegistryResult | null,
) {
  const name = EffectString.trim(fields.name ?? record?.name ?? "");
  if (name === "") return yield* invalid(["name"], "request.malformed");
  const now = yield* nowIso;
  const date = yield* today;
  const base = slugify(name);
  const candidate = yield* firstWorkspaceSlug(services, fields.slug, base, now);
  const workspaceId = yield* newId(WorkspaceIdSchema.make);
  const regime = fields.taxRegime ?? "non_vat_payer";
  const issuingEntity = initialIssuingEntity(caller, record, name, ico);
  const row = newWorkspaceRow(caller, fields, {
    workspaceId,
    slug: candidate.slug,
    name,
    regime,
    issuingEntity,
    now,
    date,
  });
  const slug = yield* insertNewWorkspace(services, row, candidate, base);
  return yield* registerWorkspaceOwner(services, caller, row, regime, slug);
});

const resolveWorkspaceRegistry = Effect.fnUntraced(function* <Result, Payload>(
  services: Pick<WorkspaceServices, "registry">,
  ico: string | undefined,
  locale: Locale,
  idempotency: IdempotencyOptions<Result, Payload, OnClaimError>,
) {
  if (ico === undefined || ico === "") return { _tag: "Create", record: null } as const;

  // C3: replay a committed key before registry I/O using a read-only lookup.
  if (idempotency.key !== undefined) {
    const replayed = yield* lookupReplay(idempotency);
    if (Option.isSome(replayed)) return { _tag: "Replay", value: replayed.value } as const;
  }
  const record = yield* services.registry.lookup(ico, locale);
  return { _tag: "Create", record } as const;
});

const create = Effect.fnUntraced(function* <E extends OnClaimError = never>(
  services: CreateWorkspaceServices & Pick<WorkspaceServices, "registry">,
  caller: Caller,
  input: NewWorkspace,
  opts?: RequestOptions<E>,
) {
  yield* authorize(caller, "workspace.create");
  if (caller._tag !== "Account") return yield* Forbidden.make({ action: "workspace.create" });
  const fields = yield* decodeInput(NewWorkspaceFields, input);
  const ico =
    fields.ico === undefined || fields.ico === null ? undefined : EffectString.trim(fields.ico);
  const idempotency = {
    scope: { _tag: "User", userId: caller.userId } as const,
    key: opts?.requestKey,
    onClaim: opts?.onClaim,
    method: "Workspaces.create",
    // The decoded fields: the slug is a plain string here, so an invalid slug reaches
    // the slug rule below instead of failing the fingerprint encoding.
    payload: { schema: NewWorkspaceFields, value: fields },
    result: MemberCallerSchema,
  };
  const registryLocale = fields.defaults?.language ?? caller.locale;
  const resolved = yield* resolveWorkspaceRegistry(services, ico, registryLocale, idempotency);
  const created =
    resolved._tag === "Replay"
      ? resolved.value
      : yield* withIdempotency(
          idempotency,
          createBody(services, caller, fields, ico, resolved.record),
        );
  // A replay returns the stored caller; rebuild it from the membership as it is now, so a
  // creator who left or was demoted since does not get a stale owner caller back (R1a).
  const membership = yield* services.repo.findMembership(created.workspaceId, caller.userId);
  if (Option.isNone(membership)) {
    return yield* Forbidden.make({ action: "workspace.enter" });
  }
  return memberCaller({
    userId: caller.userId,
    workspaceId: created.workspaceId,
    role: membership.value.role,
    scopes: "all",
    locale: caller.locale,
    channel: caller.channel,
    client: null,
  });
});

type ProvisionWorkspaceServices = CreateWorkspaceServices &
  WorkspaceBankServices &
  Pick<WorkspaceServices, "registry">;

const decodeProvisionBankAccount = Effect.fnUntraced(function* (
  input: ProvisionWorkspaceInput["bankAccount"],
) {
  if (input === undefined) return { bankAccount: undefined, bankIds: undefined };
  const bankAccount = yield* decodeInput(BankAccountFields, input);
  if (bankAccount.id !== undefined) {
    return yield* invalid(["bankAccount", "id"], "request.malformed");
  }
  const bankIds = yield* bankIdentifiers(bankAccount);
  return { bankAccount, bankIds };
});

const decodeProvisionInput = Effect.fnUntraced(function* (input: ProvisionWorkspaceInput) {
  const workspace = yield* decodeInput(NewWorkspaceFields, input.workspace);
  const issuingEntity =
    input.issuingEntity === undefined
      ? undefined
      : yield* decodeInput(IssuingEntityPatchFields, input.issuingEntity);
  const { bankAccount, bankIds } = yield* decodeProvisionBankAccount(input.bankAccount);
  const series =
    input.series === undefined ? undefined : yield* decodeInput(ProvisionSeriesArray, input.series);
  const payload = {
    workspace,
    ...EffectRecord.filter({ issuingEntity, bankAccount, series }, Predicate.isNotUndefined),
  } satisfies ProvisionPayload;
  return { payload, bankIds };
});

const applyProvisionSeries = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  member: MemberCaller,
  series: ReadonlyArray<ProvisionSeriesInput>,
) {
  const date = yield* today;
  const workspace = yield* storeOnly(services.repo.lockWorkspace(member.workspaceId));
  for (const item of series) {
    const { view, before } = yield* services.series
      .configure(member.workspaceId, item, date)
      .pipe(Effect.catchTag("NotFound", Effect.die));
    yield* audit(member, member.workspaceId, "workspace.series.configure", workspace.revision, [
      { path: `series.${view.id}`, before, after: view },
    ]);
  }
});

const provisionBody = Effect.fn("provisionBody")(function* (
  services: CreateWorkspaceServices & WorkspaceBankServices,
  caller: AccountCaller,
  payload: ProvisionPayload,
  bankIds: Pick<BankAccountRow, "iban" | "bic"> | undefined,
  ico: string | undefined,
  record: RegistryResult | null,
) {
  const member = yield* createBody(services, caller, payload.workspace, ico, record);
  if (payload.issuingEntity !== undefined) {
    const row = yield* storeOnly(services.repo.lockWorkspace(member.workspaceId));
    yield* applyIssuingEntityPatch(services, member, row, payload.issuingEntity);
  }
  if (payload.bankAccount !== undefined && bankIds !== undefined) {
    yield* saveBankAccountLocked(
      services,
      member,
      member,
      member.workspaceId,
      payload.bankAccount,
      bankIds,
    ).pipe(Effect.catchTag("NotFound", Effect.die));
  }
  if (payload.series !== undefined && payload.series.length > 0) {
    yield* applyProvisionSeries(services, member, payload.series);
  }
  const finalRow = yield* storeOnly(services.repo.getWorkspace(member.workspaceId));
  const view = yield* workspaceViewFields(services, finalRow);
  return { workspaceId: member.workspaceId, view };
});

const provision = Effect.fnUntraced(function* <E extends OnClaimError = never>(
  services: ProvisionWorkspaceServices,
  caller: Caller,
  input: ProvisionWorkspaceInput,
  opts?: RequestOptions<E>,
) {
  yield* authorize(caller, "workspace.create");
  if (caller._tag !== "Account") return yield* Forbidden.make({ action: "workspace.create" });
  const { payload, bankIds } = yield* decodeProvisionInput(input);
  const ico =
    payload.workspace.ico === undefined || payload.workspace.ico === null
      ? undefined
      : EffectString.trim(payload.workspace.ico);
  const idempotency = {
    scope: { _tag: "User", userId: caller.userId } as const,
    key: opts?.requestKey,
    onClaim: opts?.onClaim,
    method: "Workspaces.provision",
    payload: { schema: ProvisionPayload, value: payload },
    result: ProvisionReplay,
  };
  const registryLocale = payload.workspace.defaults?.language ?? caller.locale;
  const resolved = yield* resolveWorkspaceRegistry(services, ico, registryLocale, idempotency);
  const provisioned =
    resolved._tag === "Replay"
      ? resolved.value
      : yield* withIdempotency(
          idempotency,
          provisionBody(services, caller, payload, bankIds, ico, resolved.record),
        );
  const membership = yield* services.repo.findMembership(provisioned.workspaceId, caller.userId);
  if (Option.isNone(membership)) {
    return yield* Forbidden.make({ action: "workspace.enter" });
  }
  return WorkspaceView.make(provisioned.view);
});

const listMine = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  ...[caller]: Parameters<WorkspacesImpl["listMine"]>
) {
  yield* authorize(caller, "workspace.listMine");
  if (caller._tag !== "Account") return yield* Forbidden.make({ action: "workspace.listMine" });
  const date = yield* today;
  const memberships = yield* services.repo.listMembershipsOfUser(caller.userId);
  const out: Array<WorkspaceSummary> = [];
  for (const membership of memberships) {
    const row = yield* storeOnly(services.repo.getWorkspace(membership.workspaceId));
    const members = yield* services.repo.listMembers(row.id);
    out.push({
      id: row.id,
      slug: row.slug,
      name: row.name,
      role: membership.role,
      memberCount: members.length,
      taxRegime: regimeOn(row.taxRegimes, date),
      closed: row.closed,
    });
  }
  return out.sort(
    (a, b) => EffectString.localeCompare(b.name)(a.name) || EffectString.localeCompare(b.id)(a.id),
  );
});

const enter = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  ...[caller, workspace, opts]: Parameters<WorkspacesImpl["enter"]>
) {
  yield* authorize(caller, "workspace.enter");
  if (caller._tag !== "Account") return yield* Forbidden.make({ action: "workspace.enter" });
  const membership = yield* services.repo.findMembership(workspace, caller.userId);
  if (Option.isNone(membership)) {
    return yield* NotFound.make({ entity: "Workspace", id: workspace });
  }
  return memberCaller({
    userId: caller.userId,
    workspaceId: workspace,
    role: membership.value.role,
    scopes: opts.scopes,
    locale: caller.locale,
    channel: opts.channel,
    client: opts.client ?? null,
  });
});

const checkInvitationAcceptance = Effect.fnUntraced(function* (
  caller: AccountCaller,
  invitation: InvitationRow,
  tokenHash: InvitationRow["tokenHash"],
  now: string,
) {
  if (invitation.tokenHash !== tokenHash) {
    return yield* NotFound.make({ entity: "Invitation", id: "token" });
  }
  if (invitationStatus(invitation, now) !== "pending") return yield* notPending();
  if (invitation.emailLower !== EffectString.toLowerCase(EffectString.trim(caller.email))) {
    return yield* Forbidden.make({ action: "invitation.accept" });
  }
});

const joinInvitedWorkspace = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: AccountCaller,
  workspaceId: WorkspaceId,
  invitedRole: Role,
  now: string,
) {
  const existing = yield* services.repo.findMembership(workspaceId, caller.userId);
  const role: Role = Option.isSome(existing) ? existing.value.role : invitedRole;
  if (Option.isNone(existing)) {
    // A removed membership is reactivated: the unique index is per (workspace, user).
    const removed = yield* services.repo.findMembershipRecord(workspaceId, caller.userId);
    if (Option.isSome(removed)) {
      yield* storeOnly(
        services.repo.updateMembership(
          { ...removed.value, role, joinedAt: now, removedAt: null },
          removed.value.revision,
        ),
      );
    } else {
      yield* storeOnly(
        services.repo.insertMembership({
          id: yield* newId(),
          workspaceId,
          revision: 1,
          userId: caller.userId,
          role,
          joinedAt: now,
          removedAt: null,
        }),
      );
    }
  }
  return { role, wasMember: Option.isSome(existing) };
});

const acceptInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store" | "alerts">,
  ...[caller, token]: Parameters<WorkspacesImpl["acceptInvitation"]>
) {
  yield* authorize(caller, "invitation.accept");
  if (caller._tag !== "Account") return yield* Forbidden.make({ action: "invitation.accept" });
  return yield* services.store.transaction(
    Effect.gen(function* () {
      const found = yield* findByToken(services, token);
      // Lock order everywhere: workspace, then invitation (resend and revoke do the same).
      const workspace = yield* storeOnly(services.repo.lockWorkspace(found.workspaceId));
      yield* requireOpen(workspace, "invitation.accept");
      const invitation = yield* services.repo.lockInvitation(found.workspaceId, found.id);
      const now = yield* nowIso;
      yield* checkInvitationAcceptance(caller, invitation, found.tokenHash, now);
      const { role, wasMember } = yield* joinInvitedWorkspace(
        services,
        caller,
        workspace.id,
        invitation.role,
        now,
      );
      yield* storeOnly(
        services.repo.updateInvitation(
          { ...invitation, status: "accepted", acceptedBy: caller.userId },
          invitation.revision,
        ),
      );
      yield* audit(
        caller,
        workspace.id,
        "invitation.accept",
        workspace.revision,
        [
          {
            path: `invitations.${invitation.id}.status`,
            before: "pending",
            after: "accepted",
          },
          ...(wasMember ? [] : [{ path: `members.${caller.userId}`, before: null, after: role }]),
        ],
        {
          actor: {
            _tag: "Member",
            userId: caller.userId,
            channel: caller.channel,
            client: null,
          },
        },
      );
      if (!wasMember) {
        yield* services.alerts.emit({
          workspaceId: workspace.id,
          params: { topic: "member.joined", version: 1, userId: caller.userId, role },
          actorUserId: caller.userId,
          resource: { type: "Member", id: caller.userId },
          dedupeKey: `member.joined:${invitation.id}`,
        });
      }
      return memberCaller({
        userId: caller.userId,
        workspaceId: workspace.id,
        role,
        scopes: "all",
        locale: caller.locale,
        channel: caller.channel,
        client: null,
      });
    }),
  );
});

const lookupCompany = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "registry">,
  ...[caller, ico]: Parameters<WorkspacesImpl["lookupCompany"]>
) {
  // R1e: Account callers hold registry.lookup; Members need contact.read.
  yield* authorize(caller, caller._tag === "Member" ? "contact.read" : "registry.lookup");
  const trimmed = EffectString.trim(ico);
  const locale: Locale = caller._tag === "System" ? "cs" : caller.locale;
  const result = yield* services.registry.lookup(trimmed, locale);
  if (result === null) return yield* NotFound.make({ entity: "Contact", id: trimmed });
  return result;
});

const peekInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  ...[caller]: Parameters<WorkspacesImpl["peekInvitation"]>
) {
  // The invitation page sees only NotFound, whoever asks.
  yield* Effect.mapError(authorize(caller, "invitation.peek"), () =>
    NotFound.make({ entity: "Invitation", id: "token" }),
  );
  if (caller._tag !== "InvitationHolder") {
    return yield* NotFound.make({ entity: "Invitation", id: "token" });
  }
  const invitation = yield* findByToken(services, caller.token);
  const workspace = yield* storeOnly(services.repo.getWorkspace(invitation.workspaceId));
  const inviter = (yield* names(services, [invitation.invitedBy])).get(invitation.invitedBy);
  const at = yield* nowIso;
  const peek: InvitationPeek = {
    workspaceName: workspace.name,
    inviterName: inviter?.name ?? "",
    role: invitation.role,
    email: invitation.email,
    status: invitationStatus(invitation, at),
    expiresAt: invitation.expiresAt,
  };
  return peek;
});

// Member caller ----------------------------------------------------------------------------
const readCurrent = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  ...[caller]: Parameters<WorkspacesImpl["current"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.read");
  const value_1 = yield* storeOnly(services.repo.getWorkspace(workspaceId));
  return yield* workspaceView(services, value_1);
});

type WorkspaceSettingsServices = Pick<WorkspaceServices, "repo" | "series" | "store">;

const issuingEntityIssues = (
  fields: IssuingEntityPatchFields,
  previous: WorkspaceRow["taxRegimes"][number] | undefined,
): ReadonlyArray<Issue> => {
  const issues: Array<Issue> = [];
  if (fields.name !== undefined && EffectString.trim(fields.name) === "") {
    issues.push(issue(["name"], "request.malformed"));
  }
  if (fields.ico !== undefined && fields.ico !== null && !isValidIco(fields.ico)) {
    issues.push(issue(["ico"], "ico.checksum"));
  }
  if (fields.email !== undefined && fields.email !== null && !isValidEmail(fields.email)) {
    issues.push(issue(["email"], "request.malformed"));
  }
  if (
    fields.taxRegime !== undefined &&
    previous !== undefined &&
    fields.taxRegime.effectiveFrom < previous.effectiveFrom
  ) {
    issues.push(issue(["taxRegime", "effectiveFrom"], "request.malformed"));
  }
  return issues;
};

const nextTaxRegimes = (
  periods: WorkspaceRow["taxRegimes"],
  change: IssuingEntityPatchFields["taxRegime"],
) => {
  const last = periods.at(-1);
  if (change === undefined || last === undefined) return periods;
  if (change.regime === last.regime) return periods;

  // W2: keep the baseline even when a change takes effect on creation day.
  return periods.length > 1 && change.effectiveFrom === last.effectiveFrom
    ? [...periods.slice(0, -1), change]
    : [...periods, change];
};

const replaceIfDefined = <A>(replacement: A | undefined, previous: A): A =>
  replacement === undefined ? previous : replacement;

const mergeIssuingEntity = (
  previous: IssuingEntity,
  patch: Omit<IssuingEntityPatchFields, "taxRegime">,
): IssuingEntity => ({
  name: patch.name === undefined ? previous.name : EffectString.trim(patch.name),
  address: patch.address ?? previous.address,
  ico: replaceIfDefined(patch.ico, previous.ico),
  dic: replaceIfDefined(patch.dic, previous.dic),
  legalForm: replaceIfDefined(patch.legalForm, previous.legalForm),
  registerEntry: replaceIfDefined(patch.registerEntry, previous.registerEntry),
  email: replaceIfDefined(patch.email, previous.email),
  phone: replaceIfDefined(patch.phone, previous.phone),
  web: replaceIfDefined(patch.web, previous.web),
});

const applyIssuingEntityPatch = Effect.fnUntraced(function* (
  services: WorkspaceSettingsServices,
  caller: Caller,
  row: WorkspaceRow,
  fields: IssuingEntityPatchFields,
) {
  const workspaceId = row.id;
  const { taxRegime, ...entityPatch } = fields;
  yield* failIssues(issuingEntityIssues(fields, row.taxRegimes.at(-1)));
  const taxRegimes = nextTaxRegimes(row.taxRegimes, taxRegime);
  const issuingEntity = mergeIssuingEntity(row.issuingEntity, entityPatch);
  const next = yield* storeOnly(
    services.repo.updateWorkspace({ ...row, issuingEntity, taxRegimes }, row.revision),
  );
  if (taxRegime?.regime === "vat_payer") {
    yield* services.series.ensureDefaults(workspaceId, ["payment_tax_document"]);
  }
  yield* audit(caller, workspaceId, "workspace.issuingEntity.update", next.revision, [
    ...diff("issuingEntity.", row.issuingEntity, issuingEntity),
    ...(taxRegimes === row.taxRegimes
      ? []
      : [{ path: "taxRegimes", before: row.taxRegimes, after: taxRegimes }]),
  ]);
  return yield* workspaceView(services, next);
});

const updateIssuingEntity = Effect.fnUntraced(function* (
  services: WorkspaceSettingsServices,
  ...[caller, patch, expectedRevision]: Parameters<WorkspacesImpl["updateIssuingEntity"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  const fields = yield* decodeInput(IssuingEntityPatchFields, patch);
  return yield* services.store.transaction(
    Effect.gen(function* () {
      const row = yield* lockForSettings(services, workspaceCaller, workspaceId, expectedRevision);
      return yield* applyIssuingEntityPatch(services, caller, row, fields);
    }),
  );
});

const settingsIdentity = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  row: WorkspaceRow,
  fields: RawSettingsPatch,
  now: string,
) {
  const issues: Array<Issue> = [];
  const name = fields.name === undefined ? undefined : EffectString.trim(fields.name);
  if (name === "") issues.push(issue(["name"], "request.malformed"));

  const { slug } = fields;
  const slugChanged = slug !== undefined && slug !== row.slug;
  if (slug !== undefined) {
    if (!isValidSlug(slug)) {
      issues.push(issue(["slug"], "workspace.slug_invalid"));
    } else if (slugChanged && !(yield* slugFree(services, slug, row.id, now))) {
      issues.push(issue(["slug"], "workspace.slug_taken"));
    }
  }
  return { name, slugChanged, issues };
});

const preferredSeriesChanges = (
  seriesViews: ReadonlyArray<SeriesView>,
  preferred: SeriesByKind | undefined,
) => {
  const issues: Array<Issue> = [];
  const promote: Array<SeriesView> = [];
  for (const kind of DocumentKindSchema.literals) {
    const id = preferred?.[kind];
    if (id === undefined) continue;
    const target = EffectArray.findFirst(seriesViews, (s) => s.id === id && s.kind === kind);
    if (Option.isNone(target)) {
      issues.push(issue(["defaults", "preferredSeriesByKind", kind], "request.malformed"));
    } else if (!target.value.isDefault) promote.push(target.value);
  }
  return { issues, promote };
};

const reminderOffsetsIssue = (
  offsets: NonNullable<SettingsPatch["reminderPolicy"]>["offsetsDays"],
): Issue | null =>
  offsets !== undefined &&
  (offsets.length > MAX_REMINDER_OFFSETS ||
    EffectArray.some(offsets, (d) => d < 1 || d > MAX_DUE_DAYS) ||
    new Set(offsets).size !== offsets.length)
    ? issue(["reminderPolicy", "offsetsDays"], "request.malformed")
    : null;

const mergeWorkspaceDefaults = (
  row: WorkspaceRow,
  defaults: NonNullable<SettingsPatch["defaults"]>,
): WorkspaceRow["defaults"] => ({
  currency: defaults.currency ?? row.defaults.currency,
  language: defaults.language ?? row.defaults.language,
  dueDays: defaults.dueDays ?? row.defaults.dueDays,
  paymentMethod: defaults.paymentMethod ?? row.defaults.paymentMethod,
  defaultNote: defaults.defaultNote === undefined ? row.defaults.defaultNote : defaults.defaultNote,
  paymentRounding: defaults.paymentRounding ?? row.defaults.paymentRounding,
  paymentTaxDocumentAutoSend:
    defaults.paymentTaxDocumentAutoSend ?? row.defaults.paymentTaxDocumentAutoSend,
});

const mergeReminderPolicy = (
  row: WorkspaceRow,
  fields: RawSettingsPatch,
): WorkspaceRow["reminders"] => {
  const offsets = fields.reminderPolicy?.offsetsDays;
  return {
    enabled: fields.reminderPolicy?.enabled ?? row.reminders.enabled,
    proformas: fields.reminderPolicy?.proformas ?? row.reminders.proformas,
    offsetsDays:
      offsets === undefined ? row.reminders.offsetsDays : EffectArray.sort(offsets, Order.Number),
  };
};

const saveSettingsRow = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  row: WorkspaceRow,
  next: WorkspaceRow,
  slugChanged: boolean,
  now: string,
) {
  const workspaceId = row.id;
  if (slugChanged) {
    const target = yield* services.repo.findSlugAlias(next.slug);
    if (Option.isSome(target)) yield* storeOnly(services.repo.removeSlugAlias(target.value));
    const stale = yield* services.repo.findSlugAlias(row.slug);
    if (Option.isSome(stale)) yield* storeOnly(services.repo.removeSlugAlias(stale.value));
  }
  const saved = yield* services.repo.updateWorkspace(next, row.revision).pipe(
    Effect.catchTags({
      NotFound: Effect.die,
      UniqueViolation: () => Effect.fail(invalid(["slug"], "workspace.slug_taken")),
    }),
  );
  if (slugChanged) {
    yield* storeOnly(
      services.repo.insertSlugAlias({
        id: yield* newId(),
        workspaceId,
        revision: 1,
        slug: row.slug,
        expiresAt: DateTime.makeUnsafe(now).pipe(
          DateTime.addDuration(SLUG_ALIAS_TTL_MILLIS),
          DateTime.formatIso,
        ),
      }),
    );
  }
  return saved;
});

const promoteSeries = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "series">,
  workspaceId: WorkspaceId,
  date: IsoDate,
  promote: ReadonlyArray<SeriesView>,
) {
  for (const target of promote) {
    yield* Effect.catchTag(
      services.series.configure(
        workspaceId,
        {
          id: target.id,
          kind: target.kind,
          name: target.name,
          pattern: target.pattern,
          isDefault: true,
        },
        date,
      ),
      "NotFound",
      () =>
        Effect.fail(
          invalid(["defaults", "preferredSeriesByKind", target.kind], "request.malformed"),
        ),
    );
  }
});

const auditSettings = (
  caller: Caller,
  row: WorkspaceRow,
  saved: WorkspaceRow,
  seriesViews: ReadonlyArray<SeriesView>,
  promote: ReadonlyArray<SeriesView>,
) => {
  const workspaceId = row.id;
  const { revision: _a, ...beforeFields } = row;
  const { revision: _b, ...afterFields } = saved;
  return audit(caller, workspaceId, "workspace.settings.update", saved.revision, [
    ...diff("", beforeFields, afterFields),
    ...EffectArray.map(promote, (s) => ({
      path: `defaults.preferredSeriesByKind.${s.kind}`,
      before:
        Option.getOrUndefined(
          EffectArray.findFirst(seriesViews, (v) => v.kind === s.kind && v.isDefault),
        )?.id ?? null,
      after: s.id,
    })),
  ]);
};

const prepareSettings = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  row: WorkspaceRow,
  fields: RawSettingsPatch,
  now: string,
  date: IsoDate,
) {
  const { name, slugChanged, issues } = yield* settingsIdentity(services, row, fields, now);
  issues.push(...brandingIssues(fields.branding ?? {}), ...emailTextIssues(fields.emailTexts));
  const defaults = fields.defaults ?? {};
  if (defaults.dueDays !== undefined && (defaults.dueDays < 0 || defaults.dueDays > MAX_DUE_DAYS)) {
    issues.push(issue(["defaults", "dueDays"], "request.malformed"));
  }
  const seriesViews = yield* services.series.list(row.id, date);
  const preferred = preferredSeriesChanges(seriesViews, defaults.preferredSeriesByKind);
  issues.push(...preferred.issues);
  const offsetsIssue = reminderOffsetsIssue(fields.reminderPolicy?.offsetsDays);
  if (offsetsIssue !== null) issues.push(offsetsIssue);
  yield* failIssues(issues);
  const validated = yield* decodeInput(SettingsPatchFields, fields);

  const next: WorkspaceRow = {
    ...row,
    name: name ?? row.name,
    slug: validated.slug === undefined ? row.slug : WorkspaceSlug.make(validated.slug),
    defaults: mergeWorkspaceDefaults(row, defaults),
    reminders: mergeReminderPolicy(row, validated),
    emailTexts: mergeEmailTexts(validated.emailTexts)(row.emailTexts),
    branding: mergeBranding(row.branding, validated.branding),
  };
  return { next, slugChanged, seriesViews, promote: preferred.promote };
});

const updateSettings = Effect.fnUntraced(function* (
  services: WorkspaceSettingsServices,
  ...[caller, patch, expectedRevision]: Parameters<WorkspacesImpl["updateSettings"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  const fields = yield* decodeInput(RawSettingsPatchFields, patch);
  return yield* services.store.transaction(
    Effect.gen(function* () {
      const row = yield* lockForSettings(services, workspaceCaller, workspaceId, expectedRevision);
      const now = yield* nowIso;
      const date = yield* today;
      const { next, slugChanged, seriesViews, promote } = yield* prepareSettings(
        services,
        row,
        fields,
        now,
        date,
      );
      const saved = yield* saveSettingsRow(services, row, next, slugChanged, now);
      yield* promoteSeries(services, workspaceId, date, promote);
      yield* auditSettings(caller, row, saved, seriesViews, promote);
      return yield* workspaceView(services, saved);
    }),
  );
});

type WorkspaceBankServices = Pick<WorkspaceServices, "repo" | "references">;

const bankIdentifiers = Effect.fnUntraced(function* (fields: BankAccountFields) {
  const iban = normalizeIban(fields.iban);
  const bic =
    fields.bic === undefined || fields.bic === null
      ? null
      : EffectString.toUpperCase(EffectString.trim(fields.bic));
  const issues: Array<Issue> = [];
  if (!isValidIban(iban)) issues.push(issue(["iban"], "request.malformed"));
  if (bic !== null && !isValidBic(bic)) issues.push(issue(["bic"], "request.malformed"));
  yield* failIssues(issues);
  return { iban, bic };
});

const bankAccountSaveIsNoop = (
  workspace: WorkspaceRow,
  before: BankAccountRow,
  next: Pick<BankAccountRow, "iban" | "bic" | "name" | "currency">,
  makeDefault: boolean,
): boolean =>
  before.iban === next.iban &&
  before.bic === next.bic &&
  before.name === next.name &&
  before.currency === next.currency &&
  (!makeDefault || workspace.bankAccountByCurrency[before.currency] === before.id);

const ensureCurrencyChange = Effect.fnUntraced(function* (
  services: WorkspaceBankServices,
  workspace: WorkspaceRow,
  account: BankAccountRow,
  currency: CurrencyCode,
) {
  if (account.currency === currency) return;

  // The currency change can move references and the currency default with it.
  const accounts = yield* activeAccounts(services, workspace.id);
  const others = EffectArray.some(
    accounts,
    (candidate) => candidate.currency === account.currency && candidate.id !== account.id,
  );
  const uses = yield* services.references.count(workspace.id, account.id);
  const isDefault = workspace.bankAccountByCurrency[account.currency] === account.id;
  if (uses > 0 || (isDefault && others)) {
    return yield* Conflict.make({ reason: "illegal_transition", detail: "bank_account.in_use" });
  }
});

const replaceBankAccount = Effect.fnUntraced(function* (
  services: WorkspaceBankServices,
  workspace: WorkspaceRow,
  account: BankAccountRow,
  details: Pick<BankAccountRow, "iban" | "bic" | "name" | "currency">,
) {
  yield* ensureCurrencyChange(services, workspace, account, details.currency);
  return yield* storeOnly(
    services.repo.updateBankAccount({ ...account, ...details }, account.revision),
  );
});

const insertBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  workspaceId: WorkspaceId,
  details: Pick<BankAccountRow, "iban" | "bic" | "name" | "currency">,
  now: string,
) {
  return yield* storeOnly(
    services.repo.insertBankAccount({
      id: yield* newId(BankAccountIdSchema.make),
      workspaceId,
      revision: 1,
      ...details,
      archivedAt: null,
      createdAt: now,
    }),
  );
});

const bankDefaultsAfterSave = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  workspace: WorkspaceRow,
  before: BankAccountRow | null,
  saved: BankAccountRow,
  makeDefault: boolean,
) {
  const byCurrency = { ...workspace.bankAccountByCurrency };
  if (
    before !== null &&
    before.currency !== saved.currency &&
    byCurrency[before.currency] === saved.id
  ) {
    // The account left its old currency: promote another account of it, if any.
    const accounts = yield* activeAccounts(services, workspace.id);
    const substitute = Option.getOrUndefined(
      EffectArray.findFirst(
        accounts,
        (candidate) => candidate.currency === before.currency && candidate.id !== saved.id,
      ),
    );
    if (substitute === undefined) delete byCurrency[before.currency];
    else byCurrency[before.currency] = substitute.id;
  }
  if (makeDefault || byCurrency[saved.currency] === undefined)
    byCurrency[saved.currency] = saved.id;
  return byCurrency;
});

const lockBankAccountForSave = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  workspaceId: WorkspaceId,
  id: BankAccountId | undefined,
  expectedRevision: number | undefined,
) {
  if (id === undefined) return null;
  const account = yield* services.repo.lockBankAccount(workspaceId, id);
  if (account.archivedAt !== null) return yield* NotFound.make({ entity: "BankAccount", id });
  // An edit without expectedRevision is stale by definition (rule C2): report the current one.
  if (expectedRevision === undefined || account.revision !== expectedRevision) {
    return yield* Conflict.make({ reason: "revision_changed", currentRevision: account.revision });
  }
  return account;
});

// Full replacement (C6): an omitted or empty name clears it.
const bankAccountName = (name: BankAccountFields["name"]) => {
  const trimmed = EffectString.trim(name ?? "");
  return trimmed === "" ? null : trimmed;
};

const updateBankAccountDefaults = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  workspace: WorkspaceRow,
  byCurrency: WorkspaceRow["bankAccountByCurrency"],
  saved: BankAccountRow,
  before: BankAccountRow | null,
) {
  const workspaceId = workspace.id;
  const nextWorkspace = yield* storeOnly(
    services.repo.updateWorkspace(
      { ...workspace, bankAccountByCurrency: byCurrency },
      workspace.revision,
    ),
  );
  const result = accountView(saved, nextWorkspace);
  yield* audit(caller, workspaceId, "workspace.bankAccount.save", nextWorkspace.revision, [
    {
      path: `bankAccounts.${saved.id}`,
      before: before === null ? null : accountView(before, workspace),
      after: result,
    },
  ]);
  return result;
});

const lockBankAccountWorkspace = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  workspaceId: WorkspaceId,
) {
  const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
  yield* requireOpen(workspace, "workspace.settings");
  yield* recheck(services, caller, workspaceId, "workspace.settings");
  return workspace;
});

const saveBankAccountLocked = Effect.fnUntraced(function* (
  services: WorkspaceBankServices,
  caller: Caller,
  workspaceCaller: Caller,
  workspaceId: WorkspaceId,
  fields: BankAccountFields,
  identifiers: Pick<BankAccountRow, "iban" | "bic">,
) {
  const workspace = yield* lockBankAccountWorkspace(services, workspaceCaller, workspaceId);
  const now = yield* nowIso;
  const details = {
    ...identifiers,
    name: bankAccountName(fields.name),
    currency: fields.currency,
  };
  const makeDefault = fields.isDefault === true;
  const before = yield* lockBankAccountForSave(
    services,
    workspaceId,
    fields.id,
    fields.expectedRevision,
  );
  if (before !== null && bankAccountSaveIsNoop(workspace, before, details, makeDefault)) {
    return accountView(before, workspace); // idempotent by state (C6)
  }
  const saved =
    before === null
      ? yield* insertBankAccount(services, workspaceId, details, now)
      : yield* replaceBankAccount(services, workspace, before, details);
  const byCurrency = yield* bankDefaultsAfterSave(services, workspace, before, saved, makeDefault);
  return yield* updateBankAccountDefaults(services, caller, workspace, byCurrency, saved, before);
});

const saveBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "references">,
  ...[caller, input, opts]: Parameters<WorkspacesImpl["saveBankAccount"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* preflight(services, workspaceCaller, workspaceId, "workspace.settings");
  const fields = yield* decodeInput(BankAccountFields, input);
  const identifiers = yield* bankIdentifiers(fields);
  const view = yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      // C6: replacing an existing account is idempotent by state and applies to the
      // current state; only a create (no id) is replayed from the request log.
      key: fields.id === undefined ? opts?.requestKey : undefined,
      onClaim: fields.id === undefined ? opts?.onClaim : undefined,
      method: "Workspaces.saveBankAccount",
      payload: { schema: BankAccountFields, value: fields },
      result: BankAccountViewFields,
    },
    saveBankAccountLocked(services, caller, workspaceCaller, workspaceId, fields, identifiers),
  );
  return BankAccountView.make(view);
});

const replacementBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  account: BankAccountRow,
  replacement: BankAccountId | undefined,
) {
  if (replacement === undefined) return;

  // Scope the fetch first: a foreign or unknown id is NotFound (R2).
  const candidate = yield* services.repo.getBankAccount(account.workspaceId, replacement);
  if (
    candidate.archivedAt !== null ||
    candidate.id === account.id ||
    candidate.currency !== account.currency
  ) {
    return yield* invalid(["replacement"], "bank_account.replacement_invalid");
  }
  return candidate;
});

const removeBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "references" | "feedRevoker" | "store">,
  ...[caller, id, replacement, expectedRevision]: Parameters<WorkspacesImpl["removeBankAccount"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* lockBankAccountWorkspace(services, workspaceCaller, workspaceId);
      const account = yield* services.repo.lockBankAccount(workspaceId, id);
      if (account.archivedAt !== null) return; // idempotent by state (C6)
      // A removal without expectedRevision is stale by definition (rule C2): report the current one.
      if (expectedRevision === undefined || account.revision !== expectedRevision) {
        return yield* Conflict.make({
          reason: "revision_changed",
          currentRevision: account.revision,
        });
      }
      const substitute = yield* replacementBankAccount(services, account, replacement);
      const uses = yield* services.references.count(workspaceId, id);
      const isDefault = workspace.bankAccountByCurrency[account.currency] === id;
      // A currency default is always in use (4.1), even as its currency's only account.
      const inUse = uses > 0 || isDefault;
      if (inUse && substitute === undefined) {
        return yield* Conflict.make({
          reason: "illegal_transition",
          detail: "bank_account.in_use",
        });
      }
      if (substitute !== undefined && uses > 0) {
        yield* services.references.reassign(workspaceId, id, substitute.id);
      }
      const byCurrency = {
        ...workspace.bankAccountByCurrency,
      };
      if (isDefault && substitute !== undefined) byCurrency[account.currency] = substitute.id;
      const archivedAt = yield* nowIso;
      yield* storeOnly(
        services.repo.updateBankAccount({ ...account, archivedAt }, account.revision),
      );
      if (Option.isSome(services.feedRevoker)) {
        yield* services.feedRevoker.value.disableForBankAccount(workspaceId, id);
      }
      const next = yield* storeOnly(
        services.repo.updateWorkspace(
          { ...workspace, bankAccountByCurrency: byCurrency },
          workspace.revision,
        ),
      );
      yield* audit(caller, workspaceId, "workspace.bankAccount.remove", next.revision, [
        {
          path: `bankAccounts.${id}`,
          before: accountView(account, workspace),
          after: null,
        },
        ...(substitute === undefined
          ? []
          : [
              {
                path: `bankAccounts.${id}.replacement`,
                before: null,
                after: substitute.id,
              },
            ]),
      ]);
    }),
  );
});

const configureSeries = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  ...[caller, input, opts]: Parameters<WorkspacesImpl["configureSeries"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* preflight(services, workspaceCaller, workspaceId, "workspace.settings");
  // W3: the next counter is a positive safe integer (NumberingSeriesView.nextCounter is
  // Schema.Int).
  if (
    input.nextNumber !== undefined &&
    !(Number.isSafeInteger(input.nextNumber) && input.nextNumber >= 1)
  ) {
    return yield* invalid(["nextNumber"], "request.malformed");
  }
  return yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      // C6: as saveBankAccount, only a create (no id) uses the request log.
      key: input.id === undefined ? opts?.requestKey : undefined,
      onClaim: input.id === undefined ? opts?.onClaim : undefined,
      method: "Workspaces.configureSeries",
      payload: { schema: SeriesInputSchema, value: input },
      result: NumberingSeriesView,
    },
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "workspace.settings");
      yield* recheck(services, workspaceCaller, workspaceId, "workspace.settings");
      const today_1 = yield* today;
      const { view, before } = yield* services.series.configure(workspaceId, input, today_1);
      // A repeat with the same configuration changes nothing (C6 full replacement).
      if (before !== null && jsonString(before) === jsonString(view)) return view;
      yield* audit(caller, workspaceId, "workspace.series.configure", workspace.revision, [
        { path: `series.${view.id}`, before, after: view },
      ]);
      return view;
    }),
  );
});

const listSeries = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "series">,
  ...[caller]: Parameters<WorkspacesImpl["listSeries"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.read");
  const today_1 = yield* today;
  return yield* services.series.list(workspaceId, today_1);
});

const copyBrandingBytes = (parts: ReadonlyArray<Uint8Array>, length: number) => {
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    if (offset >= length) break;
    const take = part.subarray(0, length - offset);
    out.set(take, offset);
    offset += take.byteLength;
  }
  return out;
};

const readBrandingBytes = Effect.fnUntraced(function* <E = never>(
  contentType: (typeof BRANDING_IMAGE_TYPES)[number],
  stream: Stream.Stream<Uint8Array, E>,
) {
  // Checked while streaming (W7): the size cap aborts early and the signature is checked
  // as soon as its signature's bytes have arrived (PNG 8, JPEG 3), before any further
  // chunk is pulled.
  const headerBytes = IMAGE_SIGNATURE_BYTES[contentType];
  const parts: Array<Uint8Array> = [];
  let size = 0;
  let headerChecked = false;
  yield* Stream.runForEach(
    stream,
    Effect.fnUntraced(function* (chunk) {
      size += chunk.byteLength;
      if (size > BRANDING_IMAGE_MAX_BYTES) {
        return yield* invalid(["file"], "branding.image_too_large");
      }
      // An owned copy on arrival (`Buffer.slice` would alias): the producer may reuse
      // its buffer, and these bytes are validated, hashed and stored.
      parts.push(new Uint8Array(chunk));
      if (!headerChecked && size >= headerBytes) {
        headerChecked = true;
        if (!matchesImageSignature(contentType, copyBrandingBytes(parts, headerBytes))) {
          return yield* invalid(["file"], "branding.image_type_rejected");
        }
      }
    }),
  );
  const bytes = copyBrandingBytes(parts, size);
  if (!(headerChecked || matchesImageSignature(contentType, bytes))) {
    return yield* invalid(["file"], "branding.image_type_rejected");
  }
  return bytes;
});

const setBrandingImage = Effect.fnUntraced(function* <E = never>(
  services: Pick<WorkspaceServices, "repo" | "blobs" | "store">,
  caller: Caller,
  image: BrandingImage,
  file: { readonly contentType: string; readonly bytes: Stream.Stream<Uint8Array, E> },
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* preflight(services, workspaceCaller, workspaceId, "workspace.settings");
  const contentType = EffectString.toLowerCase(file.contentType);
  if (!isBrandingImageType(contentType)) {
    return yield* invalid(["contentType"], "branding.image_type_rejected");
  }
  const bytes = yield* readBrandingBytes(contentType, file.bytes);
  const sha256 = yield* sha256Hex(bytes);
  const key = brandingKey(workspaceId, image, sha256);
  yield* Effect.catchIf(
    services.blobs.put(key, Stream.succeed(bytes), {
      contentType,
      maxBytes: BRANDING_IMAGE_MAX_BYTES,
    }),
    Schema.is(BlobTooLarge),
    () => Effect.fail(invalid(["file"], "branding.image_too_large")),
  );
  const fresh: StoredImageRef = {
    contentType,
    bytes: bytes.byteLength,
    sha256,
    updatedAt: yield* nowIso,
    blobKey: key,
  };
  return yield* services.store.transaction(
    Effect.gen(function* () {
      const row = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(row, "workspace.settings");
      yield* recheck(services, workspaceCaller, workspaceId, "workspace.settings");
      const previous = row.branding[image];
      // Idempotent by content hash (C6): the same image keeps its ref and the revision.
      if (previous !== null && previous.sha256 === sha256 && previous.contentType === contentType) {
        return toPublicImageRef(previous);
      }
      const next = yield* storeOnly(
        services.repo.updateWorkspace(
          { ...row, branding: { ...row.branding, [image]: fresh } },
          row.revision,
        ),
      );
      yield* audit(caller, workspaceId, "workspace.branding.image.set", next.revision, [
        { path: `branding.${image}`, before: previous, after: fresh },
      ]);
      // Superseded blobs stay: keys are content-addressed, so deleting one here could
      // remove an image a concurrent request just stored again. Housekeeping collects them.
      return toPublicImageRef(fresh);
    }),
  );
});

const brandingImage = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "blobs">,
  ...[caller, image]: Parameters<WorkspacesImpl["brandingImage"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.read");
  const row = yield* storeOnly(services.repo.getWorkspace(workspaceId));
  const ref = row.branding[image];
  if (ref === null) return yield* NotFound.make({ entity: "BrandingImage", id: image });
  const bytes = yield* Effect.catchTag(
    services.blobs.get(ref.blobKey ?? brandingKey(workspaceId, image, ref.sha256)),
    "BlobMissing",
    () => Effect.fail(NotFound.make({ entity: "BrandingImage", id: image })),
  );
  const download: FileDownload = {
    filename: `${image}.${ref.contentType === "image/png" ? "png" : "jpg"}`,
    contentType: ref.contentType,
    sha256: ref.sha256,
    sizeBytes: ref.bytes,
    bytes,
  };
  return download;
});

const removeBrandingImage = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  ...[caller, image]: Parameters<WorkspacesImpl["removeBrandingImage"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const row = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(row, "workspace.settings");
      yield* recheck(services, workspaceCaller, workspaceId, "workspace.settings");
      const previous = row.branding[image];
      if (previous === null) return;
      const next = yield* storeOnly(
        services.repo.updateWorkspace(
          { ...row, branding: { ...row.branding, [image]: null } },
          row.revision,
        ),
      );
      yield* audit(caller, workspaceId, "workspace.branding.image.remove", next.revision, [
        { path: `branding.${image}`, before: previous, after: null },
      ]);
    }),
  );
});

const previewBranding = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "preview">,
  ...[caller, input]: Parameters<WorkspacesImpl["previewBranding"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const row = yield* storeOnly(services.repo.getWorkspace(workspaceId));
  yield* requireOpen(row, "workspace.settings");
  yield* failIssues(brandingIssues(input.branding));
  return yield* services.preview.render({
    workspaceId,
    branding: mergeBranding(row.branding, input.branding),
    issuingEntity: row.issuingEntity,
    kind: input.kind,
    language: input.language,
  });
});

const members = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  ...[caller]: Parameters<WorkspacesImpl["members"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "member.read");
  const rows = yield* services.repo.listMembers(workspaceId);
  const users = yield* names(
    services,
    EffectArray.map(rows, (m) => m.userId),
  );
  return EffectArray.map(
    rows,
    (m): MemberView => ({
      userId: m.userId,
      name: users.get(m.userId)?.name ?? "",
      email: users.get(m.userId)?.email ?? "",
      role: m.role,
      joinedAt: m.joinedAt,
    }),
  );
});

const invitations = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  ...[caller]: Parameters<WorkspacesImpl["invitations"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "invitation.read");
  const now = yield* nowIso;
  const cutoff = DateTime.makeUnsafe(now).pipe(
    DateTime.subtractDuration(INVITATION_LIST_EXPIRED_MILLIS),
    DateTime.formatIso,
  );
  const value_1 = yield* services.repo.listInvitations(workspaceId);
  const rows = EffectArray.filter(
    value_1,
    (i) => (i.status === "pending" || i.status === "expired") && i.expiresAt > cutoff,
  );
  const users = yield* names(
    services,
    EffectArray.map(rows, (i) => i.invitedBy),
  );
  return EffectArray.map(rows, (i) => invitationView(i, users.get(i.invitedBy)?.name ?? "", now));
});

const writeInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "tokens">,
  member: MemberCaller,
  input: {
    readonly address: string;
    readonly emailLower: string;
    readonly role: InvitationRow["role"];
  },
  pending: Option.Option<InvitationRow>,
  now: string,
) {
  const { address, emailLower, role } = input;
  const workspaceId = member.workspaceId;
  const expiresAt = DateTime.makeUnsafe(now).pipe(
    DateTime.addDuration(INVITATION_TTL_MILLIS),
    DateTime.formatIso,
  );
  if (Option.isSome(pending)) {
    // An expired pending invitation is closed as expired; the re-invite gets a fresh InvitationId.
    const old = pending.value;
    yield* storeOnly(services.repo.updateInvitation({ ...old, status: "expired" }, old.revision));
  }
  const id = yield* newId(InvitationIdSchema.make);
  return yield* storeOnly(
    services.repo.insertInvitation({
      id,
      workspaceId,
      revision: 1,
      email: address,
      emailLower,
      role,
      status: "pending",
      tokenHash: yield* tokenHashOf(services, id, 0),
      sendEpoch: 0,
      workflowStartedAt: null,
      invitedBy: member.userId,
      createdAt: now,
      lastSentAt: now,
      expiresAt,
      acceptedBy: null,
    }),
  );
});

const lookupInvitationParticipants = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  member: MemberCaller,
  emailLower: string,
) {
  const workspaceId = member.workspaceId;
  const memberRows = yield* services.repo.listMembers(workspaceId);
  const users = yield* names(services, [
    ...EffectArray.map(memberRows, (m) => m.userId),
    member.userId,
  ]);
  if (
    EffectArray.some(memberRows, (m) => {
      const user = users.get(m.userId);
      return user !== undefined && EffectString.toLowerCase(user.email) === emailLower;
    })
  ) {
    return yield* Conflict.make({ reason: "duplicate" });
  }
  return users;
});

const lockWorkspaceForInvite = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  member: MemberCaller,
  role: InvitationRow["role"],
) {
  const { workspaceId } = member;
  const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
  yield* requireOpen(workspace, "member.invite");
  const actor = yield* recheck(services, member, workspaceId, "member.invite");
  yield* checkMembershipChange(actor, { _tag: "Invite", role });
  return workspace;
});

const invite = Effect.fnUntraced(function* <E extends OnClaimError = never>(
  services: Pick<
    WorkspaceServices,
    "repo" | "directory" | "delivery" | "tokens" | "store" | "context"
  >,
  caller: Caller,
  email: string,
  role: Exclude<Role, "owner">,
  opts?: RequestOptions<E>,
) {
  yield* checkMembershipChange(caller, { _tag: "Invite", role });
  const member = yield* memberWorkspace(caller, "member.invite");
  const workspaceId = member.workspaceId;
  const value_1 = yield* preflight(services, member, workspaceId, "member.invite");
  // The stored role must still allow this invitation before a replay is served (R1c).
  yield* checkMembershipChange(value_1, {
    _tag: "Invite",
    role,
  });
  const address = EffectString.trim(email);
  if (!isValidEmail(address)) return yield* invalid(["email"], "request.malformed");
  return yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      key: opts?.requestKey,
      onClaim: opts?.onClaim,
      method: "Workspaces.invite",
      payload: { schema: InvitePayload, value: { email: address, role } },
      result: InvitationViewSchema,
    },
    Effect.gen(function* () {
      const workspace = yield* lockWorkspaceForInvite(services, member, role);
      const now = yield* nowIso;
      const emailLower = EffectString.toLowerCase(address);
      const users = yield* lookupInvitationParticipants(services, member, emailLower);
      const inviterName = users.get(member.userId)?.name ?? "";
      const pending = yield* services.repo.findPendingInvitation(workspaceId, emailLower);
      if (Option.isSome(pending) && invitationStatus(pending.value, now) === "pending") {
        // Inviting an email with a pending invitation returns it (4.1 Idempotency).
        const existing = pending.value;
        return invitationView(existing, users.get(existing.invitedBy)?.name ?? "", now);
      }
      const row = yield* writeInvitation(
        services,
        member,
        { address, emailLower, role },
        pending,
        now,
      );
      yield* sendAfterCommit(services, row);
      yield* audit(caller, workspaceId, "member.invite", workspace.revision, [
        { path: `invitations.${row.id}`, before: null, after: { email: address, role } },
      ]);
      return invitationView(row, inviterName, now);
    }),
  );
});

const resendInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "delivery" | "tokens" | "store" | "context">,
  ...[caller, id]: Parameters<WorkspacesImpl["resendInvitation"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "member.invite",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "member.invite");
      const actor = yield* recheck(services, workspaceCaller, workspaceId, "member.invite");
      const invitation = yield* services.repo.lockInvitation(workspaceId, id);
      yield* manageAdminsFor(actor, invitation.role);
      const now = yield* nowIso;
      // Pending invitations only; an expired one is renewed by inviting the email again.
      if (invitationStatus(invitation, now) !== "pending") return yield* notPending();
      // C6: no second email within 60 s of the last one.
      if (
        DateTime.toEpochMillis(DateTime.makeUnsafe(now)) -
          DateTime.toEpochMillis(DateTime.makeUnsafe(invitation.lastSentAt)) <
        RESEND_COOLDOWN_MILLIS
      )
        return;
      const sendEpoch = invitation.sendEpoch + 1;
      const next = yield* storeOnly(
        services.repo.updateInvitation(
          {
            ...invitation,
            tokenHash: yield* tokenHashOf(services, invitation.id, sendEpoch),
            sendEpoch,
            workflowStartedAt: null,
            lastSentAt: now,
            expiresAt: DateTime.makeUnsafe(now).pipe(
              DateTime.addDuration(INVITATION_TTL_MILLIS),
              DateTime.formatIso,
            ),
          },
          invitation.revision,
        ),
      );
      yield* sendAfterCommit(services, next);
      yield* audit(caller, workspaceId, "member.invite.resend", workspace.revision, [
        {
          path: `invitations.${id}.expiresAt`,
          before: invitation.expiresAt,
          after: next.expiresAt,
        },
      ]);
    }),
  );
});

const revokeInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  ...[caller, id]: Parameters<WorkspacesImpl["revokeInvitation"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "member.invite",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "member.invite");
      const actor = yield* recheck(services, workspaceCaller, workspaceId, "member.invite");
      const invitation = yield* services.repo.lockInvitation(workspaceId, id);
      yield* manageAdminsFor(actor, invitation.role);
      const nowIso_1 = yield* nowIso;
      const status = invitationStatus(invitation, nowIso_1);
      // Idempotent by state: revoked or accepted stays as it is; expired can be revoked.
      if (status !== "pending" && status !== "expired") return;
      yield* storeOnly(
        services.repo.updateInvitation({ ...invitation, status: "revoked" }, invitation.revision),
      );
      yield* audit(caller, workspaceId, "member.invite.revoke", workspace.revision, [
        { path: `invitations.${id}.status`, before: status, after: "revoked" },
      ]);
    }),
  );
});

const setRole = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store" | "credentialsRevoker">,
  ...[caller, userId, role]: Parameters<WorkspacesImpl["setRole"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "member.setRole",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "member.setRole");
      const actor = yield* recheck(services, workspaceCaller, workspaceId, "member.setRole");
      const found = yield* services.repo.findMembership(workspaceId, userId);
      if (Option.isNone(found)) {
        // C6: repeating a removal of a member removed from this Workspace succeeds; a
        // user who never belonged here stays NotFound (R2).
        const record = yield* services.repo.findMembershipRecord(workspaceId, userId);
        if (role === null && Option.isSome(record)) {
          return yield* checkMembershipChange(actor, {
            _tag: "Remove",
            targetRole: record.value.role,
          });
        }
        return yield* NotFound.make({ entity: "Member", id: userId });
      }
      const target = found.value;
      yield* checkMembershipChange(
        actor,
        role === null
          ? { _tag: "Remove", targetRole: target.role }
          : { _tag: "SetRole", targetRole: target.role, role },
      );
      if (role === target.role) return;
      if (role === null) {
        const nowIso_1 = yield* nowIso;
        // W8 / ADR-0017: ends membership and revokes member credentials in the same transaction.
        yield* storeOnly(services.repo.removeMembership(target, nowIso_1));
        if (Option.isSome(services.credentialsRevoker)) {
          yield* services.credentialsRevoker.value.revokeForMember(workspaceId, userId);
        }
      } else {
        yield* storeOnly(services.repo.updateMembership({ ...target, role }, target.revision));
      }
      yield* audit(
        caller,
        workspaceId,
        role === null ? "member.remove" : "member.setRole",
        workspace.revision,
        [{ path: `members.${userId}`, before: target.role, after: role }],
      );
    }),
  );
});

const leave = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store" | "credentialsRevoker">,
  ...[caller]: Parameters<WorkspacesImpl["leave"]>
) {
  yield* checkMembershipChange(caller, { _tag: "Leave" });
  const member = yield* memberWorkspace(caller, "member.leave");
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(member.workspaceId));
      yield* requireOpen(workspace, "member.leave");
      const found = yield* services.repo.findMembership(member.workspaceId, member.userId);
      if (Option.isNone(found)) return;
      // R3 against the stored role: a caller promoted to owner since entering cannot leave.
      if (found.value.role === "owner") {
        return yield* Conflict.make({
          reason: "illegal_transition",
          detail: "member.owner_cannot_leave",
        });
      }
      const nowIso_1 = yield* nowIso;
      yield* storeOnly(services.repo.removeMembership(found.value, nowIso_1));
      if (Option.isSome(services.credentialsRevoker)) {
        yield* services.credentialsRevoker.value.revokeForMember(member.workspaceId, member.userId);
      }
      yield* audit(caller, member.workspaceId, "member.leave", workspace.revision, [
        { path: `members.${member.userId}`, before: found.value.role, after: null },
      ]);
    }),
  );
});

const TransferOwnershipPayload = Schema.Struct({
  from: UserIdSchema,
  to: UserIdSchema,
});

const TransferOwnershipResult = Schema.Struct({
  ok: Schema.Literal(true),
});

const preflightTransfer = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  member: MemberCaller,
  hasKey: boolean,
) {
  const workspace = yield* storeOnly(services.repo.getWorkspace(member.workspaceId));
  yield* requireOpen(workspace, "workspace.transferOwnership");
  const stored = yield* services.repo.findMembership(member.workspaceId, member.userId);
  if (Option.isNone(stored)) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  const canReplayAsFormerOwner = hasKey && stored.value.role === "admin";
  if (stored.value.role !== "owner" && !canReplayAsFormerOwner) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
});

const applyTransferOwnership = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  caller: Caller,
  member: MemberCaller,
  to: UserId,
) {
  const workspaceId = member.workspaceId;
  const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
  yield* requireOpen(workspace, "workspace.transferOwnership");
  const self = yield* services.repo.findMembership(workspaceId, member.userId);
  if (
    Option.isNone(self) ||
    self.value.role !== "owner" ||
    !can(member, "workspace.transferOwnership")
  ) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  if (to === member.userId) return yield* Conflict.make({ reason: "illegal_transition" });
  const target = yield* services.repo.findMembership(workspaceId, to);
  if (Option.isNone(target)) return yield* NotFound.make({ entity: "Member", id: to });
  // W4: one transaction; the caller becomes admin first, so a unique owner index
  // never sees two owners.
  yield* storeOnly(
    services.repo.updateMembership({ ...self.value, role: "admin" }, self.value.revision),
  );
  yield* storeOnly(
    services.repo.updateMembership({ ...target.value, role: "owner" }, target.value.revision),
  );
  yield* audit(caller, workspaceId, "workspace.transferOwnership", workspace.revision, [
    { path: `members.${to}`, before: target.value.role, after: "owner" },
    { path: `members.${member.userId}`, before: "owner", after: "admin" },
  ]);
  return { ok: true as const };
});

const transferOwnership = Effect.fnUntraced(function* <E extends OnClaimError = never>(
  services: Pick<WorkspaceServices, "repo" | "store">,
  caller: Caller,
  to: UserId,
  opts?: RequestOptions<E>,
) {
  // Admit a former owner who re-entered as admin when replaying a keyed transfer (C3),
  // while still enforcing caller kind and scopes before touching the store.
  const member = yield* memberWorkspace(caller, "workspace.transferOwnership");
  if (!can({ ...member, role: "owner" }, "workspace.transferOwnership")) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  const hasKey = opts?.requestKey !== undefined;
  if (!(hasKey || can(member, "workspace.transferOwnership"))) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  yield* preflightTransfer(services, member, hasKey);
  yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId: member.workspaceId },
      key: opts?.requestKey,
      onClaim: opts?.onClaim,
      method: "Workspaces.transferOwnership",
      payload: { schema: TransferOwnershipPayload, value: { from: member.userId, to } },
      result: TransferOwnershipResult,
    },
    applyTransferOwnership(services, caller, member, to),
  );
});

const close = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  ...[caller, confirmName]: Parameters<WorkspacesImpl["close"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.close",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const row = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* recheck(services, workspaceCaller, workspaceId, "workspace.close");
      if (row.closed) return; // idempotent by state (C6 wins over W5 here)
      if (EffectString.trim(confirmName) !== row.name)
        return yield* invalid(["confirmName"], "request.malformed");
      const now = yield* nowIso;
      const next = yield* storeOnly(
        services.repo.updateWorkspace({ ...row, closed: true, closedAt: now }, row.revision),
      );
      yield* audit(caller, workspaceId, "workspace.close", next.revision, [
        { path: "closed", before: false, after: true },
      ]);
    }),
  );
});

const accessEventAction = (caller: Caller, event: AccessEvent): Action => {
  switch (event.action) {
    case "apiKey.create":
    case "apiKey.revoke":
      return "apiKey.manage";
    case "grant.create":
      return "grant.create";
    case "grant.revoke":
      return caller._tag === "Member" &&
        event.onBehalfOf !== undefined &&
        event.onBehalfOf !== caller.userId
        ? "grant.revoke.all"
        : "grant.revoke.own";
  }
};

const recordAccessEvent = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store" | "alerts">,
  ...[caller, event]: Parameters<WorkspacesImpl["recordAccessEvent"]>
) {
  const action = accessEventAction(caller, event);
  const { workspaceId } = yield* authorizeInWorkspace(caller, action);
  const entity = EffectString.startsWith("apiKey.")(event.action) ? "ApiKey" : "McpGrant";
  if (event.subject.entity !== entity) return yield* Forbidden.make({ action });
  yield* services.store.transaction(
    Effect.gen(function* () {
      // The workspace lock serializes duplicate hooks, so the history check below and the
      // append are atomic at READ COMMITTED (C6).
      const row = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      // W5: no new credentials on a closed Workspace; revocations stay possible.
      if (EffectString.endsWith(".create")(event.action)) yield* requireOpen(row, action);
      // Idempotent by subject and action (C6): a repeated hook writes no second entry.
      const prior = yield* services.store.audit.history(workspaceId, {
        entity,
        id: event.subject.id,
      });
      if (EffectArray.some(prior, (e) => e.action === event.action)) return;
      const created = EffectString.endsWith(".create")(event.action);
      yield* audit(
        caller,
        workspaceId,
        event.action,
        null,
        [
          {
            path: "name",
            before: created ? null : event.subject.name,
            after: created ? event.subject.name : null,
          },
          ...(event.onBehalfOf === undefined
            ? []
            : [{ path: "onBehalfOf", before: null, after: event.onBehalfOf }]),
        ],
        { subject: { entity, id: event.subject.id } },
      );
      if (event.action === "apiKey.create") {
        yield* services.alerts.emit({
          workspaceId,
          params: {
            topic: "workspace.api_key_created",
            version: 1,
            apiKeyId: event.subject.id,
            name: event.subject.name,
          },
          actorUserId: caller._tag === "Member" ? caller.userId : null,
          resource: { type: "ApiKey", id: event.subject.id },
          dedupeKey: `workspace.api_key_created:${event.subject.id}`,
        });
      }
    }),
  );
});

const bindWorkspaceOperation =
  (services: WorkspaceServices) =>
  <Args extends ReadonlyArray<unknown>, A, E>(
    operation: (
      services: WorkspaceServices,
      ...args: Args
    ) => Effect.Effect<A, E, CoreStore | IdGenerator>,
  ) =>
  (...args: Args) =>
    operation(services, ...args).pipe(Effect.provideContext(services.context), orUnavailable);

export const makeWorkspaces = Effect.gen(function* () {
  const repo = yield* WorkspacesRepo;
  const series = yield* WorkspaceSeries;
  const directory = yield* UserDirectory;
  const registry = yield* RegistryLookup;
  const blobs = yield* BlobStorage;
  const delivery = yield* InvitationDelivery;
  const tokens = yield* InvitationTokens;
  const preview = yield* BrandingPreview;
  const references = yield* BankAccountReferences;
  const feedRevoker = yield* Effect.serviceOption(BankMailFeedRevoker);
  const credentialsRevoker = yield* Effect.serviceOption(MemberCredentialsRevoker);
  const alerts = yield* Alerts;
  const store = yield* CoreStore;
  // Only the store and ids: the build-time context may hold per-request services, and providing
  // them per call would override the caller's own.
  const buildContext = yield* Effect.context<CoreStore | IdGenerator>();
  const context = Context.pick(CoreStore, IdGenerator)(buildContext);

  const services: WorkspaceServices = {
    repo,
    series,
    directory,
    registry,
    blobs,
    delivery,
    tokens,
    preview,
    references,
    feedRevoker,
    credentialsRevoker,
    alerts,
    store,
    context,
  };
  const bind = bindWorkspaceOperation(services);
  const impl: WorkspacesImpl = {
    create: (caller, input, opts) =>
      create(services, caller, input, opts).pipe(
        Effect.provideContext(services.context),
        orUnavailable,
      ),
    provision: (caller, input, opts) =>
      provision(services, caller, input, opts).pipe(
        Effect.provideContext(services.context),
        orUnavailable,
      ),
    listMine: bind(listMine),
    enter: bind(enter),
    acceptInvitation: bind(acceptInvitation),
    lookupCompany: bind(lookupCompany),
    peekInvitation: bind(peekInvitation),
    current: bind(readCurrent),
    updateIssuingEntity: bind(updateIssuingEntity),
    updateSettings: bind(updateSettings),
    saveBankAccount: bind(saveBankAccount),
    removeBankAccount: bind(removeBankAccount),
    configureSeries: bind(configureSeries),
    listSeries: bind(listSeries),
    setBrandingImage: (caller, image, file) =>
      setBrandingImage(services, caller, image, file).pipe(
        Effect.provideContext(services.context),
        orUnavailable,
      ),
    brandingImage: bind(brandingImage),
    removeBrandingImage: bind(removeBrandingImage),
    previewBranding: bind(previewBranding),
    members: bind(members),
    invitations: bind(invitations),
    invite: (caller, email, role, opts) =>
      invite(services, caller, email, role, opts).pipe(
        Effect.provideContext(services.context),
        orUnavailable,
      ),
    resendInvitation: bind(resendInvitation),
    revokeInvitation: bind(revokeInvitation),
    setRole: bind(setRole),
    leave: bind(leave),
    transferOwnership: (caller, to, opts) =>
      transferOwnership(services, caller, to, opts).pipe(
        Effect.provideContext(services.context),
        orUnavailable,
      ),
    close: bind(close),
    recordAccessEvent: bind(recordAccessEvent),
  };
  return impl;
});

/**
 * The live `Workspaces` service. Requires CoreStore | IdGenerator | WorkspacesRepo |
 * WorkspaceSeries | UserDirectory | RegistryLookup | BlobStorage | InvitationDelivery |
 * InvitationTokens | BrandingPreview | BankAccountReferences.
 */
export const WorkspacesLive: Layer.Layer<Workspaces, never, WorkspacesRequirements> = Layer.effect(
  Workspaces,
  makeWorkspaces,
);

export type WorkspacesRequirements =
  | CoreStore
  | IdGenerator
  | WorkspacesRepo
  | WorkspaceSeries
  | UserDirectory
  | RegistryLookup
  | BlobStorage
  | InvitationDelivery
  | InvitationTokens
  | BrandingPreview
  | BankAccountReferences
  | Alerts;
