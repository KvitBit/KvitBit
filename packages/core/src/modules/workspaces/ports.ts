/**
 * Narrow ports the Workspaces module depends on, each with an in-memory implementation for tests:
 * - `UserDirectory`: Member names and emails (Better Auth owns users; apps/server implements it).
 * - `InvitationDelivery`: starts the `MemberInvitation` email after commit (section 7).
 * - `BrandingPreview`: renders the sample document of `previewBranding` (PdfRenderer).
 * - `BankAccountReferences`: drafts and Templates that use a bank account (documents, templates
 *   modules), for `removeBankAccount`.
 */

import type {
  BankAccountId,
  DocumentKind,
  FileDownload,
  InvitationId,
  Locale,
  UserId,
} from "@kvitbit/domain/contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { sha256Hex } from "../../shared/hash";
import { CoreStore, type StoreUnavailable } from "../../store/CoreStore";
import { defineCollection, MemoryTables } from "../../store/tables";
import type { Branding, IssuingEntity } from "./model";
import { storeOnly } from "./rules";

// UserDirectory -------------------------------------------------------------------------------

export interface DirectoryUser {
  readonly userId: UserId;
  readonly name: string;
  readonly email: string;
  /** `user_preferences.locale`; null or absent falls back to the Workspace language. */
  readonly locale?: Locale | null;
}

