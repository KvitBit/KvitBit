/**
 * Bank Mail Feed configuration, token rotation, and 14-day inbound log operations (ADR-0015).
 * Guarded by `workspace.settings` (owner & admin).
 */

import {
  type BankAccountId,
  BankMailFeedId as BankMailFeedIdSchema,
  type BankMailFeedView,
  BankMailInboundLogId as BankMailInboundLogIdSchema,
  type BankMailInboundLogView,
  type Caller,
  Conflict,
  Invalid,
  NotFound,
  type Page,
  type PageRequest,
  type UpdateBankMailFeedInput,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { BankMailTokens } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { type IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { WorkspacesRepo } from "../workspaces/repo";
import type { BankMailFeedRow, BankMailInboundLogRow } from "./record";
import { BankMovementsRepo } from "./repo";

const DEFAULT_LOG_LIMIT = 50;
const MAX_LOG_LIMIT = 100;

const ALLOWED_SENDER_PATTERN = /^(?:@?[a-z0-9.-]+\.[a-z]{2,}|[^@\s]+@[a-z0-9.-]+\.[a-z]{2,})$/i;

const LogCursor = Schema.StringFromBase64.pipe(
  Schema.decodeTo(Schema.fromJsonString(Schema.Tuple([Schema.String, BankMailInboundLogIdSchema]))),
);
const encodeLogCursor = Schema.encodeEffect(LogCursor);
const decodeLogCursor = (cursor: string) =>
  Option.getOrNull(Schema.decodeOption(LogCursor)(cursor));

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const invalid = (
  path: ReadonlyArray<string | number>,
  code: Invalid["issues"][number]["code"],
  params?: Readonly<Record<string, string>>,
) => Invalid.make({ issues: [params === undefined ? { path, code } : { path, code, params }] });

const normalizeAllowedSenders = (
  senders: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, Invalid> =>
  Effect.gen(function* () {
    const seen = new Set<string>();
    const out: Array<string> = [];
    for (let i = 0; i < senders.length; i++) {
      const clean = Str.toLowerCase(Str.trim(senders[i] ?? ""));
      if (clean === "") continue;
      if (!ALLOWED_SENDER_PATTERN.test(clean)) {
        return yield* invalid(["allowedSenders", i], "bank_mail_feed.allowed_sender_invalid");
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  });

const unconfiguredFeedView = (
  bankAccountId: BankAccountId,
  configured: boolean,
): BankMailFeedView => ({
  id: null,
  bankAccountId,
  configured,
  enabled: false,
  address: null,
  tokenEpoch: 0,
  allowForwarded: false,
  allowedSenders: [],
  lastReceivedAt: null,
  lastOutcome: null,
  revision: 0,
});

const feedToView = Effect.fn("feedToView")(function* (row: BankMailFeedRow) {
  const tokens = yield* BankMailTokens;
  const base = {
    id: row.id,
    bankAccountId: row.bankAccountId,
    enabled: row.enabled,
    tokenEpoch: row.tokenEpoch,
    allowForwarded: row.allowForwarded,
    allowedSenders: row.allowedSenders,
    lastReceivedAt: row.lastReceivedAt,
    lastOutcome: row.lastOutcome,
    revision: row.revision,
  };
  if (tokens.domain !== null) {
    const address = (yield* tokens.derive(row.id, row.tokenEpoch)).address;
    return {
      ...base,
      configured: true,
      address,
    } satisfies BankMailFeedView;
  }
  return {
    ...base,
    configured: false,
    address: null,
  } satisfies BankMailFeedView;
});

const logToView = (row: BankMailInboundLogRow): BankMailInboundLogView => ({
  id: row.id,
  bankAccountId: row.bankAccountId,
  receivedAt: row.receivedAt,
  fromAddress: row.fromAddress,
  subject: row.subject,
  outcome: row.outcome,
  bankProvider: row.bankProvider,
  authPassed: row.authPassed,
  authDetail: row.authDetail,
  errorCode: row.errorCode,
  preview: row.preview,
  forwardingConfirmation: row.forwardingConfirmation,
  movementId: row.movementId,
});

export type FeedDeps =
  | CoreStore
  | IdGenerator
  | BankMovementsRepo
  | WorkspacesRepo
  | BankMailTokens;

export const listFeeds = Effect.fn("BankMovements.listFeeds")(
  function* (caller: Caller) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    const workspaces = yield* WorkspacesRepo;
    const tokens = yield* BankMailTokens;
    return yield* store.transaction(
      Effect.gen(function* () {
        const accounts = yield* workspaces.listBankAccounts(workspaceId);
        const feeds = yield* repo.listFeeds(workspaceId);
        const byAccount = new Map(EffectArray.map(feeds, (f) => [f.bankAccountId, f] as const));
        return yield* Effect.forEach(
          EffectArray.filter(accounts, (a) => a.archivedAt === null),
          (account) => {
            const existing = byAccount.get(account.id);
            return existing === undefined
              ? Effect.succeed(unconfiguredFeedView(account.id, tokens.domain !== null))
              : feedToView(existing);
          },
          { concurrency: 1 },
        );
      }),
    );
  },
  (_) => orUnavailable(_),
);

export const getFeed = Effect.fn("BankMovements.getFeed")(
  function* (caller: Caller, bankAccountId: BankAccountId) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    const workspaces = yield* WorkspacesRepo;
    const tokens = yield* BankMailTokens;
    return yield* store.transaction(
      Effect.gen(function* () {
        yield* workspaces.getBankAccount(workspaceId, bankAccountId);
        const found = yield* repo.findFeedByAccount(workspaceId, bankAccountId);
        return Option.isNone(found)
          ? unconfiguredFeedView(bankAccountId, tokens.domain !== null)
          : yield* feedToView(found.value);
      }),
    );
  },
  (_) => orUnavailable(_),
);

const insertInitialFeed = Effect.fn("insertInitialFeed")(function* (
  workspaceId: WorkspaceId,
  bankAccountId: BankAccountId,
  input: {
    readonly enabled: boolean;
    readonly allowForwarded: boolean;
    readonly allowedSenders: ReadonlyArray<string>;
  },
) {
  const tokens = yield* BankMailTokens;
  const repo = yield* BankMovementsRepo;
  const id = yield* newId(BankMailFeedIdSchema.make);
  const derived = yield* tokens.derive(id, 1);
  const now = yield* nowIso;
  return yield* repo
    .insertFeed({
      id,
      workspaceId,
      revision: 1,
      bankAccountId,
      enabled: input.enabled,
      tokenHash: derived.tokenHash,
      tokenEpoch: 1,
      allowForwarded: input.allowForwarded,
      allowedSenders: input.allowedSenders,
      lastReceivedAt: null,
      lastOutcome: null,
      createdAt: now,
      updatedAt: now,
    })
    .pipe(Effect.catchTag("UniqueViolation", Effect.die));
});

const applyFeedPatch = Effect.fn("applyFeedPatch")(function* (
  existing: BankMailFeedRow,
  patch: {
    readonly enabled: boolean | undefined;
    readonly allowForwarded: boolean | undefined;
    readonly allowedSenders: ReadonlyArray<string> | undefined;
  },
) {
  const repo = yield* BankMovementsRepo;
  const locked = yield* repo.lockFeed(existing.workspaceId, existing.id);
  const now = yield* nowIso;
  return yield* repo
    .updateFeed(
      {
        ...locked,
        enabled: patch.enabled ?? locked.enabled,
        allowForwarded: patch.allowForwarded ?? locked.allowForwarded,
        allowedSenders: patch.allowedSenders ?? locked.allowedSenders,
        updatedAt: now,
      },
      locked.revision,
    )
    .pipe(Effect.catchTags({ Conflict: Effect.die, UniqueViolation: Effect.die }));
});

export const updateFeed = Effect.fn("BankMovements.updateFeed")(
  function* (caller: Caller, bankAccountId: BankAccountId, input: UpdateBankMailFeedInput) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "workspace.settings",
    );
    const tokens = yield* BankMailTokens;
    const cleanedSenders =
      input.allowedSenders === undefined
        ? undefined
        : yield* normalizeAllowedSenders(input.allowedSenders);
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    const workspaces = yield* WorkspacesRepo;
    return yield* store.transaction(
      Effect.gen(function* () {
        const account = yield* workspaces.lockBankAccount(workspaceId, bankAccountId);
        if (account.archivedAt !== null && input.enabled === true) {
          return yield* Conflict.make({
            reason: "illegal_transition",
            detail: "bank_mail_feed.bank_account_archived",
          });
        }
        if (input.enabled === true && tokens.domain === null) {
          return yield* Conflict.make({
            reason: "illegal_transition",
            detail: "bank_mail_feed.not_configured",
          });
        }
        const existing = yield* repo.findFeedByAccount(workspaceId, bankAccountId);
        const saved = Option.isNone(existing)
          ? yield* insertInitialFeed(workspaceId, bankAccountId, {
              enabled: input.enabled ?? false,
              allowForwarded: input.allowForwarded ?? false,
              allowedSenders: cleanedSenders ?? [],
            })
          : yield* applyFeedPatch(existing.value, {
              enabled: input.enabled,
              allowForwarded: input.allowForwarded,
              allowedSenders: cleanedSenders,
            });
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: { entity: "BankMailFeed", id: saved.id },
          action: "bankMailFeed.update",
          revision: saved.revision,
          changes: [
            {
              path: "enabled",
              before: Option.isSome(existing) ? existing.value.enabled : false,
              after: saved.enabled,
            },
            {
              path: "allowForwarded",
              before: Option.isSome(existing) ? existing.value.allowForwarded : false,
              after: saved.allowForwarded,
            },
          ],
          reason: null,
        });
        return yield* feedToView(saved);
      }),
    );
  },
  (_) => orUnavailable(_),
);

