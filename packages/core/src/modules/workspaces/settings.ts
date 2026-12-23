/**
 * Workspace read (`current`) and settings writes (`updateIssuingEntity`, `updateSettings`).
 */

import type {
  Caller,
  IsoDate,
  Issue,
  NumberingSeriesView as SeriesView,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  DocumentKind as DocumentKindSchema,
  mergeEmailTexts,
  PdfTemplate,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { newId } from "../../shared/ids";
import { brandingIssues, mergeBranding } from "./branding";
import { emailTextIssues } from "./emailTexts";
import {
  type IssuingEntity,
  IssuingEntityPatchFields,
  type SeriesByKind,
  type SettingsPatchFields as SettingsPatch,
  SettingsPatchFields,
  type WorkspaceRow,
} from "./model";
import { isValidIco } from "./registry";
import {
  decodeInput,
  failIssues,
  invalid,
  issue,
  isValidEmail,
  isValidSlug,
  MAX_DUE_DAYS,
  MAX_REMINDER_OFFSETS,
  nowIso,
  SLUG_ALIAS_TTL_MILLIS,
  storeOnly,
  today,
} from "./rules";
import {
  audit,
  diff,
  issuingEntityJsonObject,
  lockForSettings,
  slugFree,
  type WorkspaceServices,
  type WorkspacesImpl,
  workspaceJsonObject,
  workspaceView,
} from "./support";

export const readCurrent = Effect.fnUntraced(function* (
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

export const applyIssuingEntityPatch = Effect.fnUntraced(function* (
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
    ...diff(
      "issuingEntity.",
      issuingEntityJsonObject(row.issuingEntity),
      issuingEntityJsonObject(issuingEntity),
    ),
    ...(taxRegimes === row.taxRegimes
      ? []
      : [{ path: "taxRegimes", before: row.taxRegimes, after: taxRegimes }]),
  ]);
  return yield* workspaceView(services, next);
});

export const updateIssuingEntity = Effect.fnUntraced(function* (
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
  const { revision: _a, ...beforeFields } = workspaceJsonObject(row);
  const { revision: _b, ...afterFields } = workspaceJsonObject(saved);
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

export const updateSettings = Effect.fnUntraced(function* (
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
