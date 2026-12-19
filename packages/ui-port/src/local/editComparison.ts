import {
  BankAccountId,
  ContactDefaults,
  ContactId,
  type ContactView,
  DocumentView,
  PriceListItemId,
  VatTreatment,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import type { Intent } from "./schema";
import { DraftPatch, hasReviewConflict } from "./specs";

export const ReviewGroup = Schema.Struct({
  key: Schema.String,
  fields: Schema.Array(Schema.String),
  original: Schema.NullOr(Schema.String),
  mine: Schema.String,
  latest: Schema.NullOr(Schema.String),
  conflict: Schema.Boolean,
});
export type ReviewGroup = typeof ReviewGroup.Type;

export const EditReview = Schema.Struct({
  intentId: Schema.String,
  requestKey: Schema.String,
  userId: Schema.String,
  workspaceId: WorkspaceId,
  kind: Schema.Literals(["contacts.update", "documents.editDraft"]),
  id: Schema.String,
  revision: Schema.Int,
  groups: Schema.Array(ReviewGroup),
  suggested: Schema.Json,
  latest: Schema.Json,
  mine: Schema.Json,
});
export type EditReview = typeof EditReview.Type;

// ContactInput is open on the wire. Match the editable subset of core's ContactSaveFields.
const text = Schema.String.pipe(Schema.NullOr, Schema.optionalKey);
const ContactEdit = Schema.Struct({
  roles: Schema.Literals(["customer", "supplier"]).pipe(Schema.NonEmptyArray, Schema.optionalKey),
  name: Schema.optionalKey(Schema.Trimmed.pipe(Schema.check(Schema.isMinLength(1)))),
  ico: text,
  dic: text,
  legalForm: text,
  address: Schema.optionalKey(
    Schema.Struct({
      street: text,
      city: text,
      postalCode: text,
      country: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/))),
    }),
  ),
  billingEmails: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)).pipe(
    Schema.Array,
    Schema.optionalKey,
  ),
  phone: text,
  note: text,
  defaults: Schema.optionalKey(ContactDefaults),
});

const contactGroups = {
  roles: "roles",
  name: "identity",
  ico: "identity",
  dic: "identity",
  legalForm: "identity",
  address: "identity",
  billingEmails: "billingEmails",
  phone: "phone",
  note: "note",
} satisfies Record<Exclude<keyof typeof ContactEdit.Type, "defaults">, string>;
const defaultGroups = {
  currency: "billing",
  paymentMethod: "billing",
  dueDays: "billing",
  preferredSeriesByKind: "billing",
  language: "language",
  defaultNote: "defaultNote",
  reminderPolicy: "reminderPolicy",
  emailTexts: "emailTexts",
} satisfies Record<keyof ContactDefaults, string>;
const draftGroups = {
  contact: "terms",
  issuedOn: "terms",
  taxableSupplyOn: "terms",
  currency: "terms",
  due: "terms",
  paymentMethod: "terms",
  bankAccount: "terms",
  pricesIncludeVat: "terms",
  variableSymbol: "terms",
  fx: "terms",
  series: "series",
  language: "language",
  emailTexts: "language",
  orderNumber: "orderNumber",
  note: "note",
  lines: "lines",
} satisfies Record<keyof typeof DraftPatch.Type, string>;

type Fields = Readonly<Record<string, Schema.Json>>;
const record = Schema.decodeUnknownOption(Schema.JsonObject);
const fields = (value: Schema.Json | undefined): Fields =>
  Option.getOrElse(record(value), () => ({}));
const strict = { onExcessProperty: "error" } as const;
const draftCodec = Schema.toCodecJson(DraftPatch);
const decodeDraft = Schema.decodeUnknownOption(draftCodec, strict);
const decodeContact = Schema.decodeUnknownOption(Schema.toCodecJson(ContactEdit), strict);
const encodeDraft = Schema.encodeOption(draftCodec);

export const validEdit: {
  (kind: EditReview["kind"], payload: Schema.Json): boolean;
  (payload: Schema.Json): (kind: EditReview["kind"]) => boolean;
} = Fn.dual(2, (kind: EditReview["kind"], payload: Schema.Json): boolean =>
  kind === "contacts.update"
    ? Option.isSome(decodeContact(payload))
    : Option.isSome(decodeDraft(payload)),
);

