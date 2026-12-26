import { describe, expect, expectTypeOf, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import { SYNC_COLLECTIONS, WORKSPACE_LOOKUPS } from "@kvitbit/domain/contract";
import { GETS, LISTS, SENDERS } from "@kvitbit/local-adapters/remote";
import {
  COLLECTION_SCHEMAS,
  type ContractClient,
  GETTABLE_COLLECTIONS,
  type GettableCollection,
  INTENT_KINDS,
  INTENT_SPECS,
  LOCAL_POLICY,
  LOOKUP_SCHEMAS,
  type LocalPolicy,
  type OnlineClient,
  type OnlineOperation,
  policyFor,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as SchemaAST from "effect/SchemaAST";
import * as Str from "effect/String";
import { json, withRemote } from "../local/remote/harness";

const names = <T extends object>(record: T) =>
  Arr.map(Reflect.ownKeys(record), String).sort(Order.String);
const inventory = (groups: Readonly<Record<string, { endpoints: object }>>) =>
  Arr.flatMap(Rec.toEntries(groups), ([group, value]) =>
    Arr.map(names(value.endpoints), (endpoint) => `${group}.${endpoint}`),
  ).sort(Order.String);
const policyNames = Arr.flatMap(Rec.toEntries(LOCAL_POLICY), ([group, ops]) =>
  Arr.map(names(ops), (endpoint) => `${group}.${endpoint}`),
).sort(Order.String);
const contract = inventory(Api.groups);

const coverage = () => {
  const rows: string[] = [];
  for (const [group, definition] of Rec.toEntries(Api.groups)) {
    for (const [endpoint, op] of Rec.toEntries<string, Endpoint>(definition.endpoints)) {
      const decision = policyFor({ group, endpoint });
      if (decision === undefined) throw new Error(`Unclassified ${group}.${endpoint}`);
      let target = "";
      if ("collection" in decision) target = decision.collection;
      else if ("lookup" in decision) target = decision.lookup;
      else if ("intent" in decision) target = decision.intent;
      const reason =
        "authority" in decision
          ? `${decision.authority === "server" ? "server" : `migration #${decision.issue}`} — ${decision.reason}`
          : "store";
      rows.push(
        `${group}.${endpoint} | ${op.method} | ${Str.trim(`${decision.kind} ${target}`)} | ${reason}${confirmsLabel(decision)}`,
      );
    }
  }
  return Arr.join(rows, "\n");
};

type Decision = NonNullable<ReturnType<typeof policyFor>>;

/** ADR-0018 write-through: which gettable collection (and reply fields) an endpoint confirms. */
function confirmsLabel(d: Decision): string {
  if (!("confirms" in d) || d.confirms === undefined) return "";
  const path = d.confirms.path === undefined ? "" : `.{${Arr.join(d.confirms.path, ",")}}`;
  return ` | confirms ${d.confirms.collection}${path}`;
}
const localOperation = (d: Decision): string | undefined => {
  if ("collection" in d) {
    const owner = d.collection === "priceListItems" ? "priceList" : d.collection;
    return `${owner}.${d.kind === "list" && owner === "contacts" ? "search" : d.kind}`;
  }
  if ("intent" in d)
    return Str.replace(
      "documents.editDraft",
      "documents.edit",
    )(Str.replace("account.", "me.")(d.intent));
  if (d.kind === "lookupSync") return "sync.lookups";
  if (d.kind === "templateDetail") return "templates.get";
  if (d.kind === "lookup")
    return {
      workspace: "workspace.current",
      series: "workspace.listSeries",
      bankAccounts: "workspace.listBankAccounts",
      templates: "templates.list",
      branding: "branding.getBranding",
      preferences: "me.getPreferences",
      taxProfile: "taxProfile.get",
      taxDefaults: "taxProfile.defaults",
    }[d.lookup];
  if (d.kind === "feed") return "sync.changes";
  if (d.kind === "stream") return "sync.subscribeChanges";
};

type Endpoint = Pick<typeof Api.groups.contacts.endpoints.get, "payload" | "success"> & {
  readonly method: string;
};

// HTTP alone cannot distinguish a lookup with a body from a mutation. Verify
// the read-only POSTs against their semantics independently of the snapshot.
const readPosts = new Set([
  "themes.resolve",
  "imports.inspect",
  "imports.status",
  "imports.checkSession",
  "imports.previewSessionFile",
  "documents.preview",
  "documents.previewSend",
  "documents.previewCorrection",
  "documents.previewFinalInvoice",
  "reports.taxExportPreview",
  "reports.taxExport",
  "branding.previewPdf",
  "templates.previewUse",
]);

const compatible = (key: string, op: Endpoint, kind: Decision["kind"]) => {
  const read = op.method === "GET" || (op.method === "POST" && readPosts.has(key));
  const responses = Arr.fromIterable(op.success);
  if (op.payload.has("multipart/form-data"))
    return kind === "upload" && (op.method === "POST" || op.method === "PUT");
  if (Arr.some(responses, Predicate.isTagged("StreamUint8Array")))
    return read && kind === "download";
  if (
    Arr.some(
      responses,
      (schema) =>
        Predicate.isTagged(schema, "StreamSse") || Predicate.isTagged(schema, "StreamNdjson"),
    )
  )
    return op.method === "GET" && kind === "stream";
  if (read)
    return (
      kind === "read" ||
      (op.method === "GET" &&
        ["list", "get", "feed", "lookup", "lookupSync", "templateDetail"].includes(kind))
    );
  if (kind === "paymentRemoval" || key === "payments.remove")
    return kind === "paymentRemoval" && key === "payments.remove";
  if (kind === "bankMovementAllocate" || key === "bankMovements.allocate")
    return kind === "bankMovementAllocate" && key === "bankMovements.allocate";
  return ["write", "queue", "scheduled", "issued"].includes(kind);
};

const consistent = (key: string, op: Endpoint, d: Decision) => {
  const local = localOperation(d);
  if (local !== undefined && key !== local) return false;
  if ("authority" in d && Str.trim(d.reason) === "") return false;
  if ("issue" in d && !(Number.isInteger(d.issue) && d.issue > 0)) return false;
  return compatible(key, op, d.kind);
};

const bindings = () => {
  const lists: string[] = [],
    gets: string[] = [],
    lookups: string[] = [],
    intents: string[] = [],
    online: string[] = [];
  for (const [group, definition] of Rec.toEntries(Api.groups)) {
    for (const [endpoint, op] of Rec.toEntries<string, Endpoint>(definition.endpoints)) {
      const key = `${group}.${endpoint}`;
      const d = policyFor({ group, endpoint });
      if (d === undefined) throw new Error(key);
      if (!consistent(key, op, d)) throw new Error(`Contradictory policy for ${key}`);
      if ("authority" in d) online.push(key);
      if ("collection" in d) (d.kind === "list" ? lists : gets).push(d.collection);
      if ("lookup" in d) lookups.push(d.lookup);
      if ("intent" in d) intents.push(d.intent);
    }
  }
  return {
    lookups: lookups.sort(Order.String),
    lists: lists.sort(Order.String),
    gets: gets.sort(Order.String),
    intents: intents.sort(Order.String),
    online: online.sort(Order.String),
  };
};

const exposed = (client: OnlineClient) =>
  Arr.flatMap(Rec.toEntries<string, object>(client), ([g, ops]) =>
    Arr.map(names(ops), (k) => `${g}.${k}`),
  ).sort(Order.String);
describe("ADR-0014 operation coverage", () => {
  test("every contract operation has a reviewed policy", () => {
    expect(contract).toEqual(policyNames);
    expect(coverage()).toMatchSnapshot();
    expect(policyFor({ group: "sync", endpoint: "changes" })?.kind).toBe("feed");
    expect(policyFor({ group: "sync", endpoint: "subscribeChanges" })?.kind).toBe("stream");
    expect(policyFor({ group: "documents", endpoint: "edit" })?.kind).toBe("issued");
  });
  test("local decisions match feed, codecs and both adapter dispatch tables", () => {
    const { lists, gets, intents, lookups } = bindings();
    expect(lookups).toEqual(names(LOOKUP_SCHEMAS));
    expect(lookups).toEqual([...WORKSPACE_LOOKUPS, "preferences"].sort(Order.String));
    expect(LOCAL_POLICY.sync.lookups.kind).toBe("lookupSync");
    expect(LOCAL_POLICY.templates.get.kind).toBe("templateDetail");
    expect(lists).toEqual([...SYNC_COLLECTIONS].sort(Order.String));
    expect(lists).toEqual(names(COLLECTION_SCHEMAS));
    expect(gets).toEqual([...GETTABLE_COLLECTIONS].sort(Order.String));
    expect(intents).toEqual([...INTENT_KINDS].sort(Order.String));
    expect(intents).toEqual(names(INTENT_SPECS));
    expect(names(LISTS)).toEqual(lists);
    expect(names(GETS)).toEqual(gets);
    expect(names(SENDERS)).toEqual(intents);
  });
  test("the facade exposes exactly the approved operations", async () => {
    const client = await withRemote(() => json(500)({})).run((r) =>
      Effect.succeed(r.online(() => Effect.void)),
    );
    expect(exposed(client)).toEqual(bindings().online);
    const leaked = { ...client, contacts: { ...client.contacts, create: () => Effect.void } };
    expect(exposed(leaked)).not.toEqual(bindings().online);
  });
  test("a regenerated report cannot authorize contradictory read or file classifications", () => {
    const groups = Api.groups;
    const read = { kind: "read", authority: "server", reason: "fixture" } as const;
    expect(
      consistent("workspace.removeBankAccount", groups.workspace.endpoints.removeBankAccount, read),
    ).toBe(false);
    expect(compatible("imports.execute", groups.imports.endpoints.execute, "read")).toBe(false);
    expect(compatible("themes.resolve", groups.themes.endpoints.resolve, "write")).toBe(false);
    expect(compatible("contacts.search", groups.contacts.endpoints.search, "download")).toBe(false);
    expect(compatible("expenses.attach", groups.expenses.endpoints.attach, "write")).toBe(false);
    expect(compatible("documents.pdf", groups.documents.endpoints.pdf, "read")).toBe(false);
  });
  test("unclassified endpoints and missing mobile handlers break coverage", () => {
    type Extended = ContractClient & {
      contacts: ContractClient["contacts"] & { newOperation: () => void };
    };
    expectTypeOf<typeof LOCAL_POLICY>().not.toMatchTypeOf<LocalPolicy<Extended>>();
    expectTypeOf<OnlineClient<Extended>["contacts"]>().not.toHaveProperty("newOperation");
    expectTypeOf<
      Parameters<OnlineClient["documents"]["edit"]>[0]["status"]
    >().toEqualTypeOf<"issued">();
    expect(
      inventory({
        ...Api.groups,
        contacts: { endpoints: { ...Api.groups.contacts.endpoints, newOperation: {} } },
      }),
    ).not.toEqual(policyNames);
    const { "contacts.create": _missing, ...partial } = SENDERS;
    expect(names(partial)).not.toEqual(bindings().intents);
  });
});

// --- ADR-0018 write-through confirmations ------------------------------------------------------

const signatureNames = (ast: SchemaAST.Objects): string =>
  Arr.join(Arr.map(ast.propertySignatures, (p) => String(p.name)).sort(Order.String), ",");

// Annotated contract views are rebuilt schemas, so compare property names, not identity.
const VIEW_SIGNATURES: ReadonlyMap<string, GettableCollection> = new Map(
  Arr.flatMap(GETTABLE_COLLECTIONS, (collection) => {
    const ast = COLLECTION_SCHEMAS[collection].record.ast;
    return SchemaAST.isObjects(ast) ? [[signatureNames(ast), collection] as const] : [];
  }),
);

interface FoundView {
  readonly collection: GettableCollection;
  /** Top-level reply field holding the view; `null` for a direct view. */
  readonly field: string | null;
}

/**
 * Gettable record views anywhere in a reply schema. `ancestors` is per branch: a shared, mutated
 * set would skip a sibling field reusing the same schema (`CancelResult.document`/`creditNote`).
 */
const findViews = (
  ast: SchemaAST.AST,
  field: string | null,
  ancestors: ReadonlySet<SchemaAST.AST>,
): ReadonlyArray<FoundView> => {
  if (ancestors.has(ast)) return [];
  const within = new Set([...ancestors, ast]);
  if (SchemaAST.isSuspend(ast)) return findViews(ast.thunk(), field, within);
  if (SchemaAST.isUnion(ast)) return Arr.flatMap(ast.types, (t) => findViews(t, field, within));
  if (SchemaAST.isArrays(ast))
    return Arr.flatMap([...ast.elements, ...ast.rest], (t) => findViews(t, field, within));
  if (!SchemaAST.isObjects(ast)) return [];
  const collection = VIEW_SIGNATURES.get(signatureNames(ast));
  if (collection !== undefined) return [{ collection, field }];
  return Arr.flatMap(ast.propertySignatures, (p) =>
    findViews(p.type, field ?? String(p.name), within),
  );
};

const viewsLabel = (views: ReadonlyArray<FoundView>): string | null => {
  if (views.length === 0) return null;
  const collections = Arr.dedupe(Arr.map(views, (v) => v.collection)).sort(Order.String);
  const fields = Arr.dedupe(Arr.filterMap(views, (v) => Result.fromNullishOr(v.field, () => null)));
  return `${Arr.join(collections, "+")}${fields.length === 0 ? "" : `.{${Arr.join(fields.sort(Order.String), ",")}}`}`;
};

const declaredLabel = (d: Decision): string | null => {
  if (!("confirms" in d) || d.confirms === undefined) return null;
  const fields = d.confirms.path === undefined ? [] : [...d.confirms.path].sort(Order.String);
  return `${d.confirms.collection}${fields.length === 0 ? "" : `.{${Arr.join(fields, ",")}}`}`;
};

const WRITE_LIKE: ReadonlySet<Decision["kind"]> = new Set([
  "write",
  "issued",
  "bankMovementAllocate",
]);

/** `key → [views found in the reply schema, confirms declared]` for every online mutation. */
const confirmations = () => {
  const rows: Array<readonly [string, string | null, string | null]> = [];
  for (const [group, definition] of Rec.toEntries(Api.groups)) {
    for (const [endpoint, op] of Rec.toEntries<string, Endpoint>(definition.endpoints)) {
      const d = policyFor({ group, endpoint });
      if (d === undefined || !("authority" in d)) continue;
      const views = Arr.flatMap(Arr.fromIterable(op.success), (schema) =>
        findViews(schema.ast, null, new Set()),
      );
      if (WRITE_LIKE.has(d.kind) || views.length > 0 || declaredLabel(d) !== null)
        rows.push([`${group}.${endpoint}`, viewsLabel(views), declaredLabel(d)] as const);
    }
  }
  return rows;
};

describe("ADR-0018 write-through confirmations", () => {
  test("every write-like online endpoint returning a gettable view declares exactly that confirmation", () => {
    const rows = confirmations();
    const writeLike = Arr.filter(rows, ([key]) => {
      const [group = "", endpoint = ""] = Str.split(key, ".");
      const d = policyFor({ group, endpoint });
      return d !== undefined && WRITE_LIKE.has(d.kind);
    });
    expect(Arr.filter(writeLike, ([, found, declared]) => found !== declared)).toEqual([]);
    // Spot checks that the walk sees nested, optional and array views.
    expect(rows).toContainEqual([
      "documents.cancel",
      "documents.{creditNote,document}",
      "documents.{creditNote,document}",
    ]);
    expect(rows).toContainEqual(["payments.record", "documents.{issued}", "documents.{issued}"]);
    expect(rows).toContainEqual([
      "addressBooks.refresh",
      "contacts.{contact}",
      "contacts.{contact}",
    ]);
  });

  test("read-kind endpoints, including POST previews, never confirm", () => {
    const reads = Arr.filter(confirmations(), ([key]) => {
      const [group = "", endpoint = ""] = Str.split(key, ".");
      return policyFor({ group, endpoint })?.kind === "read";
    });
    expect(Arr.filter(reads, ([, , declared]) => declared !== null)).toEqual([]);
    // Previews return DocumentView and must stay outside the confirmed store (ADR-0014).
    expect(Arr.map(reads, ([key]) => key)).toEqual(
      expect.arrayContaining([
        "documents.preview",
        "documents.previewCorrection",
        "documents.previewFinalInvoice",
      ]),
    );
    type ReadOp = Extract<OnlineOperation, { readonly kind: "read" }>;
    expectTypeOf<ReadOp["confirms"]>().toEqualTypeOf<undefined>();
    expectTypeOf<typeof LOCAL_POLICY.documents.issueDraft.confirms>().not.toExtend<
      ReadOp["confirms"]
    >();
    expectTypeOf<typeof LOCAL_POLICY.documents.preview>().not.toHaveProperty("confirms");
    expectTypeOf<typeof LOCAL_POLICY.documents.previewCorrection>().not.toHaveProperty("confirms");
    expectTypeOf<typeof LOCAL_POLICY.documents.previewFinalInvoice>().not.toHaveProperty(
      "confirms",
    );
  });

  test("the reply walk inspects sibling fields that reuse one schema", () => {
    const record = COLLECTION_SCHEMAS.documents.record.ast;
    if (!SchemaAST.isObjects(record)) throw new Error("documents view is not an object");
    const pair = new SchemaAST.Objects(
      [
        new SchemaAST.PropertySignature("first", record),
        new SchemaAST.PropertySignature("second", record),
      ],
      [],
    );
    expect(viewsLabel(findViews(pair, null, new Set()))).toBe("documents.{first,second}");
  });

  test("confirmations and intent surfaces are reviewed", () => {
    expect(
      Arr.join(
        Arr.map(
          Arr.filter(confirmations(), ([, found, declared]) => found !== null || declared !== null),
          ([key, found, declared]) =>
            `${key} | reply ${found ?? "-"} | confirms ${declared ?? "-"}`,
        ),
        "\n",
      ),
    ).toMatchSnapshot();
    expect(Rec.map(INTENT_SPECS, (spec) => spec.surface)).toMatchSnapshot();
  });
});
