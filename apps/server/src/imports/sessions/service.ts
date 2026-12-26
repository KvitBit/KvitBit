/**
 * The import session operations behind the endpoints (ADR 0019). Every one is limited to the member
 * who started the session, and answers the same for a missing session and somebody else's.
 */
import {
  type ImportFileInput,
  type ImportInclude,
  type ImportProviderId,
  type PlanItem,
  planImport,
  readSourceFile,
  replacementProblem,
} from "@kvitbit/adapters/importers";
import type { ImportReplacePreview, ImportResolution } from "@kvitbit/api-contract";
import { can, ImportSessionJobs } from "@kvitbit/core";
import {
  type Caller,
  Conflict,
  type Contacts,
  type Documents,
  type Expenses,
  Forbidden,
  type MemberCaller,
  type Payments,
} from "@kvitbit/domain/contract";
import { RequestOutcome, type SecretBox } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { encodeJson } from "../../persistence/codec";
import { digest } from "../commit";
import { type ItemPatch, type ItemRow, isClosed, isSettled, type SessionRow } from "./model";
import { checkAll, type Deciding, judgeAll } from "./resolve";
import { hasGrants } from "./run";
import { planOf, sealFile } from "./sources";
import { denied, makeSessionStore, newUuid, orUnavailable, type SessionStore } from "./store";
import { labelOf, loadState, summaryOf, viewOf } from "./view";

export interface StartInput {
  readonly requestKey: string;
  readonly provider: ImportProviderId;
  readonly files: ReadonlyArray<ImportFileInput>;
  readonly include?: ImportInclude | undefined;
}

export interface ResolveInput {
  readonly revision: number;
  readonly resolutions: ReadonlyArray<ImportResolution>;
}

export interface FileInput {
  readonly fileId: string;
  readonly revision: number;
  readonly file: ImportFileInput;
}

const ALL: ImportInclude = { contacts: true, documents: true, payments: true, expenses: true };

/** Match decisions are the member's own, so API keys and agents get no access. */
export const requireSessionMember = Effect.fn("ImportSessions.member")(function* (caller: Caller) {
  return caller._tag === "Member" && caller.client === null && caller.scopes === "all"
    ? caller
    : yield* denied();
});

const requireGrants = Effect.fn("ImportSessions.requireGrants")(function* (
  caller: MemberCaller,
  grants: ReturnType<typeof planImport>["requires"],
) {
  const missing = Arr.findFirst(grants, (action) => !can(caller, action));
  if (Option.isSome(missing)) return yield* Forbidden.make({ action: missing.value });
});

const requireRevision = Effect.fn("ImportSessions.requireRevision")(function* (
  session: SessionRow,
  revision: number,
) {
  if (session.revision !== revision)
    return yield* Conflict.make({
      reason: "revision_changed",
      currentRevision: session.revision,
    });
});

const closedConflict = () => Conflict.make({ reason: "illegal_transition" });

/** A decision needs an open session and the permissions its import needs (rule I6). */
const requireOpen = Effect.fn("ImportSessions.requireOpen")(function* (
  session: SessionRow,
  caller: MemberCaller,
) {
  if (isClosed(session.state) || session.state === "abandoning") return yield* closedConflict();
  yield* requireGrants(caller, session.grants);
});

const isWorking = ({ state }: SessionRow): boolean =>
  state === "running" || state === "checking" || state === "abandoning";

/** A working session keeps its worker, unless it has been silent for a while. */
const needsWake = (session: SessionRow): boolean => !isWorking(session) || session.quiet;

const RELEASED: ItemPatch = { outcome: "pending", issue: null, edits: null, decision: null };

const isUnsettled = ({ outcome }: ItemRow): boolean => outcome === "pending" || outcome === "held";

/** The plan with one file exchanged. Corrections made for its old rows no longer apply. */
const replaced = (
  state: Deciding,
  { fileId, file }: { readonly fileId: string; readonly file: ImportFileInput },
) => {
  const files = Arr.map(state.files, (known) =>
    known.id === fileId ? { ...known, name: file.name, content: file.content } : known,
  );
  const items = new Map(
    Arr.map(Arr.fromIterable(state.items.values()), (item) => [
      item.key,
      item.fileId === fileId && isUnsettled(item) ? { ...item, ...RELEASED } : item,
    ]),
  );
  return { items, plan: planOf({ session: state.session, files, items }) };
};

/** Open items a new file can change: its own rows, and any that wait for a row it may now hold. */
const reopenedBy = (state: Deciding, fileId: string): ReadonlyArray<string> =>
  Arr.flatMap(Arr.fromIterable(state.items.values()), (item) => {
    const isWaiting =
      item.issue === null ||
      (item.issue._tag === "Unsupported" && item.issue.reason === "document.missing_contact");
    return isUnsettled(item) && (item.fileId === fileId || isWaiting) ? [item.key] : [];
  });

