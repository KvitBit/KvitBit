/**
 * The import plan: every source row of a session's files with a stable key, its parent and its
 * checked row, in the order the worker writes them (ADR 0019). Pure and rebuilt from the files.
 */
import type { Action } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import type { ContactDraft, DocumentDraft, ExpenseDraft, PaymentDraft } from "./drafts";
import { importExecuteRequirements } from "./requirements";
import { readSourceFile, type SourceFile } from "./sourceFile";
import {
  type CheckedRow,
  checkContact,
  checkDocument,
  checkExpense,
  checkPayment,
  type SourceEdits,
} from "./sourceRows";
import type {
  ImportedContact,
  ImportedDocument,
  ImportedExpense,
  ImportedPayment,
  ImportFileInput,
  ImportInclude,
} from "./types";

export interface PlanFileInput extends ImportFileInput {
  readonly id: string;
}

interface PlanItemBase<Kind extends string, Row> extends CheckedRow<Row> {
  readonly kind: Kind;
  readonly key: string;
  readonly fileId: string;
  /** The key of the contact, document or expense this item needs first. */
  readonly parent: string | null;
  /**
   * The provider's id, with `#n` for a different row that repeats an earlier id. A row without an
   * id of its own gets one from its content, so it survives a file whose rows moved.
   */
  readonly externalId: string;
  /** The id earlier importers used for this row in request keys. */
  readonly sourceId: string;
}
export type PlanContact = PlanItemBase<"contact", ImportedContact>;
export type PlanDocument = PlanItemBase<"document", ImportedDocument>;
export type PlanExpense = PlanItemBase<"expense", ImportedExpense>;
export type PlanPayment = PlanItemBase<"payment", ImportedPayment>;
export type PlanItem = PlanContact | PlanDocument | PlanExpense | PlanPayment;

export interface PlanFile extends Omit<SourceFile, "drafts"> {
  readonly id: string;
}

export interface ImportPlan {
  readonly files: ReadonlyArray<PlanFile>;
  readonly items: ReadonlyArray<PlanItem>;
  /** What the member must be allowed to do, including for rows that still need a correction. */
  readonly requires: ReadonlyArray<Action>;
}

/** Ids a parser made up from a row's position. Another file reuses them for other rows. */
const POSITIONAL_ID =
  /^(?:fakturoid-(?:subject|inv|exp)-\d+|csv-contact-\d+|vcard-\d+|pohoda-(?:contact|adb)-\d+|pohoda-.*-\d+)$/;

const encodeContent = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));

const contentId = (draft: { readonly externalId: string }): string => {
  const { externalId, ...content } = draft;
  const text = encodeContent(content).pipe(
    Result.getOrThrow,
    // Payment ids start with their row's id, which must not make the content look different.
    EffectString.replaceAll(`"${externalId}:`, '":'),
  );
  const hash = new Bun.CryptoHasher("sha256").update(text).digest("hex");
  return `row-${EffectString.slice(0, 24)(hash)}`;
};

const stableId = (draft: { readonly externalId: string }): string =>
  POSITIONAL_ID.test(draft.externalId) ? contentId(draft) : draft.externalId;

interface Keyed<Draft> {
  readonly key: string;
  readonly externalId: string;
  readonly sourceId: string;
  readonly fileId: string;
  readonly draft: Draft;
}

/**
 * Keys drafts of one kind across files. A row that repeats an id gets `#2`, `#3` and so on, unless
 * its content is the same too: then it is the same row uploaded twice.
 */
const makeKeyring = <Draft extends { readonly externalId: string }>(kind: string) => {
  const byId = new Map<string, Array<Keyed<Draft>>>();
  const byFile = new Map<string, Keyed<Draft>>();
  const add = (fileId: string, draft: Draft): Keyed<Draft> | null => {
    const id = stableId(draft);
    const same = byId.get(id) ?? [];
    // Equal content is what gives two rows without an id the same one.
    const known = EffectArray.findFirst(
      same,
      (other) => id !== draft.externalId || Equal.equals(other.draft, draft),
    );
    const scope = `${fileId}:${draft.externalId}`;
    if (Option.isSome(known)) {
      if (!byFile.has(scope)) byFile.set(scope, known.value);
      return null;
    }
    const externalId = same.length === 0 ? id : `${id}#${same.length + 1}`;
    const entry = {
      key: `${kind}:${externalId}`,
      externalId,
      sourceId: draft.externalId,
      fileId,
      draft,
    };
    byId.set(id, [...same, entry]);
    if (!byFile.has(scope)) byFile.set(scope, entry);
    return entry;
  };
  /** A reference means the row in its own file, or else the first one in any file. */
  const resolve = (fileId: string, externalId: string | undefined): Keyed<Draft> | null =>
    externalId === undefined
      ? null
      : (byFile.get(`${fileId}:${externalId}`) ?? byId.get(externalId)?.[0] ?? null);
  return { add, resolve };
};

