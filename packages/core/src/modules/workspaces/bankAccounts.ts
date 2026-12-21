/**
 * Workspace bank account save and removal operations.
 */

import type {
  BankAccountId,
  Caller,
  CurrencyCode,
  Issue,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  BankAccountId as BankAccountIdSchema,
  BankAccountView,
  Conflict,
  NotFound,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { withIdempotency } from "../../shared/idempotency";
import { newId } from "../../shared/ids";
import {
  BankAccountFields,
  type BankAccountRow,
  BankAccountViewFields,
  type WorkspaceRow,
} from "./model";
import {
  decodeInput,
  failIssues,
  invalid,
  issue,
  isValidBic,
  isValidIban,
  normalizeIban,
  nowIso,
  storeOnly,
} from "./rules";
import {
  accountView,
  activeAccounts,
  audit,
  preflight,
  recheck,
  requireOpen,
  type WorkspaceServices,
  type WorkspacesImpl,
} from "./support";

export type WorkspaceBankServices = Pick<WorkspaceServices, "repo" | "references">;

export const bankIdentifiers = Effect.fnUntraced(function* (fields: BankAccountFields) {
  const iban = normalizeIban(fields.iban);
  const bic =
    fields.bic === undefined || fields.bic === null
      ? null
      : EffectString.toUpperCase(EffectString.trim(fields.bic));
  const issues: Array<Issue> = [];
  if (!isValidIban(iban)) issues.push(issue(["iban"], "request.malformed"));
  if (bic !== null && !isValidBic(bic)) issues.push(issue(["bic"], "request.malformed"));
  yield* failIssues(issues);
  return { iban, bic };
});

const bankAccountSaveIsNoop = (
  workspace: WorkspaceRow,
  before: BankAccountRow,
  next: Pick<BankAccountRow, "iban" | "bic" | "name" | "currency">,
  makeDefault: boolean,
): boolean =>
  before.iban === next.iban &&
  before.bic === next.bic &&
  before.name === next.name &&
  before.currency === next.currency &&
  (!makeDefault || workspace.bankAccountByCurrency[before.currency] === before.id);

const ensureCurrencyChange = Effect.fnUntraced(function* (
  services: WorkspaceBankServices,
  workspace: WorkspaceRow,
  account: BankAccountRow,
  currency: CurrencyCode,
) {
  if (account.currency === currency) return;

  // The currency change can move references and the currency default with it.
  const accounts = yield* activeAccounts(services, workspace.id);
  const others = EffectArray.some(
    accounts,
    (candidate) => candidate.currency === account.currency && candidate.id !== account.id,
  );
  const uses = yield* services.references.count(workspace.id, account.id);
  const isDefault = workspace.bankAccountByCurrency[account.currency] === account.id;
  if (uses > 0 || (isDefault && others)) {
    return yield* Conflict.make({ reason: "illegal_transition", detail: "bank_account.in_use" });
  }
});

const replaceBankAccount = Effect.fnUntraced(function* (
  services: WorkspaceBankServices,
  workspace: WorkspaceRow,
  account: BankAccountRow,
  details: Pick<BankAccountRow, "iban" | "bic" | "name" | "currency">,
) {
  yield* ensureCurrencyChange(services, workspace, account, details.currency);
  return yield* storeOnly(
    services.repo.updateBankAccount({ ...account, ...details }, account.revision),
  );
});

const insertBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  workspaceId: WorkspaceId,
  details: Pick<BankAccountRow, "iban" | "bic" | "name" | "currency">,
  now: string,
) {
  return yield* storeOnly(
    services.repo.insertBankAccount({
      id: yield* newId(BankAccountIdSchema.make),
      workspaceId,
      revision: 1,
      ...details,
      archivedAt: null,
      createdAt: now,
    }),
  );
});