interface ServiceContext {
  readonly sql: SqlClient.SqlClient;
  readonly store: SessionStore;
  readonly jobs: ImportSessionJobs["Service"];
}

const wakeWorker = ({ jobs }: ServiceContext, session: SessionRow) =>
  jobs.start({ workspaceId: session.workspaceId, sessionId: session.id, wake: session.wake });

type Change = "pause" | "resume" | "rewake";

/** What a read has to change first, with the member's permissions as they are now. */
const changeOnRead = (session: SessionRow, isAllowed: boolean): Change | null => {
  if (session.state === "review" && !isAllowed) return "pause";
  if (session.state === "paused" && isAllowed) return "resume";
  return isWorking(session) && session.quiet ? "rewake" : null;
};

const applyChange = Effect.fn("ImportSessions.applyChange")(function* (
  { store }: ServiceContext,
  caller: MemberCaller,
  seen: SessionRow,
  change: Change,
) {
  const current = yield* store.own(caller, seen.id, "lock");
  if (current.revision !== seen.revision || current.state !== seen.state) return current;
  if (change === "pause") {
    yield* store.setState(seen.id, "paused");
    return yield* store.own(caller, seen.id);
  }
  const state = change === "resume" ? "running" : current.state;
  return yield* store.advance(seen.id, { state, wake: true, revise: false });
});

/**
 * A read brings the session up to date first: it expires an old one, pauses or resumes with the
 * member's permissions, and replaces a worker that went silent.
 */
const refresh = Effect.fn("ImportSessions.refresh")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  id: string,
) {
  yield* ctx.store.expire(caller);
  const seen = yield* ctx.store.own(caller, id);
  const change = changeOnRead(seen, hasGrants({ caller, session: seen }));
  if (change === null) return seen;
  const session = yield* ctx.sql
    .withTransaction(applyChange(ctx, caller, seen, change))
    .pipe(orUnavailable);
  if (session.wake !== seen.wake) yield* wakeWorker(ctx, session);
  return session;
});

const view = Effect.fn("ImportSessions.show")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  id: string,
) {
  const session = yield* refresh(ctx, caller, id);
  return yield* viewOf(ctx.store, session, caller);
});

/** Null when the member has already started a session with this request key. */
const create = Effect.fn("ImportSessions.create")(function* (
  { sql, store }: ServiceContext,
  caller: MemberCaller,
  input: StartInput,
  inputDigest: string,
) {
  const id = newUuid();
  const owner = { id, workspaceId: caller.workspaceId };
  const include = input.include ?? ALL;
  const files = Arr.map(input.files, (file) => ({ ...file, id: newUuid() }));
  const plan = planImport({ files, include });
  yield* requireGrants(caller, plan.requires);
  const sealed = yield* Effect.forEach(files, (file) => sealFile(owner, file.id, file), {
    concurrency: 1,
  });
  const session = {
    caller,
    requestKey: input.requestKey,
    inputDigest,
    provider: input.provider,
    include,
    grants: plan.requires,
  };
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        if (!(yield* store.insert(session, id))) return null;
        for (const [position, file] of sealed.entries())
          yield* store.putFile(owner, file, position);
        yield* store.upsert(owner, plan.items);
        return yield* store.own(caller, id);
      }),
    )
    .pipe(orUnavailable);
});

/** A repeated start answers like every other replayed request, and is not counted again. */
const markReplayed = Effect.serviceOption(RequestOutcome).pipe(
  Effect.flatMap(
    Option.match({ onNone: () => Effect.void, onSome: (outcome) => outcome.markReplayed }),
  ),
);

const startSession = Effect.fn("ImportSessions.start")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  input: StartInput,
) {
  const { store } = ctx;
  const inputDigest = digest(encodeJson([input.provider, input.files, input.include ?? ALL]));
  const known = yield* store.byRequestKey(caller, input.requestKey);
  const created = known === null ? yield* create(ctx, caller, input, inputDigest) : null;
  if (created !== null) {
    yield* wakeWorker(ctx, created);
    return yield* viewOf(store, created, caller);
  }
  const existing = known ?? (yield* store.byRequestKey(caller, input.requestKey));
  if (existing === null) return yield* denied();
  if (existing.inputDigest !== inputDigest)
    return yield* Conflict.make({ reason: "idempotency_mismatch" });
  yield* markReplayed;
  return yield* view(ctx, caller, existing.id);
});

const list = Effect.fn("ImportSessions.list")(function* (
  { store }: ServiceContext,
  caller: MemberCaller,
) {
  yield* store.expire(caller);
  const sessions = yield* store.listed(caller);
  const counts = yield* store.summaries(Arr.map(sessions, ({ id }) => id));
  return Arr.flatMap(sessions, (session) => {
    const own = counts.get(session.id);
    return own === undefined ? [] : [summaryOf({ session, counts: own })];
  });
});