const contactView = Schema.decodeUnknownOption(
  Schema.Struct({
    ...ContactEdit.fields,
    id: Schema.String,
    defaults: ContactDefaults,
    revision: Schema.Int,
    archived: Schema.optionalKey(Schema.Literal(false)),
    remote: Schema.optionalKey(Schema.Never),
  }),
);
const projectContact = (
  value: ContactView | DocumentView | Schema.Json | undefined,
  id: string,
  revision: number | null | undefined,
) => {
  const view = Option.getOrNull(contactView(value));
  if (view === null || view.id !== id || (revision !== undefined && view.revision !== revision))
    return null;
  const { id: _id, revision: _revision, archived: _archived, remote: _remote, ...edit } = view;
  return Option.getOrNull(record(edit));
};

// LineView is opaque. HTTP returns JSON decimals, while an in-process view can contain BigDecimals.
const Line = Schema.Struct({
  item: PriceListItemId.pipe(Schema.NullOr, Schema.optional),
  description: Schema.String,
  quantity: Schema.NullOr(Schema.BigDecimal),
  unit: Schema.NullOr(Schema.String),
  unitPrice: Schema.BigDecimal,
  treatment: VatTreatment,
  deducts: Schema.optionalKey(Schema.Null),
});
const readLines = Schema.decodeUnknownOption(
  Schema.NonEmptyArray(Schema.Union([Line, Schema.toCodecJson(Line)])),
);
const readBuyer = Schema.decodeUnknownOption(Schema.Struct({ contactId: ContactId }));
const readIssuer = Schema.decodeUnknownOption(
  Schema.Struct({
    workspaceId: Schema.optionalKey(WorkspaceId),
    bankAccount: Schema.Struct({ id: BankAccountId }).pipe(Schema.NullOr, Schema.optionalKey),
  }),
);

// The JSON codec represents explicit undefined as null. Drop only omitted values.
// In particular an absent unit inherits a catalogue unit, while null clears it.
const normalizedLine = (line: typeof Line.Type) => {
  const values = {
    description: line.description,
    quantity: line.quantity,
    unit: line.unit,
    unitPrice: line.unitPrice,
    vat: line.treatment,
  };
  return line.item === null || line.item === undefined ? values : { ...values, item: line.item };
};

const draftFields = (patch: typeof DraftPatch.Type) =>
  encodeDraft(patch).pipe(
    Option.flatMap(record),
    Option.map((value) =>
      Rec.filter(value, (v, k) => v !== null || k === "emailTexts" || k === "fx"),
    ),
  );

const projectDraft = (view: DocumentView, workspaceId: WorkspaceId) => {
  const lines = Option.getOrNull(readLines(view.lines));
  const buyer = Option.getOrNull(readBuyer(view.contact));
  const issuer = Option.getOrNull(readIssuer(view.issuer));
  if (
    lines === null ||
    buyer === null ||
    issuer === null ||
    (issuer.workspaceId !== undefined && issuer.workspaceId !== workspaceId)
  )
    return null;
  const { fx, dates } = view;
  return Option.getOrNull(
    draftFields({
      contact: buyer.contactId,
      lines: Arr.map(lines, normalizedLine),
      currency: view.totals.gross.currency,
      issuedOn: dates.issuedOn,
      taxableSupplyOn: dates.taxableSupplyOn ?? undefined,
      due: { on: dates.dueOn },
      paymentMethod: view.paymentMethod,
      bankAccount: issuer.bankAccount?.id,
      variableSymbol: view.variableSymbol,
      pricesIncludeVat: view.pricesIncludeVat ?? false,
      fx: fx?.source === "manual" ? { manual: { rate: fx.rate, quantity: fx.quantity } } : null,
    }),
  );
};

const isDraft = (view: DocumentView) =>
  view.status === "draft" &&
  !view.locked &&
  view.number === null &&
  (view.kind === "invoice" || view.kind === "proforma");
const readDocument = Schema.decodeUnknownOption(Schema.toCodecJson(DocumentView));
const draftVersions = (
  intent: Intent,
  workspaceId: WorkspaceId,
  id: string,
  current: ContactView | DocumentView,
) => {
  if (!(Schema.is(DocumentView)(current) && isDraft(current)) || current.id !== id) return null;
  const latest = projectDraft(current, workspaceId);
  const original = Option.getOrNull(readDocument(intent.base));
  if (
    original !== null &&
    (!isDraft(original) || original.id !== id || original.kind !== current.kind)
  )
    return null;
  const base =
    original?.revision === intent.expectedRevision ? projectDraft(original, workspaceId) : null;
  const patch = decodeDraft(intent.payload).pipe(Option.flatMap(draftFields), Option.getOrNull);
  if (latest === null || patch === null) return null;
  return { base, latest, patch };
};

