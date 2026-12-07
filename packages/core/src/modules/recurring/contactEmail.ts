/**
 * The auto-send guard (flow 4.3, 4.4): a schedule that emails the issued document needs a
 * Contact with a billing email. `Templates.schedule` refuses to save one without it; the
 * issuance step re-checks right before issuing, because the email may be removed after the save.
 */

import type { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as EffectString from "effect/String";
import type { DocumentContacts } from "../documents/ports";

/**
 * True when the Contact exists and has no billing email. A missing Contact is not decided here:
 * saving reports NotFound and the issue step lets Documents refuse it, as before.
 */
export const lacksBillingEmail = Effect.fn("Recurring.lacksBillingEmail")(function* (
  contacts: DocumentContacts["Service"],
  workspaceId: WorkspaceId,
  contactId: ContactId,
) {
  const found = yield* contacts
    .forDocument(workspaceId, contactId)
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  return (
    found !== null &&
    !EffectArray.some(found.billingEmails, (email) =>
      EffectString.isNonEmpty(EffectString.trim(email)),
    )
  );
});
