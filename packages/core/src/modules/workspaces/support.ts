/**
 * Shared service context, schemas, audit helpers and locked guards for Workspaces operations.
 */

import type {
  Action,
  AuditEntry,
  Caller,
  DocumentKind,
  MemberCaller,
  Role,
  NumberingSeriesView as SeriesView,
  TaxRegime,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  Channel,
  ClientRef,
  Conflict,
  Forbidden,
  Locale,
  Role as RoleSchema,
  Scope,
  UserId as UserIdSchema,
  WorkspaceId as WorkspaceIdSchema,
  type Workspaces,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import type { BlobStorage } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import { authorizeWorkspaceWrite } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import type { IdGenerator } from "../../shared/ids";
import type { CoreStore } from "../../store/CoreStore";
import type { Alerts } from "../notifications/emit";
import type { NumberingSeriesService } from "../numbering/service";
import {
  type BankAccountRow,
  type BankAccountViewFields,
  IssuingEntity,
  type SeriesByKind,
  toPublicBranding,
  WorkspaceRow,
  type WorkspaceViewFields,
} from "./model";
import type {
  BankAccountReferences,
  BankMailFeedRevoker,
  BrandingPreview,
  InvitationDelivery,
  InvitationTokens,
  MemberCredentialsRevoker,
  UserDirectory,
} from "./ports";
import type { RegistryLookup } from "./registry";
import type { WorkspacesRepo } from "./repo";
import { regimeOn, storeOnly, today } from "./rules";

/** The domain interface; kept as a named export for tests and callers of `makeWorkspaces`. */
export type WorkspacesImpl = Workspaces["Service"];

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

export interface WorkspaceServices {
  readonly repo: WorkspacesRepo["Service"];
  readonly series: Pick<NumberingSeriesService, "configure" | "list" | "ensureDefaults">;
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

export type AuditChange = AuditEntry["changes"][number];

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));

export const jsonString = (value: Schema.Json | undefined) =>
  value === undefined ? undefined : Option.getOrUndefined(encodeJson(value));

const encodeWorkspaceRowJson = Schema.encodeOption(Schema.toCodecJson(WorkspaceRow));
const encodeIssuingEntityJson = Schema.encodeOption(Schema.toCodecJson(IssuingEntity));
const isJsonRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));

export const workspaceJsonObject = (row: WorkspaceRow): Readonly<Record<string, Schema.Json>> =>
  Option.getOrThrow(encodeWorkspaceRowJson(row).pipe(Option.filter(isJsonRecord)));

export const issuingEntityJsonObject = (
  entity: IssuingEntity,
): Readonly<Record<string, Schema.Json>> =>
  Option.getOrThrow(encodeIssuingEntityJson(entity).pipe(Option.filter(isJsonRecord)));

/** Changed top-level fields of two records, as audit changes under `prefix`. */
export const diff: {
  (
    before: Readonly<Record<string, Schema.Json>>,
    after: Readonly<Record<string, Schema.Json>>,
  ): (prefix: string) => Array<AuditChange>;
  (
    prefix: string,
    before: Readonly<Record<string, Schema.Json>>,
    after: Readonly<Record<string, Schema.Json>>,
  ): Array<AuditChange>;
} = Fn.dual(
  3,
  (
    prefix: string,
    before: Readonly<Record<string, Schema.Json>>,
    after: Readonly<Record<string, Schema.Json>>,
  ): Array<AuditChange> => {
    const keys = new Set([...EffectRecord.keys(before), ...EffectRecord.keys(after)]);
    const out: Array<AuditChange> = [];
    for (const key of keys) {
      if (jsonString(before[key]) !== jsonString(after[key])) {
        out.push({
          path: `${prefix}${key}`,
          before: before[key] ?? null,
          after: after[key] ?? null,
        });
      }
    }
    return out;
  },
);

/** W5: a closed Workspace rejects every non-read action. */
export const requireOpen = Effect.fnUntraced(function* (
  row: WorkspaceRow,
  action: Forbidden["action"],
) {
  if (row.closed) return yield* Forbidden.make({ action });
});

