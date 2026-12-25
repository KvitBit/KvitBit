/**
 * `BankAccountReferencesLive`: the Workspaces `BankAccountReferences` port (core-ports 4.1,
 * `removeBankAccount` and a currency change in `saveBankAccount`) over the documents and
 * recurring repos.
 *
 * A draft uses an account when it explicitly chose it (`given.bankAccount`); drafts that rely
 * on the Workspace currency default resolve fresh on edit/issue and keep no premature issuer
 * snapshot mutation. Issued and cancelled documents keep their snapshot (rule D10) and are
 * never counted or changed. A Template uses an account when its saved input names it; archived
 * Templates cannot be used again and are left out.
 *
 * Both methods run inside the caller's CoreStore transaction (Workspaces locks the Workspace
 * row first), never authorize and never audit: Workspaces audits the removal.
 *
 * Requires DocumentsRepo | RecurringRepo.
 */
import type { BankAccountId, TemplateId, WorkspaceId } from "@kvitbit/domain/contract";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { DocumentRecord } from "../modules/documents";
import { DocumentsRepo } from "../modules/documents";
import { RecurringRepo } from "../modules/recurring";
import { BankAccountReferences } from "../modules/workspaces";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/**
 * The candidates are read unlocked, so a row can be deleted (`discardDraft`) or changed between
 * that read and its lock: `relock` turns a missing row into `null` and the caller re-checks the
 * locked row. Once a row is locked, a stale revision, a missing row or a unique clash is a bug.
 */
const relock = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error): error is E & { readonly _tag: "NotFound" } => error._tag === "NotFound",
    (error) =>
      Effect.logDebug("Bank account reference vanished before its lock", error).pipe(
        Effect.as(null),
      ),
  );

const locked = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error): error is E & { readonly _tag: "NotFound" | "Conflict" | "UniqueViolation" } =>
      error._tag === "NotFound" || error._tag === "Conflict" || error._tag === "UniqueViolation",
    (error) => Effect.die(error),
  );

/** Moves the draft's explicit bank account selection (`given.bankAccount`) without mutating `issuer`. */
const moved = (row: DocumentRecord, to: BankAccountId, at: string): DocumentRecord => ({
  ...row,
  given: { ...row.given, bankAccount: to },
  updatedAt: at,
});

const reassignDrafts = Effect.fnUntraced(function* (
  documents: Context.Service.Shape<typeof DocumentsRepo>,
  workspaceId: WorkspaceId,
  drafts: ReadonlyArray<Pick<DocumentRecord, "id">>,
  from: BankAccountId,
  to: BankAccountId,
  at: string,
) {
  for (const draft of drafts) {
    const row = yield* relock(documents.lock(workspaceId, draft.id));
    // A draft may be discarded, issued, or moved off the account before its lock.
    if (row === null || row.status !== "draft") continue;
    if (row.given.bankAccount !== from) continue;
    yield* locked(documents.update(moved(row, to, at), row.revision));
  }
});

const reassignTemplates = Effect.fnUntraced(function* (
  recurring: Context.Service.Shape<typeof RecurringRepo>,
  workspaceId: WorkspaceId,
  templates: ReadonlyArray<{ readonly id: TemplateId }>,
  from: BankAccountId,
  to: BankAccountId,
  at: string,
) {
  for (const template of templates) {
    const row = yield* relock(recurring.lockTemplateState(workspaceId, template.id));
    // A template may be gone, archived, or moved off the account before its lock.
    if (row === null || row.archivedAt !== null || row.input.bankAccount !== from) continue;
    yield* locked(
      recurring.updateTemplate(
        { ...row, input: { ...row.input, bankAccount: to }, updatedAt: at },
        row.revision,
      ),
    );
  }
});

export const BankAccountReferencesLive: Layer.Layer<
  BankAccountReferences,
  never,
  DocumentsRepo | RecurringRepo
> = Layer.effect(
  BankAccountReferences,
  Effect.gen(function* () {
    const documents = yield* DocumentsRepo;
    const recurring = yield* RecurringRepo;

    const uses = (workspaceId: WorkspaceId, id: BankAccountId) =>
      Effect.all(
        [
          documents.draftsUsingBankAccount(workspaceId, id),
          recurring.templatesUsingBankAccount(workspaceId, id),
        ],
        { concurrency: 1 },
      );

    return BankAccountReferences.of({
      count: Effect.fn("BankAccountReferences.count")((workspaceId, id) =>
        Effect.map(
          uses(workspaceId, id),
          ([drafts, templates]) => drafts.length + templates.length,
        ),
      ),

      reassign: Effect.fn("BankAccountReferences.reassign")(function* (workspaceId, from, to) {
        if (from === to) return;
        const [drafts, templates] = yield* uses(workspaceId, from);
        if (drafts.length === 0 && templates.length === 0) return;
        const at = yield* nowIso;
        yield* reassignDrafts(documents, workspaceId, drafts, from, to, at);
        yield* reassignTemplates(recurring, workspaceId, templates, from, to, at);
      }),
    });
  }),
);