const isBlank = (draft: ContactDraft): boolean =>
  draft.name === null &&
  draft.ico === null &&
  draft.dic === null &&
  draft.phone === null &&
  draft.billingEmails.length === 0;

const ALL: ImportInclude = { contacts: true, documents: true, payments: true, expenses: true };
const NO_EDITS: SourceEdits = {};

interface ReadFile extends SourceFile {
  readonly id: string;
}

interface PlanScope {
  readonly files: ReadonlyArray<ReadFile>;
  readonly include: ImportInclude;
  readonly editsOf: (key: string) => SourceEdits;
}

const collect = <Draft extends { readonly externalId: string }>(
  files: ReadonlyArray<ReadFile>,
  keys: ReturnType<typeof makeKeyring<Draft>>,
  draftsOf: (file: ReadFile) => ReadonlyArray<Draft>,
): ReadonlyArray<Keyed<Draft>> =>
  EffectArray.flatMap(files, (file) =>
    EffectArray.flatMap(draftsOf(file), (draft) => {
      const entry = keys.add(file.id, draft);
      return entry === null ? [] : [entry];
    }),
  );

type Counter = (externalId: string) => string;

const makeCounter = (): Counter => {
  const seen = new Map<string, number>();
  return (externalId) => {
    const count = (seen.get(externalId) ?? 0) + 1;
    seen.set(externalId, count);
    return count === 1 ? externalId : `${externalId}#${count}`;
  };
};

const withItsExternalId = <Row extends { readonly externalId: string }>(
  checked: CheckedRow<Row>,
  externalId: string,
): CheckedRow<Row> =>
  checked.row === null ? checked : { ...checked, row: { ...checked.row, externalId } };

const planPayments = (
  { include, editsOf }: PlanScope,
  nextId: Counter,
  parent: PlanDocument | PlanExpense,
  payments: ReadonlyArray<PaymentDraft>,
): ReadonlyArray<PlanPayment> =>
  include.payments
    ? EffectArray.map(payments, (draft) => {
        const externalId = nextId(
          EffectString.replace(parent.sourceId, parent.externalId)(draft.externalId),
        );
        const key = `payment:${externalId}`;
        const target = { number: parent.label.number, name: parent.label.name };
        return {
          kind: "payment",
          key,
          externalId,
          sourceId: draft.externalId,
          fileId: parent.fileId,
          parent: parent.key,
          ...withItsExternalId(checkPayment({ draft, edits: editsOf(key), target }), externalId),
        };
      })
    : [];

type ContactKeys = ReturnType<typeof makeKeyring<ContactDraft>>;

/** The contact a row names: what the row waits for, and how lists name it. */
const contactFor = (
  { include }: PlanScope,
  keys: ContactKeys,
  fileId: string,
  externalId: string | undefined,
) => {
  const entry = keys.resolve(fileId, externalId);
  return {
    parent: include.contacts ? (entry?.key ?? null) : null,
    externalId: entry?.externalId ?? externalId,
    name: entry?.draft.name ?? null,
  };
};

const planContacts = (scope: PlanScope, keys: ContactKeys): ReadonlyArray<PlanContact> =>
  EffectArray.map(
    collect(scope.files, keys, ({ drafts }) =>
      EffectArray.filter(drafts.contacts, (draft) => !isBlank(draft)),
    ),
    ({ draft, ...entry }): PlanContact => ({
      ...entry,
      kind: "contact",
      parent: null,
      ...withItsExternalId(
        checkContact({ draft, edits: scope.editsOf(entry.key) }),
        entry.externalId,
      ),
    }),
  );

