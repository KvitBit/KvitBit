/**
 * Narrow share-link seam used by document deliveries (`send`, `emailCopy`, `steps`).
 * Breaks the circular dependency between `documents/deliveries` and `sharelinks` (L-02).
 */
import type { Caller, DocumentId, ShareLinkId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { StoreUnavailable } from "../../../store/CoreStore";

export interface ActiveShareLinkRef {
  readonly id: ShareLinkId;
  readonly keyVersion: number;
}

export interface ShareLinkDocumentRef {
  readonly workspaceId: WorkspaceId;
  readonly id: DocumentId;
  readonly revision: number;
}

export class DeliveryShareLinks extends Context.Service<
  DeliveryShareLinks,
  {
    /** Ensures an initial share link exists when the document has no share history (caller holds doc lock). */
    readonly ensureInitialLink: (
      caller: Caller,
      document: ShareLinkDocumentRef,
      at: string,
    ) => Effect.Effect<void, StoreUnavailable>;
    /** Returns the active link reference if it matches the current signing key version. */
    readonly activeRef: (
      workspaceId: WorkspaceId,
      documentId: DocumentId,
    ) => Effect.Effect<Option.Option<ActiveShareLinkRef>, StoreUnavailable>;
    /** Re-derives the public share URL from a frozen link reference at dispatch or preview time. */
    readonly resolveUrl: (ref: ActiveShareLinkRef) => Effect.Effect<string>;
  }
>()("@kvitbit/core/modules/documents/deliveries/ports/DeliveryShareLinks") {}