const bankDefaultsAfterSave = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  workspace: WorkspaceRow,
  before: BankAccountRow | null,
  saved: BankAccountRow,
  makeDefault: boolean,
) {
  const byCurrency = { ...workspace.bankAccountByCurrency };
  if (
    before !== null &&
    before.currency !== saved.currency &&
    byCurrency[before.currency] === saved.id
  ) {
    // The account left its old currency: promote another account of it, if any.
    const accounts = yield* activeAccounts(services, workspace.id);
    const substitute = Option.getOrUndefined(
      EffectArray.findFirst(
        accounts,
        (candidate) => candidate.currency === before.currency && candidate.id !== saved.id,
      ),
    );
    if (substitute === undefined) delete byCurrency[before.currency];
    else byCurrency[before.currency] = substitute.id;
  }
  if (makeDefault || byCurrency[saved.currency] === undefined)
    byCurrency[saved.currency] = saved.id;
  return byCurrency;
});

const lockBankAccountForSave = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  workspaceId: WorkspaceId,
  id: BankAccountId | undefined,
  expectedRevision: number | undefined,
) {
  if (id === undefined) return null;
  const account = yield* services.repo.lockBankAccount(workspaceId, id);
  if (account.archivedAt !== null) return yield* NotFound.make({ entity: "BankAccount", id });
  // An edit without expectedRevision is stale by definition (rule C2): report the current one.
  if (expectedRevision === undefined || account.revision !== expectedRevision) {
    return yield* Conflict.make({ reason: "revision_changed", currentRevision: account.revision });
  }
  return account;
});

// Full replacement (C6): an omitted or empty name clears it.
const bankAccountName = (name: BankAccountFields["name"]) => {
  const trimmed = EffectString.trim(name ?? "");
  return trimmed === "" ? null : trimmed;
};

const updateBankAccountDefaults = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  workspace: WorkspaceRow,
  byCurrency: WorkspaceRow["bankAccountByCurrency"],
  saved: BankAccountRow,
  before: BankAccountRow | null,
) {
  const workspaceId = workspace.id;
  const nextWorkspace = yield* storeOnly(
    services.repo.updateWorkspace(
      { ...workspace, bankAccountByCurrency: byCurrency },
      workspace.revision,
    ),
  );
  const result = accountView(saved, nextWorkspace);
  yield* audit(caller, workspaceId, "workspace.bankAccount.save", nextWorkspace.revision, [
    {
      path: `bankAccounts.${saved.id}`,
      before: before === null ? null : accountView(before, workspace),
      after: result,
    },
  ]);
  return result;
});

const lockBankAccountWorkspace = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: Caller,
  workspaceId: WorkspaceId,
) {
  const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
  yield* requireOpen(workspace, "workspace.settings");
  yield* recheck(services, caller, workspaceId, "workspace.settings");
  return workspace;
});

export const saveBankAccountLocked = Effect.fnUntraced(function* (
  services: WorkspaceBankServices,
  caller: Caller,
  workspaceCaller: Caller,
  workspaceId: WorkspaceId,
  fields: BankAccountFields,
  identifiers: Pick<BankAccountRow, "iban" | "bic">,
) {
  const workspace = yield* lockBankAccountWorkspace(services, workspaceCaller, workspaceId);
  const now = yield* nowIso;
  const details = {
    ...identifiers,
    name: bankAccountName(fields.name),
    currency: fields.currency,
  };
  const makeDefault = fields.isDefault === true;
  const before = yield* lockBankAccountForSave(
    services,
    workspaceId,
    fields.id,
    fields.expectedRevision,
  );
  if (before !== null && bankAccountSaveIsNoop(workspace, before, details, makeDefault)) {
    return accountView(before, workspace); // idempotent by state (C6)
  }
  const saved =
    before === null
      ? yield* insertBankAccount(services, workspaceId, details, now)
      : yield* replaceBankAccount(services, workspace, before, details);
  const byCurrency = yield* bankDefaultsAfterSave(services, workspace, before, saved, makeDefault);
  return yield* updateBankAccountDefaults(services, caller, workspace, byCurrency, saved, before);
});

