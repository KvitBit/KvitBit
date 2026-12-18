/**
 * Narrow read ports Documents needs from other modules, and the renderer port. None of them
 * authorizes: the calling Documents method has already authorized its own action in the same
 * Workspace. All run inside the caller's CoreStore transaction; another Workspace's record is
 * `NotFound` (rule R2).
 *
 * `DocumentContacts`, `DocumentPriceList` and `DocumentIssuers` are renaming re-exports of the
 * canonical read ports owned by contacts, pricelist and workspaces.
 */
import type { DocumentView, Locale, PdfTemplate, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export type { ContactForDocument } from "../contacts/snapshots";
export { ContactSnapshots as DocumentContacts } from "../contacts/snapshots";
export { PriceListItems as DocumentPriceList } from "../pricelist";
export type { PriceListItemViewData as PriceListItemForLine } from "../pricelist/model";
export type { IssuerBankAccount, IssuerForDocument } from "../workspaces/issuer";
export { IssuerSnapshots as DocumentIssuers } from "../workspaces/issuer";

// Renderer ----------------------------------------------------------------------------------

export interface RenderOptions {
  readonly template: PdfTemplate;
  readonly language: Locale;
}

/**
 * Document view -> PDF bytes. Pure rendering (adapters implement it in-process, no I/O), so
 * it cannot fail except by defect. Caching (key includes `revision`, rule D3) is the caller's.
 */
export class DocumentRenderer extends Context.Service<
  DocumentRenderer,
  {
    readonly render: (
      view: DocumentView,
      options: RenderOptions,
      workspaceId?: WorkspaceId,
    ) => Effect.Effect<Uint8Array>;
  }
>()("@kvitbit/core/modules/documents/ports/DocumentRenderer") {}
