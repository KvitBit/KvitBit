/** Import sessions on real SQL (PGlite): source files, a member, and a worker driven step by step. */
import type { ImportFileInput } from "@kvitbit/adapters/importers";
import type { ImportSessionView } from "@kvitbit/api-contract";
import { StartedImportSessions } from "@kvitbit/core/testing";
import { Caller, type MemberCaller, UserId, Workspaces } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import { type StepResult, stepSession } from "../../../src/imports/sessions/run";
import { importSessionService } from "../../../src/imports/sessions/service";
import { runSqlCore, type SqlTestCoreServices } from "../../persistence/conformance/sqlCore";

const person = (n: number, name: string) => ({
  userId: UserId.make(`01950000-0000-7000-8000-00000000001${n}`),
  name,
  email: `${name}@example.test`,
});
export const OWNER = person(1, "owner");
const MATE = person(2, "mate");
const STRANGER = person(3, "stranger");

const tag = (name: string, value: string | undefined) =>
  value === undefined ? "" : `<${name}>${value}</${name}>`;

export const subject = ({
  id,
  name,
  ico,
}: {
  readonly id: string;
  readonly name: string;
  readonly ico?: string;
}) =>
  `<subject><id>${id}</id><name>${name}</name><country>CZ</country>${tag("registration_no", ico)}</subject>`;

export interface PaymentSource {
  readonly id: string;
  readonly on: string;
  readonly amount: string;
}
export interface InvoiceSource {
  readonly id: string;
  readonly number: string;
  readonly subject?: string;
  readonly issuedOn?: string;
  readonly dueOn?: string;
  readonly price?: string;
  readonly type?: string;
  readonly currency?: string;
  readonly payments?: ReadonlyArray<PaymentSource>;
}
const payments = (rows: ReadonlyArray<PaymentSource> = []) =>
  `<payments>${Arr.join("")(
    Arr.map(
      rows,
      ({ id, on, amount }) =>
        `<payment><id>${id}</id><paid_on>${on}</paid_on><amount>${amount}</amount></payment>`,
    ),
  )}</payments>`;

/** `price` is without VAT: 1000 makes a total of 1210. */
const invoice = (source: InvoiceSource) => `<invoice><id>${source.id}</id>
<document_type>${source.type ?? "invoice"}</document_type><number>${source.number}</number>
<subject_id>${source.subject ?? "1"}</subject_id><issued_on>${source.issuedOn ?? "2025-05-10"}</issued_on>
<due_on>${source.dueOn ?? "2025-05-24"}</due_on><currency>${source.currency ?? "CZK"}</currency>
<lines><line><name>Work</name><quantity>1</quantity><unit_price>${source.price ?? "1000"}</unit_price><vat_rate>21</vat_rate></line></lines>
${payments(source.payments)}</invoice>`;

export const expense = (source: {
  readonly id: string;
  readonly number: string;
  readonly payments?: ReadonlyArray<PaymentSource>;
}) => `<expense><id>${source.id}</id><original_number>${source.number}</original_number>
<subject_id>1</subject_id><issued_on>2025-05-05</issued_on><currency>CZK</currency><total>1210</total>
${payments(source.payments)}</expense>`;

const file = (root: string, rows: ReadonlyArray<string>): ImportFileInput => ({
  name: `${root}.xml`,
  content: `<?xml version="1.0" encoding="UTF-8"?>\n<${root}>${Arr.join("\n")(rows)}</${root}>`,
});
export const subjects = (...rows: ReadonlyArray<string>) => file("subjects", rows);
export const invoices = (...rows: ReadonlyArray<InvoiceSource>) =>
  file("invoices", Arr.map(rows, invoice));
export const expenses = (...rows: ReadonlyArray<string>) => file("expenses", rows);

/** The customer most invoices use. */
export const ACME = subjects(subject({ id: "1", name: "Acme s.r.o.", ico: "25596641" }));

type Files = readonly [ImportFileInput, ...Array<ImportFileInput>];

