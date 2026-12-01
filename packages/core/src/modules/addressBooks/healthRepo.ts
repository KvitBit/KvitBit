/**
 * Persistence of the BYO server health state machine (carddav-design §5), shared with the
 * probe workflow. `writeHealth` and `markMissing` keep `revision` (not user edits) and may run
 * inside `CoreStore.transaction`, so the transition and its alert commit together.
 */
import type { ContactId, NotFound, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { StoreUnavailable } from "../../store/CoreStore";
import type { AddressBookHealth, AddressBookKind } from "./ports";

export interface AddressBookHealthPatch {
  readonly health: AddressBookHealth;
  readonly outageId: string | null;
  readonly unstableSince: string | null;
  readonly consecutiveFailures: number;
  readonly probeAttempt: number;
  readonly lastProbeAt: string | null;
  readonly nextProbeAt: string | null;
}

export interface AddressBookHealthRow extends AddressBookHealthPatch {
  readonly workspaceId: WorkspaceId;
  readonly bookId: string;
  readonly name: string;
  /** What a `RemoteBookConnection` is built from (open `authCiphertext` with `SecretBox`). */
  readonly connection: {
    readonly kind: AddressBookKind;
    readonly url: string;
    readonly authCiphertext: string | null;
  };
}

export class AddressBookHealthRepo extends Context.Service<
  AddressBookHealthRepo,
  {
    /** Books across Workspaces whose `nextProbeAt` is at or before `now` (ISO). */
    readonly listDue: (
      now: string,
    ) => Effect.Effect<ReadonlyArray<AddressBookHealthRow>, StoreUnavailable>;
    /**
     * Inside a transaction this must lock the row (`FOR UPDATE`): the probe re-reads it there to
     * apply only its own `probeAttempt`, and refresh transitions write through the same lock.
     */
    readonly get: (
      workspaceId: WorkspaceId,
      bookId: string,
    ) => Effect.Effect<AddressBookHealthRow, NotFound | StoreUnavailable>;
    readonly writeHealth: (
      workspaceId: WorkspaceId,
      bookId: string,
      patch: AddressBookHealthPatch,
    ) => Effect.Effect<void, StoreUnavailable>;
    /** Confirmed 404/410 of an anchor's card: sets `remote_missing_at` (design §2). */
    readonly markMissing: (
      workspaceId: WorkspaceId,
      contactId: ContactId,
      at: string,
    ) => Effect.Effect<void, NotFound | StoreUnavailable>;
  }
>()("@kvitbit/core/modules/addressBooks/healthRepo/AddressBookHealthRepo") {}