/** Reads what a decision is judged on, outside the transaction that saves it. */
const load = Effect.fn("ImportSessions.loadOpen")(function* (
  { store }: ServiceContext,
  caller: MemberCaller,
  session: SessionRow,
) {
  yield* requireOpen(session, caller);
  const { state, files, sources } = yield* loadState(store, session, caller);
  const deciding: Deciding = { ...state, files: sources };
  return { deciding, files };
});

/** Locks the session as the member saw it, applies `write`, and starts the worker. */
const commit = Effect.fn("ImportSessions.commit")(function* <E, R>(
  ctx: ServiceContext,
  caller: MemberCaller,
  seen: Pick<SessionRow, "id" | "revision">,
  write: Effect.Effect<void, E, R>,
) {
  const { sql, store } = ctx;
  const { next, wake } = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const session = yield* store.own(caller, seen.id, "lock");
        yield* requireOpen(session, caller);
        yield* requireRevision(session, seen.revision);
        yield* write;
        const isWakeNeeded = needsWake(session);
        const advance = { state: "running", wake: isWakeNeeded, revise: true } as const;
        return { next: yield* store.advance(seen.id, advance), wake: isWakeNeeded };
      }),
    )
    .pipe(orUnavailable);
  if (wake) yield* wakeWorker(ctx, next);
  return yield* viewOf(store, next, caller);
});

const check = Effect.fn("ImportSessions.check")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  id: string,
  resolutions: ReadonlyArray<ImportResolution>,
) {
  const session = yield* ctx.store.own(caller, id);
  const { deciding } = yield* load(ctx, caller, session);
  return { results: yield* checkAll(deciding, resolutions) };
});

const resolve = Effect.fn("ImportSessions.resolve")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  id: string,
  input: ResolveInput,
) {
  const session = yield* refresh(ctx, caller, id);
  yield* requireRevision(session, input.revision);
  const { deciding } = yield* load(ctx, caller, session);
  const changes = yield* judgeAll(deciding, input.resolutions).pipe(
    Effect.catchTag("Rejected", ({ error }) => Effect.fail(error)),
  );
  return yield* commit(
    ctx,
    caller,
    session,
    Effect.forEach(changes, ([key, patch]) => ctx.store.patch(id, key, patch), {
      concurrency: 1,
      discard: true,
    }),
  );
});

const loadFile = Effect.fn("ImportSessions.file")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  session: SessionRow,
  input: FileInput,
) {
  yield* requireRevision(session, input.revision);
  const { deciding, files } = yield* load(ctx, caller, session);
  const previous = Option.getOrNull(Arr.findFirst(files, (row) => row.id === input.fileId));
  if (previous === null) return yield* denied();
  const read = readSourceFile(input.file);
  const problem = replacementProblem({ previous, next: read });
  return { deciding, read, problem };
});

type Fate = "ready" | "alreadyImported" | "onHold" | "skipped";

/** What the worker will do with each row of a replacement; dependents follow their parent. */
const makeFate = (plan: ReadonlyArray<PlanItem>, items: ReadonlyMap<string, ItemRow>) => {
  const rows = new Map(Arr.map(plan, (item) => [item.key, item] as const));
  const fateOf = (item: PlanItem): Fate => {
    const current = items.get(item.key);
    if (current !== undefined && isSettled(current.outcome))
      return current.outcome === "skipped" ? "skipped" : "alreadyImported";
    const parent = item.parent === null ? undefined : rows.get(item.parent);
    const above = parent === undefined ? "ready" : fateOf(parent);
    if (above === "skipped") return "skipped";
    const isHeld = current?.outcome === "held" && current.issue !== null;
    return above === "onHold" || item.problem !== null || isHeld ? "onHold" : "ready";
  };
  return fateOf;
};

const previewFile = Effect.fn("ImportSessions.previewFile")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  id: string,
  input: FileInput,
) {
  const session = yield* ctx.store.own(caller, id);
  const { deciding, read, problem } = yield* loadFile(ctx, caller, session, input);
  if (problem !== null)
    return {
      problem: { reason: problem, contents: read.contents },
      ready: [],
      alreadyImported: [],
      onHold: [],
      skipped: [],
    } satisfies typeof ImportReplacePreview.Type;
  const { plan, items } = replaced(deciding, input);
  const own = Arr.filter(plan.items, ({ fileId }) => fileId === input.fileId);
  const fateOf = makeFate(plan.items, items);
  const labels = (fate: Fate) =>
    Arr.map(
      Arr.filter(own, (item) => fateOf(item) === fate),
      labelOf,
    );
  return {
    problem: null,
    ready: labels("ready"),
    alreadyImported: labels("alreadyImported"),
    onHold: labels("onHold"),
    skipped: labels("skipped"),
  } satisfies typeof ImportReplacePreview.Type;
});

