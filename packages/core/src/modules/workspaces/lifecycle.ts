/**
 * Workspace lifecycle and account-level operations: create, listMine, enter, lookupCompany,
 * close, and credential access event auditing.
 */

import type {
  AccessEvent,
  AccountCaller,
  Action,
  Caller,
  IsoDate,
  Locale,
  MemberCaller,
  RegistryResult,
  TaxRegime,
  WorkspaceId,
  WorkspaceSummary,
} from "@kvitbit/domain/contract";
import {
  CurrencyCode,
  Forbidden,
  NotFound,
  WorkspaceId as WorkspaceIdSchema,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { authorize, authorizeInWorkspace } from "../../policy/Policy";
import { type IdempotencyOptions, withIdempotency } from "../../shared/idempotency";
import { newId } from "../../shared/ids";
import {
  DEFAULT_BRANDING,
  DEFAULT_REMINDERS,
  type IssuingEntity,
  NewWorkspaceFields,
  type WorkspaceRow,
} from "./model";
import { WORKSPACE_SLUG_UNIQUE } from "./repo";
import {
  decodeInput,
  invalid,
  isValidSlug,
  nowIso,
  regimeOn,
  slugify,
  storeOnly,
  today,
  withSuffix,
} from "./rules";
import {
  audit,
  MemberCallerSchema,
  memberCaller,
  recheck,
  requireOpen,
  seriesKindsFor,
  slugFree,
  type WorkspaceServices,
  type WorkspacesImpl,
} from "./support";

/** Internal: the create probe found no committed key, so the registry must be consulted. */
class RegistryNeeded extends Schema.TaggedError<
  RegistryNeeded,
  { readonly brand: unique symbol }
>()("RegistryNeeded", {}) {}

/** W6: generated-slug inserts retried on a concurrent unique violation before giving up. */
const SLUG_INSERT_ATTEMPTS = 20;

const EMPTY_ADDRESS = { street: "", city: "", postalCode: "", country: "CZ" };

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

const resolveWorkspaceRegistry = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "registry">,
  ico: string | undefined,
  locale: Locale,
  idempotency: IdempotencyOptions<MemberCaller, NewWorkspaceFields>,
) {
  if (ico === undefined || ico === "") return { _tag: "Create", record: null } as const;

  // C3: replay a committed key before registry I/O. A miss rolls back the claim,
  // and the lookup runs outside the transaction.
  if (idempotency.key !== undefined) {
    const probe = yield* Effect.result(
      withIdempotency(idempotency, Effect.fail(RegistryNeeded.make({}))),
    );
    if (probe._tag === "Success") return { _tag: "Replay", caller: probe.success } as const;
    if (probe.failure._tag !== "RegistryNeeded") return yield* probe.failure;
  }
  const record = yield* services.registry.lookup(ico, locale);
  return { _tag: "Create", record } as const;
});

export const create = Effect.fnUntraced(function* (
  services: CreateWorkspaceServices & Pick<WorkspaceServices, "registry">,
  ...[caller, input, opts]: Parameters<WorkspacesImpl["create"]>
) {
  yield* authorize(caller, "workspace.create");
  if (caller._tag !== "Account") return yield* Forbidden.make({ action: "workspace.create" });
  const fields = yield* decodeInput(NewWorkspaceFields, input);
  const ico =
    fields.ico === undefined || fields.ico === null ? undefined : EffectString.trim(fields.ico);
  const idempotency = {
    scope: { _tag: "User", userId: caller.userId } as const,
    key: opts?.requestKey,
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
      ? resolved.caller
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

export const listMine = Effect.fnUntraced(function* (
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

export const enter = Effect.fnUntraced(function* (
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

export const lookupCompany = Effect.fnUntraced(function* (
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

export const close = Effect.fnUntraced(function* (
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

export const recordAccessEvent = Effect.fnUntraced(function* (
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
