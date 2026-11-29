/**
 * Optional server-preloaded page data carried in `Flags` (`#kb-state`) so public/dynamic pages
 * (`/i/:token`, `/android`, `/invite/:token`) render full content on the initial SSR byte without
 * a loading skeleton or a duplicate client fetch after hydration.
 */
import { ReleaseInfo } from "@kvitbit/api-contract";
import { InvitationPeek, SharedDocumentView } from "@kvitbit/domain";
import * as Schema from "effect/Schema";

export const InitialPageData = Schema.Union([
  Schema.TaggedStruct("Share", { token: Schema.String, doc: SharedDocumentView }),
  Schema.TaggedStruct("AndroidRelease", { release: Schema.NullOr(ReleaseInfo) }),
  Schema.TaggedStruct("Invitation", { token: Schema.String, peek: InvitationPeek }),
]);
export type InitialPageData = typeof InitialPageData.Type;