export const saveBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "references">,
  ...[caller, input, opts]: Parameters<WorkspacesImpl["saveBankAccount"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* preflight(services, workspaceCaller, workspaceId, "workspace.settings");
  const fields = yield* decodeInput(BankAccountFields, input);
  const identifiers = yield* bankIdentifiers(fields);
  const view = yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      // C6: replacing an existing account is idempotent by state and applies to the
      // current state; only a create (no id) is replayed from the request log.
      key: fields.id === undefined ? opts?.requestKey : undefined,
      onClaim: fields.id === undefined ? opts?.onClaim : undefined,
      method: "Workspaces.saveBankAccount",
      payload: { schema: BankAccountFields, value: fields },
      result: BankAccountViewFields,
    },
    saveBankAccountLocked(services, caller, workspaceCaller, workspaceId, fields, identifiers),
  );
  return BankAccountView.make(view);
});

const replacementBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  account: BankAccountRow,
  replacement: BankAccountId | undefined,
) {
  if (replacement === undefined) return;

  // Scope the fetch first: a foreign or unknown id is NotFound (R2).
  const candidate = yield* services.repo.getBankAccount(account.workspaceId, replacement);
  if (
    candidate.archivedAt !== null ||
    candidate.id === account.id ||
    candidate.currency !== account.currency
  ) {
    return yield* invalid(["replacement"], "bank_account.replacement_invalid");
  }
  return candidate;
});

export const removeBankAccount = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "references" | "feedRevoker" | "store">,
  ...[caller, id, replacement, expectedRevision]: Parameters<WorkspacesImpl["removeBankAccount"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* lockBankAccountWorkspace(services, workspaceCaller, workspaceId);
      const account = yield* services.repo.lockBankAccount(workspaceId, id);
      if (account.archivedAt !== null) return; // idempotent by state (C6)
      // A removal without expectedRevision is stale by definition (rule C2): report the current one.
      if (expectedRevision === undefined || account.revision !== expectedRevision) {
        return yield* Conflict.make({
          reason: "revision_changed",
          currentRevision: account.revision,
        });
      }
      const substitute = yield* replacementBankAccount(services, account, replacement);
      const uses = yield* services.references.count(workspaceId, id);
      const isDefault = workspace.bankAccountByCurrency[account.currency] === id;
      // A currency default is always in use (4.1), even as its currency's only account.
      const inUse = uses > 0 || isDefault;
      if (inUse && substitute === undefined) {
        return yield* Conflict.make({
          reason: "illegal_transition",
          detail: "bank_account.in_use",
        });
      }
      if (substitute !== undefined && uses > 0) {
        yield* services.references.reassign(workspaceId, id, substitute.id);
      }
      const byCurrency = {
        ...workspace.bankAccountByCurrency,
      };
      if (isDefault && substitute !== undefined) byCurrency[account.currency] = substitute.id;
      const archivedAt = yield* nowIso;
      yield* storeOnly(
        services.repo.updateBankAccount({ ...account, archivedAt }, account.revision),
      );
      if (Option.isSome(services.feedRevoker)) {
        yield* services.feedRevoker.value.disableForBankAccount(workspaceId, id);
      }
      const next = yield* storeOnly(
        services.repo.updateWorkspace(
          { ...workspace, bankAccountByCurrency: byCurrency },
          workspace.revision,
        ),
      );
      yield* audit(caller, workspaceId, "workspace.bankAccount.remove", next.revision, [
        {
          path: `bankAccounts.${id}`,
          before: accountView(account, workspace),
          after: null,
        },
        ...(substitute === undefined
          ? []
          : [
              {
                path: `bankAccounts.${id}.replacement`,
                before: null,
                after: substitute.id,
              },
            ]),
      ]);
    }),
  );
});