export class UserDirectory extends Context.Service<
  UserDirectory,
  {
    /** Users that exist among `ids`, in any order; unknown ids are left out. */
    readonly lookup: (
      ids: ReadonlyArray<UserId>,
    ) => Effect.Effect<ReadonlyArray<DirectoryUser>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/workspaces/ports/UserDirectory") {}

/** In-memory `UserDirectory` with a writable user map. */
export class UserDirectoryFake extends Context.Service<
  UserDirectoryFake,
  { readonly users: Ref.Ref<ReadonlyMap<UserId, DirectoryUser>> }
>()("@kvitbit/core/modules/workspaces/ports/UserDirectoryFake") {
  static readonly layer = (
    users: ReadonlyArray<DirectoryUser> = [],
  ): Layer.Layer<UserDirectory | UserDirectoryFake> =>
    Layer.effectContext(
      Effect.gen(function* () {
        const ref = yield* Ref.make<ReadonlyMap<UserId, DirectoryUser>>(
          new Map(EffectArray.map(users, (u) => [u.userId, u])),
        );
        return Context.make(UserDirectoryFake, { users: ref }).pipe(
          Context.add(UserDirectory, {
            lookup: (ids) =>
              ref.pipe(
                Ref.get,
                Effect.map((all) =>
                  EffectArray.flatMap(ids, (id) => {
                    const user = all.get(id);
                    return user === undefined ? [] : [user];
                  }),
                ),
              ),
          }),
        );
      }),
    );
}

// InvitationDelivery ---------------------------------------------------------------------------

/** The `MemberInvitation` workflow payload: one execution per send epoch (invite = 0). */
export interface InvitationSend {
  readonly workspaceId: WorkspaceId;
  readonly invitationId: InvitationId;
  readonly epoch: number;
}

/**
 * Invitation tokens, derived per (invitation, epoch) with a server secret (HMAC in apps/server),
 * so the workflow's send activity and `OutboxReconcile` rebuild the link from the payload alone.
 * Core stores only the token's SHA-256; a resend bumps the epoch, which invalidates the old token.
 */
export class InvitationTokens extends Context.Service<
  InvitationTokens,
  { readonly token: (invitationId: InvitationId, epoch: number) => Effect.Effect<string> }
>()("@kvitbit/core/modules/workspaces/ports/InvitationTokens") {}

/** Deterministic test tokens (a fixed test secret; never use outside tests). */
export const InvitationTokensFake: Layer.Layer<InvitationTokens> = Layer.succeed(InvitationTokens, {
  token: Effect.fn("InvitationTokens.token")((invitationId, epoch) =>
    sha256Hex(`test-secret:${invitationId}:${epoch}`),
  ),
});

export class InvitationDelivery extends Context.Service<
  InvitationDelivery,
  {
    /** Called after commit; starts the `MemberInvitation` email for one send epoch. */
    readonly start: (send: InvitationSend) => Effect.Effect<void>;
  }
>()("@kvitbit/core/modules/workspaces/ports/InvitationDelivery") {}

/** Captures every started invitation send. */
export class CaptureInvitationDelivery extends Context.Service<
  CaptureInvitationDelivery,
  { readonly sent: Ref.Ref<ReadonlyArray<InvitationSend>> }
>()("@kvitbit/core/modules/workspaces/ports/CaptureInvitationDelivery") {
  static readonly layer: Layer.Layer<InvitationDelivery | CaptureInvitationDelivery> =
    Layer.effectContext(
      Effect.gen(function* () {
        const sent = yield* Ref.make<ReadonlyArray<InvitationSend>>([]);
        return Context.make(CaptureInvitationDelivery, { sent }).pipe(
          Context.add(InvitationDelivery, {
            start: (send) => Ref.update(sent, (all) => [...all, send]),
          }),
        );
      }),
    );
}

// BrandingPreview ------------------------------------------------------------------------------

export interface BrandingPreviewInput {
  readonly workspaceId: WorkspaceId;
  readonly branding: Branding;
  readonly issuingEntity: IssuingEntity;
  readonly kind: DocumentKind;
  readonly language: Locale;
}

export class BrandingPreview extends Context.Service<
  BrandingPreview,
  {
    /** Renders the fixed sample document; persists nothing. Renderer failures are defects. */
    readonly render: (input: BrandingPreviewInput) => Effect.Effect<FileDownload>;
  }
>()("@kvitbit/core/modules/workspaces/ports/BrandingPreview") {}

const encodePreview = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** A renderer that returns the input as JSON bytes, so tests can see what was rendered. */
export const BrandingPreviewFake: Layer.Layer<BrandingPreview> = Layer.succeed(BrandingPreview, {
  render: Effect.fn("BrandingPreview.render")(function* (input) {
    const json = yield* encodePreview(input).pipe(Effect.orDie);
    return {
      filename: `preview-${input.kind}.pdf`,
      contentType: "application/pdf",
      bytes: Stream.succeed(new TextEncoder().encode(json)),
    };
  }),
});

// BankAccountReferences ------------------------------------------------------------------------

export class BankAccountReferences extends Context.Service<
  BankAccountReferences,
  {
    /** Drafts and Templates that use the account (issued documents keep their snapshot). */
    readonly count: (
      workspaceId: WorkspaceId,
      id: BankAccountId,
    ) => Effect.Effect<number, StoreUnavailable>;
    /** Points those drafts and Templates at `to`, inside the caller's transaction. */
    readonly reassign: (
      workspaceId: WorkspaceId,
      from: BankAccountId,
      to: BankAccountId,
    ) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/workspaces/ports/BankAccountReferences") {}

const FakeReferenceRow = Schema.Struct({
  /** The bank account id. */
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  uses: Schema.Finite,
});
type FakeReferenceRow = typeof FakeReferenceRow.Type;

const FakeReferences = defineCollection<FakeReferenceRow>({
  name: "bank_account_references_fake",
  entity: "BankAccount",
  schema: FakeReferenceRow,
});

/**
 * In-memory references on `MemoryTables` (transactional): a rolled-back `removeBankAccount`
 * restores the counts (C1). The controls run their own transaction.
 */
export class BankAccountReferencesFake extends Context.Service<
  BankAccountReferencesFake,
  {
    /** Sets how many drafts and Templates use the account. */
    readonly set: (
      workspaceId: WorkspaceId,
      id: BankAccountId,
      uses: number,
    ) => Effect.Effect<void, StoreUnavailable>;
    readonly get: (
      workspaceId: WorkspaceId,
      id: BankAccountId,
    ) => Effect.Effect<number, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/workspaces/ports/BankAccountReferencesFake") {
  static readonly layer: Layer.Layer<
    BankAccountReferences | BankAccountReferencesFake,
    never,
    MemoryTables | CoreStore
  > = Layer.effectContext(
    Effect.gen(function* () {
      const tables = yield* MemoryTables;
      const store = yield* CoreStore;
      const rows = tables.collection(FakeReferences);
      const count = (workspaceId: WorkspaceId, id: BankAccountId) =>
        Effect.map(rows.find(workspaceId, id), (row) => (row._tag === "Some" ? row.value.uses : 0));
      /** Upserts the count; inside the caller's transaction. */
      const write = Effect.fn("write")(function* (
        workspaceId: WorkspaceId,
        id: BankAccountId,
        uses: number,
      ) {
        const current = yield* rows.find(workspaceId, id);
        if (current._tag === "Some") {
          yield* storeOnly(rows.update({ ...current.value, uses }, current.value.revision));
        } else {
          yield* storeOnly(rows.insert({ id, workspaceId, revision: 1, uses }));
        }
      });
      return Context.make(BankAccountReferencesFake, {
        set: (workspaceId, id, uses) => store.transaction(write(workspaceId, id, uses)),
        get: (workspaceId, id) => store.transaction(count(workspaceId, id)),
      }).pipe(
        Context.add(BankAccountReferences, {
          count,
          reassign: Effect.fn("reassign")(function* (workspaceId, from, to) {
            const moved = yield* count(workspaceId, from);
            const kept = yield* count(workspaceId, to);
            yield* write(workspaceId, to, kept + moved);
            yield* write(workspaceId, from, 0);
          }),
        }),
      );
    }),
  );
}

/**
 * Narrow optional seam invoked inside `removeBankAccount` when a Bank Account is archived
 * so its Bank Mail Feed (if any) is disabled inside the same transaction (ADR-0015).
 */
export class BankMailFeedRevoker extends Context.Service<
  BankMailFeedRevoker,
  {
    readonly disableForBankAccount: (
      workspaceId: WorkspaceId,
      bankAccountId: BankAccountId,
    ) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/workspaces/ports/BankMailFeedRevoker") {}

/**
 * Narrow optional seam invoked inside `setRole(..., null)` and `leave` so a departing Member's
 * Workspace API keys and MCP grants are revoked inside the same transaction (W8 / ADR-0017).
 */
export class MemberCredentialsRevoker extends Context.Service<
  MemberCredentialsRevoker,
  {
    readonly revokeForMember: (
      workspaceId: WorkspaceId,
      userId: UserId,
    ) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/workspaces/ports/MemberCredentialsRevoker") {}