/** Runs one step of the newest wake. `seen` is the lease of the last `Wait`. */
export const step = Effect.fn("test.step")(function* (seen: string | null = null) {
  const sql = yield* SqlClient.SqlClient;
  const wakes = yield* Effect.flatMap(StartedImportSessions, Ref.get);
  const wake = wakes[wakes.length - 1];
  if (wake === undefined) return yield* Effect.die("no session was started");
  return yield* stepSession(sql, wake, seen);
});

/** Steps the newest wake until it has nothing left to do. */
export const drain = Effect.fn("test.drain")(function* () {
  let result: StepResult = yield* step();
  for (let round = 0; result._tag === "Again" && round < 50; round += 1) result = yield* step();
  return result;
});

export const world = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sessions = yield* importSessionService;
  const workspaces = yield* Workspaces;
  const accountOf = (user: typeof OWNER) =>
    Caller.account({ ...user, channel: "web", locale: "cs" });
  const caller = yield* workspaces.create(accountOf(OWNER), {
    name: "Test",
    taxRegime: "vat_payer",
  });
  const start = (files: Files, requestKey: string = SecureRandom.uuidV7Unsafe()) =>
    sessions.start(caller, { requestKey, provider: "fakturoid", files });
  const view = (id: string) => sessions.view(caller, id);
  return {
    sql,
    sessions,
    caller,
    start,
    view,
    /** Starts a session and runs its worker to the end. */
    imported: Effect.fnUntraced(function* (...files: Files) {
      const { id } = yield* start(files);
      yield* drain();
      return yield* view(id);
    }),
    /** Applies decisions at the current revision and runs the worker again. */
    resolve: Effect.fnUntraced(function* (
      id: string,
      resolutions: Parameters<typeof sessions.resolve>[2]["resolutions"],
    ) {
      const { revision } = yield* view(id);
      yield* sessions.resolve(caller, id, { revision, resolutions });
      yield* drain();
      return yield* view(id);
    }),
    /** Another member of the same workspace, and a member of another one. */
    mate: Effect.gen(function* () {
      yield* sql`insert into memberships (workspace_id,user_id,role)
 values (${caller.workspaceId},${MATE.userId},'admin')`;
      return yield* workspaces.enter(accountOf(MATE), caller.workspaceId, {
        scopes: "all",
        channel: "web",
      });
    }),
    stranger: workspaces.create(accountOf(STRANGER), { name: "Other", taxRegime: "vat_payer" }),
    setRole: (role: "admin" | "member" | "accountant") =>
      sql`update memberships set role=${role} where user_id=${OWNER.userId}`,
    /** The number of rows in a table. */
    count: (table: string) =>
      Effect.map(
        sql<{ readonly n: number }>`select count(*)::int as n from ${sql(table)}`,
        ([row]) => row?.n ?? 0,
      ),
    /** The current run's lease ends without an acknowledgement. */
    lapse: sql`update import_attempts set lease=now()-interval '1 second' where state='running'`,
    age: (id: string, days: number) =>
      sql`update import_sessions set active_at=active_at-${`${days} days`}::interval,
 closed_at=closed_at-${`${days} days`}::interval where id=${id}`,
  };
});

export const runSessions = <A, E>(effect: Effect.Effect<A, E, SqlTestCoreServices>): Promise<A> =>
  runSqlCore({ effect, options: { users: [OWNER, MATE, STRANGER] } }).then((exit) => {
    if (Exit.isFailure(exit)) throw exit.cause;
    return exit.value;
  });

type View = ImportSessionView;

export const issueTags = (view: View) => Arr.map(view.open, ({ _tag }) => _tag);

type Issue = View["open"][number];

/** The first issue of one kind, or a failed test. */
export const issue = <Tag extends Issue["_tag"]>({
  view,
  tag: name,
}: {
  readonly view: View;
  readonly tag: Tag;
}): Extract<Issue, { readonly _tag: Tag }> => {
  const isNamed = (found: Issue): found is Extract<Issue, { readonly _tag: Tag }> =>
    found._tag === name;
  return Option.getOrThrowWith(
    Arr.findFirst(view.open, isNamed),
    () => new Error(`No ${name} among ${Arr.join(", ")(issueTags(view))}`),
  );
};

export type Member = MemberCaller;