const replaceFile = Effect.fn("ImportSessions.replaceFile")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  id: string,
  input: FileInput,
) {
  const { store } = ctx;
  const session = yield* refresh(ctx, caller, id);
  const { deciding, problem } = yield* loadFile(ctx, caller, session, input);
  if (problem !== null) return yield* closedConflict();
  const { plan } = replaced(deciding, input);
  yield* requireGrants(caller, plan.requires);
  const sealed = yield* sealFile(session, input.fileId, input.file);
  const write = Effect.gen(function* () {
    yield* store.putFile(session, sealed, 0);
    yield* store.upsert(session, plan.items);
    yield* store.dropMissing(id, plan.items);
    // What the new file fixed must not stay on hold, nor keep a correction made for the old one.
    yield* Effect.forEach(
      reopenedBy(deciding, input.fileId),
      (key) => store.patch(id, key, RELEASED),
      { concurrency: 1, discard: true },
    );
  });
  return yield* commit(ctx, caller, session, write);
});

const closeOrDrain = Effect.fn("ImportSessions.closeOrDrain")(function* (
  { store }: ServiceContext,
  caller: MemberCaller,
  id: string,
  revision: number,
) {
  const current = yield* store.own(caller, id, "lock");
  if (current.state === "abandoned" || current.state === "abandoning") return current;
  if (isClosed(current.state)) return yield* closedConflict();
  yield* requireRevision(current, revision);
  const items = yield* store.items(id);
  // A save in progress is settled first, so its outcome is known (rule I8).
  if (Arr.some(Arr.fromIterable(items.values()), ({ outcome }) => outcome === "saving"))
    return yield* store.advance(id, { state: "abandoning", wake: true, revise: true });
  yield* store.close([id], "abandoned");
  return yield* store.own(caller, id);
});

const abandon = Effect.fn("ImportSessions.abandon")(function* (
  ctx: ServiceContext,
  caller: MemberCaller,
  id: string,
  revision: number,
) {
  yield* ctx.store.expire(caller);
  const session = yield* ctx.sql
    .withTransaction(closeOrDrain(ctx, caller, id, revision))
    .pipe(orUnavailable);
  if (session.state === "abandoning") yield* wakeWorker(ctx, session);
  return yield* viewOf(ctx.store, session, caller);
});

const acknowledge = Effect.fn("ImportSessions.acknowledgeClosed")(function* (
  { store }: ServiceContext,
  caller: MemberCaller,
  id: string,
) {
  const session = yield* store.own(caller, id);
  if (!isClosed(session.state)) return yield* closedConflict();
  yield* store.acknowledge(id);
});

type Services = Contacts | Documents | Expenses | Payments | SecretBox;

/** The operations with the services they read through, which HTTP handlers do not provide. */
export const importSessionService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ctx: ServiceContext = { sql, store: makeSessionStore(sql), jobs: yield* ImportSessionJobs };
  const context = yield* Effect.context<Services>();
  const run = Effect.provide(context);
  return {
    start: Effect.fn("imports.startSession")((caller: MemberCaller, input: StartInput) =>
      startSession(ctx, caller, input).pipe(run),
    ),
    list: (caller: MemberCaller) => list(ctx, caller),
    view: Effect.fn("imports.getSession")((caller: MemberCaller, id: string) =>
      view(ctx, caller, id).pipe(run),
    ),
    check: Effect.fn("imports.checkSession")(
      (caller: MemberCaller, id: string, resolutions: ReadonlyArray<ImportResolution>) =>
        check(ctx, caller, id, resolutions).pipe(run),
    ),
    resolve: Effect.fn("imports.resolveSession")(
      (caller: MemberCaller, id: string, input: ResolveInput) =>
        resolve(ctx, caller, id, input).pipe(run),
    ),
    previewFile: Effect.fn("imports.previewSessionFile")(
      (caller: MemberCaller, id: string, input: FileInput) =>
        previewFile(ctx, caller, id, input).pipe(run),
    ),
    replaceFile: Effect.fn("imports.replaceSessionFile")(
      (caller: MemberCaller, id: string, input: FileInput) =>
        replaceFile(ctx, caller, id, input).pipe(run),
    ),
    abandon: Effect.fn("imports.abandonSession")(
      (caller: MemberCaller, id: string, revision: number) =>
        abandon(ctx, caller, id, revision).pipe(run),
    ),
    acknowledge: (caller: MemberCaller, id: string) => acknowledge(ctx, caller, id),
  };
});