const contactVersions = (intent: Intent, id: string, current: ContactView | DocumentView) => {
  const latest = projectContact(current, id, undefined);
  const base = projectContact(intent.base, id, intent.expectedRevision);
  const patch = Option.getOrNull(record(intent.payload));
  if (latest === null || patch === null || !validEdit("contacts.update", patch)) return null;
  if (patch["address"] === undefined) return { base, latest, patch };
  const address = { ...fields((base ?? latest)["address"]), ...fields(patch["address"]) };
  return { base, latest, patch: { ...patch, address } };
};

interface Group {
  readonly key: string;
  readonly fields: readonly string[];
  readonly defaults: boolean;
}
const groupsOf = (map: Readonly<Record<string, string>>, defaults = false): readonly Group[] =>
  Arr.map(
    Rec.toEntries(Arr.groupBy(Rec.keys(map), (field) => map[field] ?? field)),
    ([key, names]) => ({ key, fields: names, defaults }),
  );
const contacts = [...groupsOf(contactGroups), ...groupsOf(defaultGroups, true)];
const drafts = groupsOf(draftGroups);
const groupsFor = (kind: EditReview["kind"]) => (kind === "contacts.update" ? contacts : drafts);

const section = (edit: Fields, group: Group) => (group.defaults ? fields(edit["defaults"]) : edit);
const select = (edit: Fields, group: Group) =>
  Rec.filter(section(edit, group), (_, field) => group.fields.includes(field));
const replace = (edit: Fields, source: Fields, group: Group): Fields => {
  const rest = Rec.filter(section(edit, group), (_, field) => !group.fields.includes(field));
  const result = { ...rest, ...select(source, group) };
  return group.defaults ? { ...edit, defaults: result } : result;
};

export const choose: {
  (review: EditReview, latestKeys: readonly string[]): Schema.Json;
  (latestKeys: readonly string[]): (review: EditReview) => Schema.Json;
} = Fn.dual(2, (review: EditReview, latestKeys: readonly string[]): Schema.Json => {
  const latest = fields(review.latest);
  let result = fields(review.suggested);
  for (const group of groupsFor(review.kind)) {
    if (latestKeys.includes(group.key)) result = replace(result, latest, group);
  }
  return result;
});

const isArray = Schema.is(Schema.Array(Schema.Json));
const readable = (value: Schema.Json): string => {
  if (value === null || value === "") return "—";
  if (isArray(value)) return value.length === 0 ? "—" : Arr.join(Arr.map(value, readable), "\n");
  if (Option.isNone(record(value))) return String(value);
  const entries = Rec.toEntries(fields(value));
  return entries.length === 0
    ? "—"
    : Arr.join(
        Arr.map(entries, ([key, item]) => `${key}: ${readable(item)}`),
        " · ",
      );
};
const describe = (values: Fields) => {
  const entries = Rec.toEntries(values);
  const first = entries[0];
  return first !== undefined && entries.length === 1 ? readable(first[1]) : readable(values);
};

const comparableLine = (value: Schema.Json) => {
  const line = fields(value);
  const { item, quantity, unit, ...rest } = line;
  return {
    ...rest,
    item: item ?? null,
    quantity: quantity ?? null,
    unit: item === undefined || item === null ? (unit ?? null) : unit,
  };
};

const comparable = (values: Fields) => {
  const lines = values["lines"];
  if (isArray(lines)) return Arr.map(lines, comparableLine);
  const roles = values["roles"];
  if (Arr.isArray(roles)) return new Set(roles);
  if (Equal.equals(values["reminderPolicy"], { mode: "inherit" })) return {};
  return values;
};

interface Versions {
  readonly base: Fields | null;
  readonly latest: Fields;
  readonly patch: Fields;
}

// DocumentView doesn't expose note, order, language, email copy or series. Keeping the
// server version means omitting those keys from the patch, never inventing editor defaults.
const hidden = ["note", "orderNumber", "language", "emailTexts", "series"];
const originalGroup = (group: Group, { base, patch }: Versions, draft: boolean) => {
  if (base === null) return null;
  if (
    draft &&
    Arr.some(group.fields, (field) => hidden.includes(field) && patch[field] !== undefined)
  )
    return null;
  return select(base, group);
};