export const seriesKindsFor = (regime: TaxRegime): ReadonlyArray<DocumentKind> =>
  regime === "vat_payer"
    ? ["invoice", "proforma", "payment_tax_document", "credit_note"]
    : ["invoice", "proforma", "credit_note"];

export const memberCaller = (input: {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
  readonly role: Role;
  readonly scopes: MemberCaller["scopes"];
  readonly locale: MemberCaller["locale"];
  readonly channel: MemberCaller["channel"];
  readonly client: MemberCaller["client"];
}): MemberCaller => ({ _tag: "Member", ...input });

export const audit = Effect.fnUntraced(function* (
  caller: Caller,
  workspaceId: WorkspaceId,
  action: string,
  revision: number | null,
  changes: ReadonlyArray<AuditChange>,
  extra: { readonly actor?: AuditEntry["actor"]; readonly subject?: AuditEntry["subject"] } = {},
) {
  const entry = {
    workspaceId,
    subject: extra.subject ?? { entity: "Workspace", id: workspaceId },
    action,
    revision,
    changes,
  } as const;
  return yield* appendAudit(
    caller,
    extra.actor === undefined ? entry : { ...entry, actor: extra.actor },
  );
});

/** Whether `slug` is free for `workspaceId` (another Workspace's slug or live alias is taken). */
export const slugFree = Effect.fn("slugFree")(function* (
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

export const accountView: {
  (workspace: WorkspaceRow): (row: BankAccountRow) => BankAccountViewFields;
  (row: BankAccountRow, workspace: WorkspaceRow): BankAccountViewFields;
} = Fn.dual(
  2,
  (row: BankAccountRow, workspace: WorkspaceRow): BankAccountViewFields => ({
    id: row.id,
    name: row.name,
    iban: row.iban,
    bic: row.bic,
    currency: row.currency,
    isDefault: workspace.bankAccountByCurrency[row.currency] === row.id,
    revision: row.revision,
  }),
);

export const activeAccounts = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  workspaceId: WorkspaceId,
) {
  const all = yield* services.repo.listBankAccounts(workspaceId);
  return EffectArray.filter(all, (a) => a.archivedAt === null);
});

const defaultSeries = (views: ReadonlyArray<SeriesView>): SeriesByKind =>
  Fn.pipe(
    views,
    EffectArray.filter((view) => view.isDefault),
    EffectArray.map((view) => [view.kind, view.id] as const),
    EffectRecord.fromEntries,
  );

export const workspaceViewFields = Effect.fn("workspaceViewFields")(function* (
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

export const workspaceView = Effect.fn("workspaceView")(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  row: WorkspaceRow,
) {
  const view = yield* workspaceViewFields(services, row);
  return WorkspaceView.make(view);
});

export const names = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "directory">,
  ids: ReadonlyArray<UserId>,
) {
  const users = yield* services.directory.lookup([...new Set(ids)]);
  return new Map(EffectArray.map(users, (u) => [u.userId, u]));
});

export const memberWorkspace = Effect.fnUntraced(function* (
  caller: Caller,
  action: Forbidden["action"],
) {
  if (caller._tag !== "Member") return yield* Forbidden.make({ action });
  return caller;
});

/**
 * R1/R1c under the workspace lock: re-reads the actor's membership and re-runs `can` with the
 * stored role, so a request admitted before a demotion, removal or transfer cannot commit a
 * privileged change. Call after `repo.lockWorkspace`. Non-Member callers pass through.
 */
export const recheck = Effect.fn("recheck")(function* (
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
export const lockForSettings = Effect.fn("lockForSettings")(function* (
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
export const preflight = Effect.fn("preflight")(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  workspaceId: WorkspaceId,
  action: Action,
) {
  const value_1 = yield* storeOnly(services.repo.getWorkspace(workspaceId));
  yield* requireOpen(value_1, action);
  return yield* recheck(services, caller, workspaceId, action);
});