export const rotateFeed = Effect.fn("BankMovements.rotateFeed")(
  function* (caller: Caller, bankAccountId: BankAccountId) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "workspace.settings",
    );
    const tokens = yield* BankMailTokens;
    if (tokens.domain === null) {
      return yield* Conflict.make({
        reason: "illegal_transition",
        detail: "bank_mail_feed.not_configured",
      });
    }
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    const workspaces = yield* WorkspacesRepo;
    return yield* store.transaction(
      Effect.gen(function* () {
        const account = yield* workspaces.lockBankAccount(workspaceId, bankAccountId);
        if (account.archivedAt !== null) {
          return yield* Conflict.make({
            reason: "illegal_transition",
            detail: "bank_mail_feed.bank_account_archived",
          });
        }
        const found = yield* repo.findFeedByAccount(workspaceId, bankAccountId);
        if (Option.isNone(found)) {
          return yield* NotFound.make({ entity: "BankAccount", id: bankAccountId });
        }
        const locked = yield* repo.lockFeed(workspaceId, found.value.id);
        const nextEpoch = locked.tokenEpoch + 1;
        const derived = yield* tokens.derive(locked.id, nextEpoch);
        const now = yield* nowIso;
        const updated = yield* repo
          .updateFeed(
            {
              ...locked,
              tokenEpoch: nextEpoch,
              tokenHash: derived.tokenHash,
              updatedAt: now,
            },
            locked.revision,
          )
          .pipe(Effect.catchTags({ Conflict: Effect.die, UniqueViolation: Effect.die }));
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: { entity: "BankMailFeed", id: updated.id },
          action: "bankMailFeed.rotate",
          revision: updated.revision,
          changes: [{ path: "tokenEpoch", before: locked.tokenEpoch, after: updated.tokenEpoch }],
          reason: null,
        });
        return yield* feedToView(updated);
      }),
    );
  },
  (_) => orUnavailable(_),
);