const planDocument = (
  scope: PlanScope,
  contacts: ContactKeys,
  { draft, ...entry }: Keyed<DocumentDraft>,
): PlanDocument => {
  const customer = contactFor(scope, contacts, entry.fileId, draft.contactExternalId);
  const row = checkDocument({
    draft: { ...draft, contactExternalId: customer.externalId ?? "" },
    edits: scope.editsOf(entry.key),
    customer: customer.name,
  });
  return {
    ...entry,
    kind: "document",
    parent: customer.parent,
    ...withItsExternalId(row, entry.externalId),
  };
};

const planExpense = (
  scope: PlanScope,
  contacts: ContactKeys,
  { draft, ...entry }: Keyed<ExpenseDraft>,
): PlanExpense => {
  const supplier = contactFor(scope, contacts, entry.fileId, draft.supplierExternalId);
  const row = checkExpense({
    draft: { ...draft, supplierExternalId: supplier.externalId },
    edits: scope.editsOf(entry.key),
    supplier: supplier.name,
  });
  return {
    ...entry,
    kind: "expense",
    parent: supplier.parent,
    ...withItsExternalId(row, entry.externalId),
  };
};

const planDocuments = (
  scope: PlanScope,
  contacts: ContactKeys,
  nextPaymentId: Counter,
): ReadonlyArray<PlanItem> =>
  EffectArray.flatMap(
    collect(scope.files, makeKeyring<DocumentDraft>("document"), ({ drafts }) => drafts.documents),
    (entry) => {
      const item = planDocument(scope, contacts, entry);
      return [item, ...planPayments(scope, nextPaymentId, item, entry.draft.payments)];
    },
  );

const planExpenses = (
  scope: PlanScope,
  contacts: ContactKeys,
  nextPaymentId: Counter,
): ReadonlyArray<PlanItem> =>
  EffectArray.flatMap(
    collect(scope.files, makeKeyring<ExpenseDraft>("expense"), ({ drafts }) => drafts.expenses),
    (entry) => {
      const item = planExpense(scope, contacts, entry);
      return [item, ...planPayments(scope, nextPaymentId, item, entry.draft.payments)];
    },
  );

const buildItems = (scope: PlanScope): ReadonlyArray<PlanItem> => {
  const { include } = scope;
  const keys = makeKeyring<ContactDraft>("contact");
  // Contacts are read even when they are not imported, so other rows can show their names.
  const contacts = planContacts(scope, keys);
  // Repeated uploads are dropped with their document, so payments that repeat here are distinct.
  const nextPaymentId = makeCounter();
  return [
    ...(include.contacts ? contacts : []),
    ...(include.documents ? planDocuments(scope, keys, nextPaymentId) : []),
    ...(include.expenses ? planExpenses(scope, keys, nextPaymentId) : []),
  ];
};

const requiredActions = (
  files: ReadonlyArray<ReadFile>,
  include: ImportInclude,
): ReadonlyArray<Action> =>
  EffectArray.dedupe([
    "import.run" as const,
    ...importExecuteRequirements({
      bundle: {
        contacts: EffectArray.flatMap(files, ({ drafts }) => drafts.contacts),
        documents: EffectArray.flatMap(files, ({ drafts }) => drafts.documents),
        expenses: EffectArray.flatMap(files, ({ drafts }) => drafts.expenses),
      },
      include,
    }),
  ]);

/** Builds the plan. `edits` are the person's corrections by item key. */
export const planImport = ({
  files,
  include = ALL,
  edits,
}: {
  readonly files: ReadonlyArray<PlanFileInput>;
  readonly include?: ImportInclude | undefined;
  readonly edits?: ReadonlyMap<string, SourceEdits> | undefined;
}): ImportPlan => {
  const read = EffectArray.map(files, (file) => ({ id: file.id, ...readSourceFile(file) }));
  return {
    files: EffectArray.map(read, ({ id, format, contents, problem }) => ({
      id,
      format,
      contents,
      problem,
    })),
    items: buildItems({ files: read, include, editsOf: (key) => edits?.get(key) ?? NO_EDITS }),
    requires: requiredActions(read, include),
  };
};
