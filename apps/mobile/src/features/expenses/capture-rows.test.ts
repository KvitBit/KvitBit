import { describe, expect, test } from "bun:test";
import { ExpenseId, ExpenseInput, Invalid, WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as MutableRef from "effect/MutableRef";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { CaptureRows, CaptureStorage } from "../../platform/capture/capture-storage-port";
import { done, failed, fileUriRef, type SavedFileRef } from "../../platform/transfer/http";
import {
  type CaptureJob,
  type CaptureScope,
  encodeCaptureJournal,
  encodeCaptureRow,
} from "./capture-journal";
import {
  type CaptureAccess,
  type CaptureFields,
  type CaptureNetwork,
  makeCaptureQueue,
} from "./capture-queue";
import { readReceipt } from "./receipt-file";

const workspace = Schema.decodeEffect(WorkspaceSummary)({
  id: "01937c7a-0000-7000-8000-000000000001",
  slug: "acme",
  role: "member",
  closed: false,
  name: "Acme",
  memberCount: 1,
  taxRegime: "vat_payer",
}).pipe(Effect.runSync);
const scope: CaptureScope = {
  principalId: "member",
  workspaceId: workspace.id,
  workspaceSlug: workspace.slug,
};
const access: CaptureAccess = { scope, canWrite: () => true };
const fields: CaptureFields = { supplierName: "Acme", currency: "CZK", total: "45", note: "" };
const expenseId = ExpenseId.make("01937c7a-0000-7000-8000-000000000002");
const content = {
  a: Uint8Array.of(37, 80, 68, 70, 1),
  b: Uint8Array.of(37, 80, 68, 70, 2),
  c: Uint8Array.of(37, 80, 68, 70, 3),
};
type Kind = keyof typeof content;
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const noProgress = () => undefined;
const rejectedFile = Invalid.make({
  issues: [{ path: ["attachment"], code: "attachment.type_rejected" }],
});
const encodeRow = (job: CaptureJob) => Effect.runSync(encodeCaptureRow(job));
const encodeInput = (input: ExpenseInput) =>
  Schema.encodeEffect(Schema.fromJsonString(ExpenseInput))(input).pipe(Effect.runSync);
const ownerOf = (owner: CaptureScope) =>
  Effect.runSync(encodeCaptureJournal([owner.principalId, owner.workspaceId]));
const sorted = (values: Iterable<string>) => Arr.sort([...values], Order.String);
const refKey = (ref: SavedFileRef) => (ref._tag === "FileUri" ? ref.uri : ref._tag);
const run = <A>(work: () => A): Promise<A> => Effect.sync(work).pipe(Effect.runPromise);

class Crash extends Schema.TaggedError<Crash, { readonly brand: unique symbol }>()("Crash", {
  label: Schema.String,
}) {}
const isCrash = Schema.is(Schema.instanceOf(Crash));

/** Fires around each durable or remote effect; throwing a Crash simulates process death there. */
interface Hooks {
  readonly at: (label: string) => void;
}
const quiet: Hooks = { at: () => undefined };

interface StoredRow {
  readonly seq: number;
  readonly owner: string;
  readonly body: string;
  readonly job: CaptureJob;
}

/** In-memory rows honoring the port contract: one transaction with per-row compare-and-set. */
function memoryRows(hooks: Hooks) {
  const table = new Map<string, StoredRow>();
  const writes: string[][] = [];
  let seq = 0;
  const requireBody = (key: string, body: string | undefined) => {
    if (table.get(key)?.body !== body) throw new Error(`Row ${key} changed`);
  };
  const plan = (owner: string, previous: readonly CaptureJob[], next: readonly CaptureJob[]) => {
    const before = new Map(Arr.map(previous, (job) => [job.key, encodeRow(job)] as const));
    const after = new Map(Arr.map(next, (job) => [job.key, job] as const));
    const touched: string[] = [];
    for (const [key, body] of before) {
      const job = after.get(key);
      if (job !== undefined && encodeRow(job) === body) continue;
      requireBody(key, body);
      touched.push(key);
    }
    for (const [key, job] of after) {
      if (ownerOf(job.scope) !== owner) throw new Error("Foreign row write");
      if (before.has(key)) continue;
      requireBody(key, undefined);
      touched.push(key);
    }
    return { touched, after };
  };
  const apply = (key: string, job: CaptureJob | undefined) => {
    if (job === undefined) {
      table.delete(key);
      return;
    }
    const prior = table.get(key)?.seq;
    table.set(key, { seq: prior ?? ++seq, owner: ownerOf(job.scope), body: encodeRow(job), job });
  };
  const rows: CaptureRows = {
    list: (owner) =>
      run(() => {
        const ownerKey = ownerOf(owner);
        const owned = Arr.filter([...table.values()], (row) => row.owner === ownerKey);
        return Arr.map(
          Arr.sort(
            owned,
            Order.mapInput(Order.Number, (row: StoredRow) => row.seq),
          ),
          (row) => row.job,
        );
      }),
    change: (owner, previous, next) =>
      run(() => {
        hooks.at("before row change");
        const { touched, after } = plan(ownerOf(owner), previous, next);
        for (const key of touched) apply(key, after.get(key));
        writes.push(touched);
        hooks.at("after row change");
      }),
  };
  return { rows, table, writes };
}

interface Server {
  readonly expenses: Map<string, string>;
  readonly attachments: Map<string, string>;
  readonly uploadsSent: string[];
}

function makeServer(hooks: Hooks, files: Map<string, Uint8Array<ArrayBuffer>>) {
  const server: Server = { expenses: new Map(), attachments: new Map(), uploadsSent: [] };
  const upload = (key: string, bytes: Uint8Array, rejected: Kind | undefined) => {
    server.uploadsSent.push(key);
    if (rejected !== undefined && hash(bytes) === hash(content[rejected])) {
      return failed(rejectedFile);
    }
    const prior = server.attachments.get(key);
    if (prior !== undefined && prior !== hash(bytes)) throw new Error("Key reused for new bytes");
    server.attachments.set(key, hash(bytes));
    return done(null);
  };
  const network = (rejected?: Kind): CaptureNetwork => ({
    record: (_scope, key, input) =>
      run(() => {
        hooks.at("before create request");
        if (!server.expenses.has(key)) server.expenses.set(key, encodeInput(input));
        hooks.at("after create request");
        return done(expenseId);
      }),
    upload: ({ headers, file }) =>
      run(() => {
        hooks.at("before upload request");
        const bytes = files.get(refKey(file.ref));
        if (bytes === undefined) throw new Error("Uploaded a missing file");
        const result = upload(headers?.["idempotency-key"] ?? "", bytes, rejected);
        hooks.at("after upload request");
        return result;
      }),
  });
  return { server, network };
}

function makeWorld(hooks: Hooks = quiet) {
  const store = memoryRows(hooks);
  const journal = new Map<string, string>();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const legacyJobWrites: string[] = [];
  let nextKey = 0;
  const referenced = () =>
    new Set(
      Arr.flatMap([...store.table.values()], (row) =>
        Arr.map(row.job.files, (f) => refKey(f.file.ref)),
      ),
    );
  const storage: CaptureStorage = {
    load: (slot) => run(() => journal.get(slot) ?? null),
    save: (slot, value, previous) =>
      run(() => {
        if (!Str.startsWith('["rejected"')(slot)) legacyJobWrites.push(slot);
        hooks.at("before rejection persist");
        if ((journal.get(slot) ?? "[]") !== previous) throw new Error("Stale rejection list");
        journal.set(slot, value);
        hooks.at("after rejection persist");
      }),
    lock: (_slot, work) => work(),
    rows: store.rows,
  };
  const start = () =>
    makeCaptureQueue({
      storage,
      key: () => run(() => `01937c7a-0000-7000-8000-${Str.padStart(12, "0")(String(++nextKey))}`),
      read: (file) =>
        readReceipt(file, (ref) =>
          run(() => {
            const bytes = files.get(refKey(ref));
            if (bytes === undefined) return null;
            return bytes.slice();
          }),
        ),
      saveBytes: (key, _name, bytes) =>
        run(() => {
          files.set(`staged:${key}`, bytes.slice());
          return fileUriRef(`staged:${key}`);
        }),
      removeBytes: (ref) =>
        run(() => {
          // The adapter collects orphans, so the queue must never delete a file a row still names.
          const key = refKey(ref);
          if (referenced().has(key)) throw new Error(`Deleted referenced file ${key}`);
          hooks.at("before file cleanup");
          files.delete(key);
          hooks.at("after file cleanup");
        }),
    });
  const stage = async (kinds: readonly Kind[]) => {
    const sources = Arr.map(kinds, (kind, index) => {
      files.set(`source:${index}`, content[kind].slice());
      const name = `receipt-${index}.pdf`;
      return { ref: fileUriRef(`source:${index}`), name, contentType: "application/pdf", size: 5 };
    });
    const { job } = await start().stage(access, null, sources);
    if (job === undefined) throw new Error("Nothing staged");
    return job;
  };
  /** The adapter's crash recovery: delete staged files no row references. */
  const collect = () => {
    const kept = referenced();
    for (const ref of [...files.keys()]) {
      if (Str.startsWith("staged:")(ref) && !kept.has(ref)) files.delete(ref);
    }
  };
  const staged = () => Arr.filter([...files.keys()], Str.startsWith("staged:"));
  const remote = makeServer(hooks, files);
  return {
    ...store,
    ...remote,
    storage,
    files,
    legacyJobWrites,
    start,
    stage,
    collect,
    staged,
    referenced,
  };
}

const distinctHashes = (kinds: readonly Kind[]) =>
  sorted(new Set(Arr.map(kinds, (kind) => hash(content[kind]))));

function crashHooks(cut: number | undefined) {
  const seen: string[] = [];
  const armed = MutableRef.make(false);
  const crashed = MutableRef.make(false);
  const hooks: Hooks = {
    at: (label) => {
      if (!MutableRef.get(armed)) return;
      if (MutableRef.get(crashed)) throw Crash.make({ label: "dead process" });
      seen.push(label);
      if (seen.length !== cut) return;
      MutableRef.set(crashed, true);
      throw Crash.make({ label });
    },
  };
  return { seen, armed, crashed, hooks };
}

/** Submits, dies at checkpoint `cut`, then recovers the way a restarted app does. */
async function crashAndRecover(kinds: readonly Kind[], cut: number | undefined, rejected?: Kind) {
  const trace = crashHooks(cut);
  const world = makeWorld(trace.hooks);
  const job = await world.stage(kinds);
  MutableRef.set(trace.armed, true);
  const outcome = await world
    .start()
    .submit(access, world.network(rejected), job.key, fields, noProgress)
    .then(
      () => null,
      (cause: unknown) => cause,
    );
  MutableRef.set(trace.armed, false);
  const lostReferences = Arr.filter([...world.referenced()], (ref) => !world.files.has(ref));
  world.collect();
  const restarted = world.start();
  const [pending] = await restarted.load(scope);
  // A crash before the submission was stored leaves a draft the user submits again.
  if (pending !== undefined && pending.submission === undefined) {
    await restarted.submit(access, world.network(rejected), job.key, fields, noProgress);
  }
  await restarted.drain(access, world.network(rejected), { reconnect: true, signedIn: true });
  world.collect();
  const rejections = await world.start().loadRejected(scope, expenseId);
  return {
    world,
    seen: trace.seen,
    crashed: MutableRef.get(trace.crashed),
    // File deletes after a dropped reference are best effort, so that crash does not reject.
    outcomeIsCrashOrNull: outcome === null || isCrash(outcome),
    lostReferences,
    rejectedNames: Arr.map(rejections, (entry) => entry.name),
  };
}

const crashScenarios: readonly (readonly [readonly Kind[], Kind | undefined])[] = [
  [["a", "a", "b"], undefined],
  [["a", "b", "c"], "b"],
];

describe("row-backed capture replay", () => {
  test("restarting at every row, file and request boundary sends each accepted file once logically", () =>
    Effect.forEach(
      crashScenarios,
      Effect.fnUntraced(function* ([kinds, rejected]) {
        const full = yield* Effect.promise(() => crashAndRecover(kinds, undefined, rejected));
        expect(full.seen).toContain("after row change");
        expect(full.seen).toContain("after file cleanup");
        expect(full.seen).toContain("after upload request");
        yield* Effect.forEach(
          full.seen.keys(),
          Effect.fnUntraced(function* (index) {
            const result = yield* Effect.promise(() => crashAndRecover(kinds, index + 1, rejected));
            expect(result.crashed).toBe(true);
            expect(result.outcomeIsCrashOrNull).toBe(true);
            expect(result.lostReferences).toEqual([]);
            expect(result.world.table.size).toBe(0);
            expect(result.world.staged()).toEqual([]);
            expect(result.world.server.expenses.size).toBe(1);
            expect(sorted(result.world.server.attachments.values())).toEqual(
              distinctHashes(Arr.filter(kinds, (kind) => kind !== rejected)),
            );
            expect(result.rejectedNames).toEqual(
              rejected === undefined ? [] : [`receipt-${kinds.indexOf(rejected)}.pdf`],
            );
          }),
          { concurrency: 1, discard: true },
        );
      }),
      { concurrency: 1, discard: true },
    ).pipe(Effect.runPromise));

  test("updates only the changed row and never rewrites the legacy job journal", async () => {
    const world = makeWorld();
    const first = await world.stage(["a"]);
    await world.start().submit(access, world.network(), first.key, fields, noProgress);
    world.files.set("source:x", content.b.slice());
    const source = {
      ref: fileUriRef("source:x"),
      name: "x.pdf",
      contentType: "application/pdf",
      size: 5,
    };
    const second = await world.start().stage(access, null, [source]);
    const secondKey = second.job?.key ?? "";
    world.writes.length = 0;
    await world.start().submit(access, world.network(), secondKey, fields, noProgress);
    expect(world.writes.length).toBeGreaterThan(0);
    expect(Arr.filter(world.writes, (touched) => Arr.join(touched, ",") !== secondKey)).toEqual([]);
    expect(world.legacyJobWrites).toEqual([]);
  });

  test("rejects missing and altered receipt files individually and uploads their siblings", async () => {
    const world = makeWorld();
    const job = await world.stage(["a", "b", "c"]);
    const [missing, altered] = job.files;
    if (missing === undefined || altered === undefined) throw new Error("Missing receipts");
    world.files.delete(refKey(missing.file.ref));
    world.files.set(refKey(altered.file.ref), Uint8Array.of(37, 80, 68, 70, 99));
    await world.start().submit(access, world.network(), job.key, fields, noProgress);
    expect(world.table.size).toBe(0);
    expect([...world.server.attachments.values()]).toEqual([hash(content.c)]);
    const rejected = await world.start().loadRejected(scope, expenseId);
    expect(Arr.map(rejected, (entry) => [entry.name, entry.error._tag])).toEqual([
      ["receipt-0.pdf", "Unexpected"],
      ["receipt-1.pdf", "Unexpected"],
    ]);
    expect(world.staged()).toEqual([]);
  });

  test("a temporary read failure keeps the original bytes and job", async () => {
    const world = makeWorld();
    const job = await world.stage(["a"]);
    const faulty = makeCaptureQueue({
      storage: world.storage,
      saveBytes: () => run(() => fileUriRef("unused")),
      removeBytes: () => run(() => undefined),
      read: () => Promise.reject(new Error("temporary read error")),
    });
    await faulty.submit(access, world.network(), job.key, fields, noProgress);
    const [remaining] = await world.start().load(scope);
    expect(remaining?.files).toEqual(job.files);
    expect(world.staged()).toHaveLength(1);
    expect(world.server.uploadsSent).toEqual([]);
  });

  test("a stale worker cannot settle a job another worker already finished", async () => {
    const world = makeWorld();
    const job = await world.stage(["a", "b"]);
    const offline = { ...world.network(), isOnline: () => run(() => false) };
    await world.start().submit(access, offline, job.key, fields, noProgress);
    const gate = Deferred.makeUnsafe<void>();
    const entered = Deferred.makeUnsafe<void>();
    const fresh = world.network();
    const stale: CaptureNetwork = {
      ...fresh,
      upload: async (request) => {
        const result = await fresh.upload(request);
        await entered.pipe(Deferred.succeed<void>(undefined), Effect.runPromise);
        await Deferred.await(gate).pipe(Effect.runPromise);
        return result;
      },
    };
    // A background worker whose lock lease lapsed while its upload response was pending.
    const staleDrain = world
      .start()
      .drain(access, stale, { reconnect: true, signedIn: true })
      .then(
        () => "settled",
        () => "refused",
      );
    await Deferred.await(entered).pipe(Effect.runPromise);
    const foreground = await world.start().drain(access, fresh, { reconnect: true });
    expect(Arr.map(foreground.completed, (entry) => entry.key)).toEqual([job.key]);
    const filesAfterForeground = world.staged();
    await gate.pipe(Deferred.succeed<void>(undefined), Effect.runPromise);
    expect(await staleDrain).toBe("refused");
    expect(world.table.size).toBe(0);
    expect(world.staged()).toEqual(filesAfterForeground);
    expect(world.server.expenses.size).toBe(1);
    expect(sorted(world.server.attachments.values())).toEqual(distinctHashes(["a", "b"]));
    // The repeated upload reused its key, so the server kept one attachment for it.
    expect(world.server.uploadsSent.length).toBe(3);
    expect(new Set(world.server.uploadsSent).size).toBe(2);
  });

  test("a revoked background session leaves each late reply for authorized reconciliation", async () => {
    for (const boundary of ["record", "upload"]) {
      const world = makeWorld();
      const job = await world.stage(["a"]);
      const network = world.network();
      let active = true;
      const worker = { ...access, verifyWrite: () => run(() => active) };
      await world.start().submit(
        worker,
        {
          record: async (...args) => {
            const reply = await network.record(...args);
            if (boundary === "record") active = false;
            return reply;
          },
          upload: async (request) => {
            const reply = await network.upload(request);
            active = false;
            return reply;
          },
        },
        job.key,
        fields,
        noProgress,
      );
      const [pending] = await world.start().load(scope);
      expect(pending?.expenseId).toBe(boundary === "record" ? null : expenseId);
      expect(pending?.files[0]?.result).toBeUndefined();
      await world.start().drain(access, network, { reconnect: true });
      expect(world.server.expenses.size).toBe(1);
      expect(world.server.attachments.size).toBe(1);
      expect(world.table.size).toBe(0);
    }
  });

  test("a response that arrives after sign-out cleanup does not restore the job", async () => {
    const world = makeWorld();
    const job = await world.stage(["a"]);
    const base = world.network();
    const network: CaptureNetwork = {
      ...base,
      record: async (...request) => {
        const result = await base.record(...request);
        world.table.clear();
        world.files.clear();
        return result;
      },
    };
    const submitted = world.start().submit(access, network, job.key, fields, noProgress);
    await expect(submitted).rejects.toThrow();
    expect(world.table.size).toBe(0);
    expect(world.server.uploadsSent).toEqual([]);
  });

  test("rechecks the active session before claiming each job", async () => {
    const world = makeWorld();
    const first = await world.stage(["a"]);
    const offline = { ...world.network(), isOnline: () => run(() => false) };
    await world.start().submit(access, offline, first.key, fields, noProgress);
    let verified = 0;
    const revoked: CaptureAccess = {
      scope,
      canWrite: () => true,
      verifyWrite: () =>
        run(() => {
          verified += 1;
          return false;
        }),
    };
    const bodies = () => Arr.map([...world.table.values()], (row) => row.body);
    const before = bodies();
    const result = await world.start().drain(revoked, world.network(), { reconnect: true });
    expect(result.completed).toEqual([]);
    expect(verified).toBeGreaterThan(0);
    expect(world.server.expenses.size).toBe(0);
    expect(bodies()).toEqual(before);
  });

  test("ignores rows of another account even when the adapter returns them", async () => {
    const world = makeWorld();
    const job = await world.stage(["a"]);
    const foreign = { ...job, key: "foreign", scope: { ...scope, principalId: "other" } };
    const leaky: CaptureStorage = {
      ...world.storage,
      rows: {
        list: async (owner) => [...(await world.rows.list(owner)), foreign],
        change: world.rows.change,
      },
    };
    const queue = makeCaptureQueue({
      storage: leaky,
      saveBytes: () => run(() => fileUriRef("unused")),
      removeBytes: () => run(() => undefined),
    });
    expect(Arr.map(await queue.load(scope), (entry) => entry.key)).toEqual([job.key]);
  });

  test("removing a staged receipt drops its reference even if the file delete fails", async () => {
    const world = makeWorld();
    const job = await world.stage(["a", "b"]);
    const [gone] = job.files;
    if (gone === undefined) throw new Error("Missing receipt");
    const failing = makeCaptureQueue({
      storage: world.storage,
      saveBytes: () => run(() => fileUriRef("unused")),
      removeBytes: () =>
        run(() => {
          throw new Error("Disk busy");
        }),
    });
    await failing.remove(access, job.key, gone.key);
    const [remaining] = await world.start().load(scope);
    expect(Arr.map(remaining?.files ?? [], (entry) => entry.key)).not.toContain(gone.key);
    world.collect();
    expect(world.files.has(refKey(gone.file.ref))).toBe(false);
  });
});