const clampLimit = (limit: number | undefined): number => {
  if (limit === undefined) return DEFAULT_LOG_LIMIT;
  return Math.min(Math.max(limit, 1), MAX_LOG_LIMIT);
};

export const listInboundLogs = Effect.fn("BankMovements.listInboundLogs")(
  function* (caller: Caller, bankAccountId: BankAccountId, page?: PageRequest) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
    const after =
      page?.cursor === undefined
        ? undefined
        : (() => {
            const decoded = decodeLogCursor(page.cursor);
            return decoded === null ? null : decoded;
          })();
    if (after === null) {
      return yield* invalid(["cursor"], "page.cursor_mismatch");
    }
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    const workspaces = yield* WorkspacesRepo;
    const limit = clampLimit(page?.limit);
    return yield* store.transaction(
      Effect.gen(function* () {
        yield* workspaces.getBankAccount(workspaceId, bankAccountId);
        const result = yield* repo.listInboundLogs(workspaceId, bankAccountId, { after, limit });
        const last = result.more ? EffectArray.last(result.rows) : Option.none();
        const nextCursor = Option.isSome(last)
          ? yield* encodeLogCursor([last.value.receivedAt, last.value.id]).pipe(Effect.orDie)
          : null;
        return {
          items: EffectArray.map(result.rows, logToView),
          nextCursor,
        } satisfies Page<BankMailInboundLogView>;
      }),
    );
  },
  (_) => orUnavailable(_),
);