const differs = (values: Fields, original: Fields | null) =>
  original === null || !Equal.equals(comparable(values), comparable(original));

const compareGroup = (group: Group, versions: Versions, mine: Fields, draft: boolean) => {
  const local = select(mine, group);
  const server = select(versions.latest, group);
  if (!differs(local, server)) return null;
  const original = originalGroup(group, versions, draft);
  const touched = group.defaults
    ? versions.patch["defaults"] !== undefined
    : Rec.size(select(versions.patch, group)) > 0;
  const changed = touched && differs(local, original);
  const remote = differs(server, original);
  return {
    changed,
    remote,
    review: {
      key: group.key,
      fields: group.defaults ? Arr.map(group.fields, (name) => `defaults.${name}`) : group.fields,
      original: original === null ? null : describe(original),
      mine: describe(local),
      latest:
        draft && Arr.some(group.fields, (field) => hidden.includes(field))
          ? null
          : describe(server),
      conflict: changed && remote,
    },
  };
};

type Comparison = NonNullable<ReturnType<typeof compareGroup>>;

const identifierChanged = (base: Fields, edit: Fields) =>
  base["ico"] !== edit["ico"] || base["dic"] !== edit["dic"];

const roleRemoved = (base: Fields, edit: Fields) => {
  const before = base["roles"];
  const after = edit["roles"];
  return (
    isArray(before) && isArray(after) && Arr.some(before, (role) => !Arr.contains(after, role))
  );
};

const financial = ["terms", "series", "lines"];
const billing = ["billing", "billingEmails", "reminderPolicy", "emailTexts"];

// A changed legal identifier can redirect any edit. A new customer or tax context
// can change the effect of lines even when the lines themselves did not move.
const dependent = (key: string, remote: string, versions: Versions, mine: Fields) => {
  const { base, latest } = versions;
  if (base === null) return false;
  if (remote === "identity" && identifierChanged(base, latest)) return true;
  if (key === "identity" && identifierChanged(base, mine)) return true;
  if (key === "roles" && billing.includes(remote)) return roleRemoved(base, mine);
  if (remote === "roles" && billing.includes(key)) return roleRemoved(base, latest);
  return financial.includes(key) && financial.includes(remote);
};

const compareVersions = (kind: EditReview["kind"], versions: Versions) => {
  const { base, latest, patch } = versions;
  const mine = { ...(base ?? latest), ...patch };
  let suggested = latest;
  const comparisons: Comparison[] = [];
  for (const group of groupsFor(kind)) {
    const comparison = compareGroup(group, versions, mine, kind === "documents.editDraft");
    if (comparison === null) continue;
    comparisons.push(comparison);
    if (comparison.changed) suggested = replace(suggested, mine, group);
  }
  const groups = Arr.map(comparisons, ({ changed, review }) => {
    if (!changed || review.conflict) return review;
    const conflict = Arr.some(
      comparisons,
      (other) => other.remote && dependent(review.key, other.review.key, versions, mine),
    );
    return { ...review, conflict };
  });
  return { mine, latest, suggested, groups };
};

export const compareEdit: {
  (
    intent: Intent,
    workspaceId: WorkspaceId,
    current: ContactView | DocumentView,
  ): EditReview | null;
  (
    workspaceId: WorkspaceId,
    current: ContactView | DocumentView,
  ): (intent: Intent) => EditReview | null;
} = Fn.dual(
  3,
  (
    intent: Intent,
    workspaceId: WorkspaceId,
    current: ContactView | DocumentView,
  ): EditReview | null => {
    const { kind, target, scope } = intent;
    if (
      intent.state._tag !== "Stale" ||
      target?._tag !== "Server" ||
      scope._tag !== "Workspace" ||
      scope.workspaceId !== workspaceId
    )
      return null;
    if (!hasReviewConflict(kind)) return null;
    const id = target.id;
    const draft = kind === "documents.editDraft";
    const versions = draft
      ? draftVersions(intent, workspaceId, id, current)
      : contactVersions(intent, id, current);
    if (versions === null) return null;
    const { mine, latest, suggested, groups } = compareVersions(kind, versions);
    if (!validEdit(kind, suggested)) return null;
    return {
      intentId: intent.id,
      requestKey: intent.requestKey,
      userId: scope.userId,
      workspaceId,
      kind,
      id,
      revision: current.revision,
      groups,
      suggested,
      latest,
      mine,
    };
  },
);
